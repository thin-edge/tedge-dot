//! `plugin.h` in Rust. Keep the two in step; `layout` pins the sizes and offsets.

use std::ffi::{c_char, c_void};

pub const ABI: u32 = 1;

pub const GOOD: i32 = 0;
pub const BAD: i32 = 1;
pub const STALE: i32 = 2;
pub const NO_DATA: i32 = 3;

pub const NONE: i32 = 0;
pub const BOOL: i32 = 1;
pub const NUMBER: i32 = 2;
pub const TEXT: i32 = 3;

pub const CONCURRENT_DEVICES: u32 = 0x1;

#[repr(C)]
#[derive(Clone)]
pub struct Sample {
    pub quality: i32,
    pub value_kind: i32,
    pub number: f64,
    pub source_ts_ms: f64,
    pub raw_len: u32,
    pub raw_group: u32,
    pub raw: [u8; 256],
    pub text: [u8; 256],
    pub error: [u8; 160],
    pub addr_json: [u8; 256],
}

impl Sample {
    pub const EMPTY: Sample = Sample {
        quality: 0,
        value_kind: 0,
        number: 0.0,
        source_ts_ms: 0.0,
        raw_len: 0,
        raw_group: 1,
        raw: [0; 256],
        text: [0; 256],
        error: [0; 160],
        addr_json: [0; 256],
    };
}

#[repr(C)]
pub struct Connector {
    pub protocol: *const c_char,
    pub capabilities_json: *const c_char,
    pub flags: u32,
    pub reserved: u32,
    pub create: unsafe extern "C" fn() -> *mut c_void,
    pub destroy: unsafe extern "C" fn(*mut c_void),
    pub configure: unsafe extern "C" fn(*mut c_void, *const c_char, *mut c_char, usize) -> i32,
    pub connect: unsafe extern "C" fn(*mut c_void, u32, *mut c_char, usize) -> i32,
    pub disconnect: unsafe extern "C" fn(*mut c_void, u32),
    #[allow(clippy::type_complexity)]
    pub read: unsafe extern "C" fn(
        *mut c_void,
        u32,
        *const u32,
        usize,
        *mut Sample,
        *mut usize,
        *mut c_char,
        usize,
    ) -> i32,
    pub execute: unsafe extern "C" fn(
        *mut c_void,
        u32,
        u32,
        *const c_char,
        *const c_char,
        *mut c_char,
        usize,
    ) -> i32,
    pub device_info: unsafe extern "C" fn(*mut c_void, u32, *mut c_char, usize) -> i32,
    pub endpoint: unsafe extern "C" fn(*mut c_void, u32, *mut c_char, usize) -> i32,
}

#[repr(C)]
pub struct Plugin {
    pub name: *const c_char,
    pub version: *const c_char,
    pub n_connectors: u32,
    pub reserved: u32,
    pub connectors: *const Connector,
}

pub type Entry = unsafe extern "C" fn() -> *const Plugin;

/// Copy `text` into a NUL-terminated buffer, cut at a character boundary.
pub fn put(buf: &mut [u8], text: &str) {
    let Some(max) = buf.len().checked_sub(1) else { return };
    let mut n = text.len().min(max);
    while !text.is_char_boundary(n) {
        n -= 1;
    }
    buf[..n].copy_from_slice(&text.as_bytes()[..n]);
    buf[n] = 0;
}

/// The text of a NUL-terminated buffer (all of it when the NUL is missing).
pub fn get(buf: &[u8]) -> String {
    let n = buf.iter().position(|b| *b == 0).unwrap_or(buf.len());
    String::from_utf8_lossy(&buf[..n]).into_owned()
}

#[cfg(test)]
mod layout {
    use super::*;
    use std::mem::{offset_of, size_of};

    /// The values `impl/c/plugins/layout.c` prints for the C header on 64-bit targets.
    #[test]
    fn matches_the_c_header() {
        assert_eq!(size_of::<Sample>(), 960);
        assert_eq!(offset_of!(Sample, raw), 32);
        assert_eq!(offset_of!(Sample, text), 288);
        assert_eq!(offset_of!(Sample, error), 544);
        assert_eq!(offset_of!(Sample, addr_json), 704);
        assert_eq!(size_of::<Connector>(), 96);
        assert_eq!(size_of::<Plugin>(), 32);
    }
}
