//! simkernel: the part of the simulator that has to be trusted.
//!
//! - `num`, `frames`, `time`: the vocabulary. Portable maths, frame-typed vectors, integer ticks.
//! - `env`: the world seam. Gravity, atmosphere, surface and geodesy as queries.
//! - `body`, `step`, `stores`: a rigid body, what it consumes, and the one function that advances it.
//!
//! Everything else is an extension that plugs into `Env` or `Forces`: planets, terrain,
//! aircraft, their controls, crash rules, logs, displays. None of it is here.
#![deny(unsafe_code)]
pub mod body;
pub mod env;
pub mod frames;
pub mod num;
pub mod step;
pub mod stores;
pub mod time;
