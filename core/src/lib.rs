//! simcore: a deterministic rigid-body flight core.
//!
//! Layers, each depending only on those above it:
//! `num`, `frames`, `time` (vocabulary) -> `env` (what the world can be asked) ->
//! `vehicle` (force components) -> `sim` (the pure step) -> `world`, `snapshot` (in and out) ->
//! `session`, `log` (a flight and its record) -> `ffi` (the WebAssembly boundary).
//! `earth`, `terrain` and `c172` are data behind the `Env` and `Vehicle` seams.
#![deny(unsafe_code)]
pub mod air;
pub mod atmos;
pub mod c172;
pub mod controls;
pub mod country;
pub mod earth;
pub mod ffi;
pub mod fork;
pub mod hyper;
pub mod log;
pub mod nav;
pub mod orbit;
pub mod session;
pub mod sim;
pub mod snapshot;
pub mod sr71;
pub mod terrain;
pub mod trajectory;
pub mod vehicle;
pub mod weather;
pub mod wmm;
pub mod world;

// The trusted kernel's vocabulary, re-exported so the library reads as one crate.
pub use simkernel::{env, frames, num, time};
