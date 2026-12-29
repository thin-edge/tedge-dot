//! Connector plugins (PoC). The interface is the C header
//! `impl/c/sdk/include/tedge_dot/plugin.h`; [`abi`] is its Rust rendering.

pub mod abi;
pub mod export;
#[cfg(feature = "host")]
pub mod host;
