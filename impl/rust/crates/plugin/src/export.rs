//! Exports Rust [`Connector`]s as a plugin, without changing them:
//!
//! ```ignore
//! tedge_dot_plugin::export_plugin!("modbus-rs", connector_modbus::factory);
//! ```
//!
//! Each instance has its own async runtime, because the host may not have one. Every call is
//! guarded: a panic is caught here and reported as a failed call, so it never reaches the host.
//! That needs unwinding, so a plugin must not be built with `panic = "abort"`.

use crate::abi;
use std::any::Any;
use std::ffi::{c_char, c_void, CStr, CString};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::{Mutex, OnceLock, PoisonError};
use tedge_dot_sdk::{
    runtime, CommandRequest, Connector, ConnectorConfig, ConnectorError, LinkStatus, PointRef,
    Quality, Sample, Value,
};

pub type Factory = fn() -> Box<dyn Connector>;

/// A connector type of its own for each factory, since `create` takes no argument.
pub trait Export: 'static {
    fn new() -> Box<dyn Connector>;
}

#[macro_export]
macro_rules! export_plugin {
    ($name:literal, $($factory:path),+ $(,)?) => {
        #[no_mangle]
        pub static tdot_plugin_abi_version: u32 = $crate::abi::ABI;

        #[no_mangle]
        pub extern "C" fn tdot_plugin_entry() -> *const $crate::abi::Plugin {
            static PLUGIN: $crate::export::Once = $crate::export::Once::new();
            PLUGIN.get($name, env!("CARGO_PKG_VERSION"), || vec![$({
                struct E;
                impl $crate::export::Export for E {
                    fn new() -> Box<dyn tedge_dot_sdk::Connector> { $factory() }
                }
                $crate::export::describe::<E>()
            }),+])
        }
    };
}

/// The plugin's description, built at the first call and kept for the life of the process.
pub struct Once(OnceLock<usize>);

impl Once {
    #[allow(clippy::new_without_default)]
    pub const fn new() -> Self {
        Once(OnceLock::new())
    }

    pub fn get(
        &self,
        name: &str,
        version: &str,
        connectors: impl FnOnce() -> Vec<abi::Connector>,
    ) -> *const abi::Plugin {
        *self.0.get_or_init(|| {
            let connectors: &'static [abi::Connector] = connectors().leak();
            Box::leak(Box::new(abi::Plugin {
                name: leak(name),
                version: leak(version),
                n_connectors: connectors.len() as u32,
                reserved: 0,
                connectors: connectors.as_ptr(),
            })) as *const abi::Plugin as usize
        }) as *const abi::Plugin
    }
}

fn leak(text: &str) -> *const c_char {
    CString::new(text.replace('\0', "")).unwrap_or_default().into_raw()
}

pub fn describe<E: Export>() -> abi::Connector {
    let caps = E::new().capabilities();
    abi::Connector {
        protocol: leak(caps.protocol),
        capabilities_json: leak(&caps.to_json().to_string()),
        flags: 0,
        reserved: 0,
        create: create::<E>,
        destroy,
        configure,
        connect,
        disconnect,
        read,
        execute,
        device_info,
        endpoint,
    }
}

struct State {
    connector: Box<dyn Connector>,
    devices: Vec<(String, Vec<PointRef>)>,
    info: Vec<Option<String>>,
}

struct Instance {
    runtime: tokio::runtime::Runtime,
    state: Mutex<State>,
}

fn panic_text(panic: Box<dyn Any + Send>) -> String {
    let text = panic
        .downcast_ref::<&str>()
        .map(|s| s.to_string())
        .or_else(|| panic.downcast_ref::<String>().cloned())
        .unwrap_or_else(|| "unknown cause".into());
    format!("the connector panicked: {text}")
}

/// # Safety
/// `err` is null or points to `len` writable bytes.
unsafe fn fail(err: *mut c_char, len: usize, text: &str) -> i32 {
    if !err.is_null() && len > 0 {
        abi::put(std::slice::from_raw_parts_mut(err.cast(), len), text);
    }
    -1
}

/// Run `call` on the instance, turning an error or a panic into -1 and `err`.
///
/// # Safety
/// `this` came from `create`; `err` as for [`fail`].
unsafe fn guarded(
    this: *mut c_void,
    err: *mut c_char,
    len: usize,
    call: impl FnOnce(&Instance, &mut State) -> Result<(), String>,
) -> i32 {
    let instance = &*this.cast::<Instance>();
    let result = catch_unwind(AssertUnwindSafe(|| {
        // A caught panic poisons the lock. The connector stays usable: the call that panicked
        // failed, as a lost link would, and the host reconnects if later calls fail too.
        let mut state = instance.state.lock().unwrap_or_else(PoisonError::into_inner);
        call(instance, &mut state)
    }));
    match result {
        Ok(Ok(())) => 0,
        Ok(Err(text)) => fail(err, len, &text),
        Err(panic) => fail(err, len, &panic_text(panic)),
    }
}

unsafe extern "C" fn create<E: Export>() -> *mut c_void {
    let made = catch_unwind(|| {
        // One worker: background work of the connector goes on between calls.
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(1)
            .enable_all()
            .build()
            .ok()?;
        let state = State { connector: E::new(), devices: Vec::new(), info: Vec::new() };
        Some(Box::new(Instance { runtime, state: Mutex::new(state) }))
    });
    match made {
        Ok(Some(instance)) => Box::into_raw(instance).cast(),
        _ => std::ptr::null_mut(),
    }
}

unsafe extern "C" fn destroy(this: *mut c_void) {
    let instance = Box::from_raw(this.cast::<Instance>());
    let _ = catch_unwind(AssertUnwindSafe(move || drop(instance)));
}

unsafe extern "C" fn configure(
    this: *mut c_void,
    json: *const c_char,
    err: *mut c_char,
    len: usize,
) -> i32 {
    let json = CStr::from_ptr(json).to_string_lossy().into_owned();
    guarded(this, err, len, |instance, state| {
        let doc: serde_json::Value = serde_json::from_str(&json).map_err(|e| e.to_string())?;
        let base_dir = doc.get("base_dir").and_then(|v| v.as_str()).map(Into::into);
        let mut config: ConnectorConfig = serde_json::from_value(doc).map_err(|e| e.to_string())?;
        config.base_dir = base_dir;
        let _guard = instance.runtime.enter();
        state.connector.configure(&config).map_err(|e| e.to_string())?;
        state.devices = config
            .devices
            .iter()
            .map(|d| {
                let points = d.points.iter().map(|p| runtime::point_ref(p, d.default_mode));
                (d.name.clone(), points.collect())
            })
            .collect();
        state.info = vec![None; state.devices.len()];
        match instance.runtime.block_on(state.connector.begin_connect()) {
            Ok(()) => Ok(()),
            Err(e) => Err(format!("this connector cannot connect one device at a time: {e}")),
        }
    })
}

fn name(state: &State, device: u32) -> Result<String, String> {
    let device = state.devices.get(device as usize).ok_or("no such device")?;
    Ok(device.0.clone())
}

unsafe extern "C" fn connect(this: *mut c_void, device: u32, err: *mut c_char, len: usize) -> i32 {
    guarded(this, err, len, |instance, state| {
        let name = name(state, device)?;
        let report = instance
            .runtime
            .block_on(state.connector.reconnect(&name))
            .map_err(|e| e.to_string())?;
        if let Some(info) = &report.info {
            state.info[device as usize] = Some(info.to_string());
        }
        match report.status {
            LinkStatus::Connected => Ok(()),
            _ => Err(report.reason.unwrap_or_else(|| "not connected".into())),
        }
    })
}

/// The trait closes all devices at once and `connect` replaces a device's connection, so there
/// is nothing to do for one device.
unsafe extern "C" fn disconnect(_this: *mut c_void, _device: u32) {}

fn give(sample: &Sample) -> abi::Sample {
    let mut out = abi::Sample::EMPTY;
    out.quality = match sample.quality {
        Quality::Good => abi::GOOD,
        Quality::Bad => abi::BAD,
        Quality::Stale => abi::STALE,
    };
    match &sample.value {
        None => {}
        Some(Value::Bool(b)) => {
            out.value_kind = abi::BOOL;
            out.number = f64::from(u8::from(*b));
        }
        Some(Value::Number(n)) => {
            out.value_kind = abi::NUMBER;
            out.number = *n;
        }
        Some(Value::Text(t)) => {
            out.value_kind = abi::TEXT;
            abi::put(&mut out.text, t);
        }
    }
    if let Some(ts) = sample.source_ts {
        out.source_ts_ms = ts.unix_timestamp_nanos() as f64 / 1e6;
    }
    let n = sample.raw.len().min(out.raw.len());
    out.raw[..n].copy_from_slice(&sample.raw[..n]);
    out.raw_len = n as u32;
    out.raw_group = sample.raw_group as u32;
    if let Some(error) = &sample.error {
        abi::put(&mut out.error, error);
    }
    let addr = sample.addr.to_string();
    if addr.len() < out.addr_json.len() {
        abi::put(&mut out.addr_json, &addr);
    }
    out
}

fn bad(text: &str) -> abi::Sample {
    let mut out = abi::Sample::EMPTY;
    out.quality = abi::BAD;
    abi::put(&mut out.error, text);
    out
}

/// Read `points` in one call of the connector: the samples in the points' order, and why the
/// link went down if it did.
fn read_batch(
    instance: &Instance,
    state: &mut State,
    device: &String,
    points: &[PointRef],
) -> (Vec<abi::Sample>, Option<String>) {
    let result = instance.runtime.block_on(state.connector.read_points(device, points));
    let (samples, lost) = match result {
        Ok(samples) => (samples, None),
        Err(ConnectorError::LinkLost { samples, reason }) => (samples, Some(reason)),
        Err(e) => (Vec::new(), Some(e.to_string())),
    };
    let mut out = Vec::with_capacity(points.len());
    for point in points {
        match samples.iter().find(|s| s.point == point.id) {
            Some(sample) => out.push(give(sample)),
            None if lost.is_some() => break,
            None => out.push(abi::Sample { quality: abi::NO_DATA, ..abi::Sample::EMPTY }),
        }
    }
    (out, lost)
}

#[allow(clippy::too_many_arguments)]
unsafe extern "C" fn read(
    this: *mut c_void,
    device: u32,
    points: *const u32,
    n: usize,
    out: *mut abi::Sample,
    filled: *mut usize,
    err: *mut c_char,
    len: usize,
) -> i32 {
    *filled = 0;
    let wanted = std::slice::from_raw_parts(points, n);
    let out = std::slice::from_raw_parts_mut(out, n);
    let filled = &mut *filled;
    guarded(this, err, len, |instance, state| {
        let (name, all) = state.devices.get(device as usize).cloned().ok_or("no such device")?;
        let refs: Vec<PointRef> =
            wanted.iter().filter_map(|i| all.get(*i as usize).cloned()).collect();
        if refs.len() != n {
            return Err("no such point".into());
        }
        let batch =
            catch_unwind(AssertUnwindSafe(|| read_batch(instance, state, &name, &refs)));
        let (samples, lost) = match batch {
            Ok(result) => result,
            // Read the points one by one, so that only the one that panics is bad.
            Err(_) => {
                let mut samples = Vec::with_capacity(n);
                let mut lost = None;
                for point in &refs {
                    let one = std::slice::from_ref(point);
                    match catch_unwind(AssertUnwindSafe(|| {
                        read_batch(instance, state, &name, one)
                    })) {
                        Ok((mut got, reason)) => {
                            samples.append(&mut got);
                            lost = reason;
                        }
                        Err(panic) => samples.push(bad(&panic_text(panic))),
                    }
                    if lost.is_some() {
                        break;
                    }
                }
                (samples, lost)
            }
        };
        *filled = samples.len();
        out[..samples.len()].clone_from_slice(&samples);
        lost.map_or(Ok(()), Err)
    })
}

unsafe extern "C" fn execute(
    this: *mut c_void,
    device: u32,
    point: u32,
    verb: *const c_char,
    request: *const c_char,
    err: *mut c_char,
    len: usize,
) -> i32 {
    let verb = CStr::from_ptr(verb).to_string_lossy().into_owned();
    let request = CStr::from_ptr(request).to_string_lossy().into_owned();
    guarded(this, err, len, |instance, state| {
        let (name, points) = state.devices.get(device as usize).ok_or("no such device")?;
        let (name, id) =
            (name.clone(), points.get(point as usize).ok_or("no such point")?.id.clone());
        let doc: serde_json::Value = serde_json::from_str(&request).map_err(|e| e.to_string())?;
        let text = |key: &str| doc.get(key).and_then(|v| v.as_str()).map(str::to_string);
        let request = CommandRequest {
            point: id,
            value: doc.get("value").cloned(),
            value_repr: text("value_repr"),
            raw: text("raw"),
        };
        instance
            .runtime
            .block_on(state.connector.execute(&name, &verb, &request))
            .map(|_| ())
            .map_err(|e| e.to_string())
    })
}

/// # Safety
/// As [`guarded`]; `buf` points to `len` writable bytes.
unsafe fn text_out(buf: *mut c_char, len: usize, text: &str) -> bool {
    let fits = text.len() < len;
    if fits {
        abi::put(std::slice::from_raw_parts_mut(buf.cast(), len), text);
    }
    fits
}

unsafe extern "C" fn device_info(this: *mut c_void, device: u32, buf: *mut c_char, len: usize) -> i32 {
    guarded(this, std::ptr::null_mut(), 0, |_, state| {
        let info = state.info.get(device as usize).cloned().flatten().ok_or("none")?;
        text_out(buf, len, &info).then_some(()).ok_or("too long".into())
    })
}

unsafe extern "C" fn endpoint(this: *mut c_void, device: u32, buf: *mut c_char, len: usize) -> i32 {
    let mut cap = -1;
    guarded(this, std::ptr::null_mut(), 0, |_, state| {
        let name = name(state, device)?;
        if let Some((endpoint, limit)) = state.connector.endpoint(&name) {
            if text_out(buf, len, &endpoint) {
                cap = limit.unwrap_or(0) as i32;
            }
        }
        Ok(())
    });
    cap
}
