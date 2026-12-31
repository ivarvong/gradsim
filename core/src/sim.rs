//! A flight: the kernel's rigid-body step plus this vehicle's rules for when a flight has ended.
use crate::controls::Controls;
use crate::env::Env;
use crate::time::{Dt, Tick, Time};
use crate::vehicle::{MassProps, Motion, Part, Vehicle};
use simkernel::step::{RigidBody, StepError};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CrashCause {
    Struck(Part),
    GearCollapse,
    /// Load factor beyond the ultimate load (limit load times the factor of safety).
    Overstress,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Status {
    Flying,
    Crashed(CrashCause),
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct State {
    pub tick: Tick,
    pub motion: Motion,
    /// The one source of truth for mass once a vehicle has spawned.
    pub mass: MassProps,
    pub status: Status,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum SimError {
    /// The integration produced a non-finite value at this tick.
    Diverged { tick: Tick },
    /// The step from this tick needs ground that is not loaded (`country`): nothing was flown. Load it and step again.
    GroundWanted { tick: Tick, cell: crate::country::Cell },
}

fn judge<E: Env>(veh: &Vehicle, env: &E, t: Time, m: &Motion) -> Status {
    let struck = veh
        .structure
        .iter()
        .find(|(_, at)| env.surface(t, m.pos + m.att.apply(*at)).depth > 0.0)
        .map(|(part, _)| CrashCause::Struck(*part));
    let collapsed = veh.gear().any(|g| g.compression(env, t, m) > g.max_travel).then_some(CrashCause::GearCollapse);
    match struck.or(collapsed) {
        Some(cause) => Status::Crashed(cause),
        None => Status::Flying,
    }
}

fn body(s: &State) -> RigidBody<[f64; 0]> {
    RigidBody { tick: s.tick, motion: s.motion, stores: [], mass: s.mass }
}

/// Advance one fixed step: the kernel integrates, then the vehicle's own rules judge the result.
/// A crashed vehicle stays where it stopped.
pub fn step<E: Env>(veh: &Vehicle, env: &E, s: &State, u: &Controls, dt: Dt) -> Result<State, SimError> {
    match s.status {
        Status::Crashed(_) => return Ok(State { tick: s.tick.next(), ..*s }),
        Status::Flying => {}
    }
    let next = simkernel::step::step(veh, env, &body(s), u, dt).map_err(|StepError::Diverged { tick }| SimError::Diverged { tick })?;
    Ok(State { tick: next.tick, motion: next.motion, mass: next.mass, status: judge(veh, env, Time::at(s.tick, dt, 1.0), &next.motion) })
}

/// The kernel's fingerprint of the integrated state: equal fingerprints mean bit-identical flights.
pub fn fingerprint(s: &State) -> u64 {
    simkernel::step::fingerprint(&body(s))
}
