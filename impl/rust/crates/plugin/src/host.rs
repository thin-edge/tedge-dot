//! Loads plugins and presents each connector as an ordinary [`Connector`].

use crate::abi;
use async_trait::async_trait;
use std::ffi::{c_char, c_void, CStr, CString};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock, PoisonError};
use tedge_dot_sdk::{
    Capabilities, CommandRequest, CommandResult, ConfigError, Connector, ConnectorConfig,
    ConnectorError, DataType, DeviceId, LinkReport, LinkStatus, Mode, PointRef, Quality, Sample,
    Value,
};
use time::OffsetDateTime;

const PLUGIN_DIR_ENV: &str = "TEDGE_DOT_PLUGIN_DIR";
const PLUGIN_DIR: &str = "/usr/lib/tedge-dot/connectors";

#[derive(Clone, Copy)]
struct Api(&'static abi::Connector);
// The interface allows calls from any thread; `Shared` serialises them.
unsafe impl Send for Api {}
unsafe impl Sync for Api {}

fn load(path: &Path) -> Result<Vec<Api>, String> {
    let shown = path.display();
    unsafe {
        let lib = libloading::Library::new(path).map_err(|e| e.to_string())?;
        let version = **lib
            .get::<*const u32>(b"tdot_plugin_abi_version\0")
            .map_err(|_| format!("{shown} is not a tedge-dot connector plugin"))?;
        if version != abi::ABI {
            return Err(format!(
                "{shown} uses plugin interface version {version}, this tedge-dot needs version {}",
                abi::ABI
            ));
        }
        let entry = *lib
            .get::<abi::Entry>(b"tdot_plugin_entry\0")
            .map_err(|_| format!("{shown} has no tdot_plugin_entry"))?;
        let plugin = entry().as_ref().ok_or(format!("{shown} describes no connectors"))?;
        std::mem::forget(lib); // never unloaded
        let connectors =
            std::slice::from_raw_parts(plugin.connectors, plugin.n_connectors as usize);
        for c in connectors {
            tracing::info!(
                "plugin {} {} provides connector '{}' ({shown})",
                text(plugin.name),
                text(plugin.version),
                text(c.protocol)
            );
        }
        Ok(connectors.iter().map(Api).collect())
    }
}

unsafe fn text(p: *const c_char) -> &'static str {
    CStr::from_ptr(p).to_str().unwrap_or("?")
}

fn all() -> &'static [Api] {
    static ALL: OnceLock<Vec<Api>> = OnceLock::new();
    ALL.get_or_init(|| {
        let dir = std::env::var_os(PLUGIN_DIR_ENV)
            .filter(|d| !d.is_empty())
            .map_or_else(|| PathBuf::from(PLUGIN_DIR), PathBuf::from);
        let mut files: Vec<PathBuf> = std::fs::read_dir(dir)
            .into_iter()
            .flatten()
            .filter_map(|e| Some(e.ok()?.path()))
            .filter(|p| p.extension().is_some_and(|e| e == "so"))
            .collect();
        files.sort();
        let mut found = Vec::new();
        for file in files {
            match load(&file) {
                Ok(mut connectors) => found.append(&mut connectors),
                Err(e) => tracing::error!("plugin refused: {e}"),
            }
        }
        found
    })
}

/// The connector a plugin provides for `protocol`.
pub fn connector(protocol: &str) -> Option<Box<dyn Connector>> {
    let api = *all().iter().find(|c| unsafe { text(c.0.protocol) } == protocol)?;
    let this = unsafe { (api.0.create)() };
    if this.is_null() {
        tracing::error!("connector '{protocol}' could not be created by its plugin");
        return None;
    }
    Some(Box::new(PluginConnector {
        protocol: unsafe { text(api.0.protocol) },
        caps: capabilities(unsafe { text(api.0.capabilities_json) }, unsafe { text(api.0.protocol) }),
        shared: Arc::new(Shared { api, this, calls: Mutex::new(()) }),
        devices: Vec::new(),
    }))
}

fn capabilities(json: &str, protocol: &'static str) -> Capabilities {
    let doc: serde_json::Value = serde_json::from_str(json).unwrap_or_default();
    let list = |key: &str| -> Vec<String> {
        doc[key].as_array().into_iter().flatten().filter_map(|v| v.as_str()).map(Into::into).collect()
    };
    Capabilities {
        protocol,
        version: Box::leak(doc["version"].as_str().unwrap_or("").to_string().into_boxed_str()),
        modes: serde_json::from_value::<Vec<Mode>>(doc["modes"].clone()).unwrap_or_default(),
        datatypes: serde_json::from_value::<Vec<DataType>>(doc["datatypes"].clone()).unwrap_or_default(),
        point_kinds: list("point_kinds"),
        // The runtime adds `write-batch` itself.
        command_verbs: list("command_verbs").into_iter().filter(|v| v != "write-batch").collect(),
        features: list("features"),
        subscribe: false, // not in the interface yet
    }
}

struct Shared {
    api: Api,
    this: *mut c_void,
    /// One call at a time. A call the runtime gave up on (its timeout) still holds this until
    /// the plugin returns, so the next one waits for it.
    calls: Mutex<()>,
}
unsafe impl Send for Shared {}
unsafe impl Sync for Shared {}

impl Drop for Shared {
    fn drop(&mut self) {
        unsafe { (self.api.0.destroy)(self.this) }
    }
}

impl Shared {
    fn call(&self, f: impl FnOnce(&abi::Connector, *mut c_void, *mut c_char, usize) -> i32) -> Result<(), String> {
        let _one = self.calls.lock().unwrap_or_else(PoisonError::into_inner);
        let mut err = [0u8; 512];
        match f(self.api.0, self.this, err.as_mut_ptr().cast(), err.len()) {
            0 => Ok(()),
            _ => Err(abi::get(&err)),
        }
    }

    fn info(&self, device: u32) -> Option<serde_json::Value> {
        let mut buf = [0u8; 2048];
        self.call(|api, this, _, _| unsafe {
            (api.device_info)(this, device, buf.as_mut_ptr().cast(), buf.len())
        })
        .ok()?;
        serde_json::from_str(&abi::get(&buf)).ok()
    }
}

struct Device {
    name: String,
    points: Vec<(String, PointRef)>,
}

struct PluginConnector {
    protocol: &'static str,
    caps: Capabilities,
    shared: Arc<Shared>,
    devices: Vec<Device>,
}

impl PluginConnector {
    fn device(&self, name: &str) -> Result<(u32, &Device), ConnectorError> {
        self.devices
            .iter()
            .enumerate()
            .find(|(_, d)| d.name == name)
            .map(|(i, d)| (i as u32, d))
            .ok_or_else(|| ConnectorError::Other(format!("unknown device '{name}'")))
    }

    fn sample(&self, point: &PointRef, s: &abi::Sample) -> Sample {
        Sample {
            ts: OffsetDateTime::now_utc(),
            source_ts: (s.source_ts_ms > 0.0)
                .then(|| OffsetDateTime::from_unix_timestamp_nanos((s.source_ts_ms * 1e6) as i128).ok())
                .flatten(),
            replayed: false,
            device: String::new(), // set by the runtime
            protocol: self.protocol,
            point: point.id.clone(),
            mode: point.mode,
            datatype: point.datatype,
            value: match s.value_kind {
                abi::BOOL => Some(Value::Bool(s.number != 0.0)),
                abi::NUMBER => Some(Value::Number(s.number)),
                abi::TEXT => Some(Value::Text(abi::get(&s.text))),
                _ => None,
            },
            raw: s.raw[..(s.raw_len as usize).min(s.raw.len())].to_vec(),
            raw_group: s.raw_group.max(1) as usize,
            quality: match s.quality {
                abi::BAD => Quality::Bad,
                abi::STALE => Quality::Stale,
                _ => Quality::Good,
            },
            unit: point.unit.clone(),
            addr: serde_json::from_str(&abi::get(&s.addr_json)).unwrap_or_default(),
            seq: None,
            error: (s.quality == abi::BAD).then(|| abi::get(&s.error)),
            source_value: None,
        }
    }
}

/// Run a blocking plugin call off the async runtime's own threads.
async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> T + Send + 'static,
) -> Result<T, ConnectorError> {
    tokio::task::spawn_blocking(f).await.map_err(|e| ConnectorError::Other(e.to_string()))
}

#[async_trait]
impl Connector for PluginConnector {
    fn configure(&mut self, config: &ConnectorConfig) -> Result<(), ConfigError> {
        let invalid = |e: String| ConfigError::Invalid(e);
        let mut doc = serde_json::to_value(config).map_err(|e| invalid(e.to_string()))?;
        if let Some(dir) = &config.base_dir {
            doc["base_dir"] = dir.display().to_string().into();
        }
        let json = CString::new(doc.to_string()).map_err(|e| invalid(e.to_string()))?;
        self.shared
            .call(|api, this, err, len| unsafe { (api.configure)(this, json.as_ptr(), err, len) })
            .map_err(invalid)?;
        self.devices = config
            .devices
            .iter()
            .map(|d| Device {
                name: d.name.clone(),
                points: d
                    .points
                    .iter()
                    .map(|p| (p.id.clone(), tedge_dot_sdk::runtime::point_ref(p, d.default_mode)))
                    .collect(),
            })
            .collect();
        Ok(())
    }

    fn capabilities(&self) -> Capabilities {
        self.caps.clone()
    }

    async fn begin_connect(&mut self) -> Result<(), ConnectorError> {
        Ok(())
    }

    async fn connect(&mut self) -> Result<Vec<LinkReport>, ConnectorError> {
        let names: Vec<String> = self.devices.iter().map(|d| d.name.clone()).collect();
        let mut reports = Vec::new();
        for name in names {
            reports.push(self.reconnect(&name).await?);
        }
        Ok(reports)
    }

    async fn reconnect(&mut self, device: &DeviceId) -> Result<LinkReport, ConnectorError> {
        let (index, _) = self.device(device)?;
        let shared = self.shared.clone();
        let (result, info) = blocking(move || {
            let result = shared
                .call(|api, this, err, len| unsafe { (api.connect)(this, index, err, len) });
            (result, shared.info(index))
        })
        .await?;
        Ok(LinkReport {
            device: device.clone(),
            status: if result.is_ok() { LinkStatus::Connected } else { LinkStatus::Disconnected },
            reason: result.err(),
            info,
        })
    }

    fn endpoint(&self, device: &DeviceId) -> Option<(String, Option<usize>)> {
        let (index, _) = self.device(device).ok()?;
        let mut buf = [0u8; 256];
        let mut cap = -1;
        let _ = self.shared.call(|api, this, _, _| unsafe {
            cap = (api.endpoint)(this, index, buf.as_mut_ptr().cast(), buf.len());
            0
        });
        (cap >= 0).then(|| (abi::get(&buf), (cap > 0).then_some(cap as usize)))
    }

    async fn read_points(
        &mut self,
        device: &DeviceId,
        points: &[PointRef],
    ) -> Result<Vec<Sample>, ConnectorError> {
        let (index, known) = self.device(device)?;
        let mut wanted = Vec::with_capacity(points.len());
        for p in points {
            let i = known.points.iter().position(|(id, _)| *id == p.id).ok_or_else(|| {
                ConnectorError::UnknownPoint { device: device.clone(), point: p.id.clone() }
            })?;
            wanted.push(i as u32);
        }
        let shared = self.shared.clone();
        let (result, out) = blocking(move || {
            let mut out = vec![abi::Sample::EMPTY; wanted.len()];
            let mut filled = 0usize;
            let result = shared.call(|api, this, err, len| unsafe {
                (api.read)(this, index, wanted.as_ptr(), wanted.len(), out.as_mut_ptr(), &mut filled, err, len)
            });
            out.truncate(filled);
            (result, out)
        })
        .await?;
        let samples = points
            .iter()
            .zip(&out)
            .filter(|(_, s)| s.quality != abi::NO_DATA)
            .map(|(p, s)| self.sample(p, s))
            .collect();
        match result {
            Ok(()) => Ok(samples),
            Err(reason) => Err(ConnectorError::LinkLost { samples, reason }),
        }
    }

    async fn execute(
        &mut self,
        device: &DeviceId,
        verb: &str,
        request: &CommandRequest,
    ) -> Result<CommandResult, ConnectorError> {
        let (index, known) = self.device(device)?;
        let point = known.points.iter().position(|(id, _)| *id == request.point).ok_or_else(|| {
            ConnectorError::UnknownPoint { device: device.clone(), point: request.point.clone() }
        })? as u32;
        let mut doc = serde_json::Map::new();
        if let Some(raw) = &request.raw {
            doc.insert("raw".into(), raw.clone().into());
        } else if let Some(value) = &request.value {
            doc.insert("value".into(), value.clone());
        }
        let c = |s: String| CString::new(s).map_err(|e| ConnectorError::Other(e.to_string()));
        let (verb, json) = (c(verb.to_string())?, c(serde_json::Value::Object(doc).to_string())?);
        let shared = self.shared.clone();
        blocking(move || {
            shared.call(|api, this, err, len| unsafe {
                (api.execute)(this, index, point, verb.as_ptr(), json.as_ptr(), err, len)
            })
        })
        .await?
        .map_err(ConnectorError::Other)?;
        Ok(CommandResult {
            point: request.point.clone(),
            value: request.value.clone(),
            raw: request.raw.clone(),
        })
    }

    async fn disconnect(&mut self) -> Result<(), ConnectorError> {
        let shared = self.shared.clone();
        let n = self.devices.len() as u32;
        blocking(move || {
            for device in 0..n {
                let _ = shared.call(|api, this, _, _| unsafe {
                    (api.disconnect)(this, device);
                    0
                });
            }
        })
        .await
    }
}
