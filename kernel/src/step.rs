//! The step: one pure function from a rigid body's state to its state one tick later.
//! It knows nothing about aircraft, planets or pilots. Those arrive through two seams:
//! `Env` (what the world is) and `Forces` (what pushes on the body, given some controls).
//!
//! Bodies whose mass changes. Mass, centre of mass and inertia are functions of the body's stores
//! (`Forces::mass`), and the stores are integrated with the motion at the rates the force model gives
//! (`Load::flow`, e.g. minus the propellant flow). The convention, for a body that expels mass:
//!
//! - The translational equation is `m dv/dt = F + m g`, where `F` already contains the thrust, i.e. the
//!   momentum flux and pressure force of the expelled mass at the exit relative to the body. No `v dm/dt`
//!   term is added: that would count the expelled momentum twice. This is the variable-mass form of
//!   Newton's law for an open system (Zipfel, Modeling and Simulation of Aerospace Vehicle Dynamics,
//!   2nd ed., AIAA 2007, the chapter on rocket propulsion; Stevens, Lewis and Johnson, Aircraft Control
//!   and Simulation, 3rd ed., 2016, section 1.7, which also derive the neglected terms below).
//! - Neglected, as both texts do for aircraft and slowly burning vehicles: jet damping (the Coriolis
//!   moment of the exhaust), `dI/dt w`, and the motion of the centre of mass relative to the structure.
//!   The integrated position is always the current centre of mass; a force model measures its lever arms
//!   from the centre of mass its stores imply.
//!
//! The tug in `tests/kernel.rs` checks the convention against the rocket equation.
use crate::body::{MassProps, Motion, Wrench};
use crate::env::Env;
use crate::frames::{Body, Inertial, RotRate, V};
use crate::num::Scalar;
use crate::stores::Stores;
use crate::time::{Dt, Tick, Time};

/// What a force model answers at one instant: its wrench about the current centre of mass, and the
/// rate of change of its stores.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Load<S, T = f64> {
    pub wrench: Wrench<T>,
    pub flow: S,
}

/// Everything that pushes on a body apart from gravity, and what it consumes doing so.
///
/// `T` is the scalar the model is evaluated in: `f64` for the simulator (`impl Forces for X`), or a number that
/// carries derivatives when a model implements `Forces<T>` for every scalar.
pub trait Forces<T: Scalar = f64> {
    /// Whatever commands the vehicle each step: a pilot's stick, a guidance law, a throttle, nothing at all.
    type Controls;
    /// What it carries and uses up. `[f64; 0]` for a vehicle of fixed mass.
    type Stores: Stores<T>;
    /// Mass and inertia about the centre of mass when the stores hold `stores`.
    fn mass(&self, stores: &Self::Stores) -> MassProps<T>;
    fn load<E: Env<T>>(
        &self,
        t: Time,
        motion: &Motion<T>,
        stores: &Self::Stores,
        controls: &Self::Controls,
        env: &E,
    ) -> Load<Self::Stores, T>;
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RigidBody<S, T = f64> {
    pub tick: Tick,
    pub motion: Motion<T>,
    pub stores: S,
    /// Always `Forces::mass(&stores)`: kept with the state so observers and the fingerprint see it.
    pub mass: MassProps<T>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum StepError {
    /// The integration produced a non-finite value at this tick.
    Diverged { tick: Tick },
}

#[derive(Clone, Copy)]
struct Rates<S, T> {
    vel: V<Inertial, T>,
    acc: V<Inertial, T>,
    att: RotRate<Body, Inertial, T>,
    spin: V<Body, T>,
    flow: S,
}

fn rates<T: Scalar, F: Forces<T>, E: Env<T>>(
    forces: &F,
    env: &E,
    t: Time,
    m: &Motion<T>,
    s: &F::Stores,
    u: &F::Controls,
) -> Rates<F::Stores, T> {
    let mass = forces.mass(s);
    let load = forces.load(t, m, s, u, env);
    Rates {
        vel: m.vel,
        acc: m.att.apply(load.wrench.force) * mass.mass.recip() + env.gravity(t, m.pos),
        att: m.att.rate(m.omega),
        spin: mass.inertia.angular_acceleration(load.wrench.moment, m.omega),
        flow: load.flow,
    }
}

fn advance<T: Scalar, S: Stores<T>>(m: &Motion<T>, s: &S, r: &Rates<S, T>, h: f64) -> (Motion<T>, S) {
    (
        Motion { pos: m.pos + r.vel * h, vel: m.vel + r.acc * h, att: m.att.advanced(r.att, h), omega: m.omega + r.spin * h },
        s.advanced(&r.flow, h),
    )
}

/// Advance one fixed step with classical fourth-order Runge-Kutta.
/// No I/O, no clock, no globals: same arguments, same bits out, on every platform.
///
/// Generic over the scalar: with `f64` (inferred from an `f64` body) this is the simulator's step; with a number
/// that carries derivatives, the same arithmetic gives the step's exact derivatives with it.
pub fn step<T: Scalar, F: Forces<T>, E: Env<T>>(
    forces: &F,
    env: &E,
    b: &RigidBody<F::Stores, T>,
    u: &F::Controls,
    dt: Dt,
) -> Result<RigidBody<F::Stores, T>, StepError> {
    let tick = b.tick.next();
    let h = dt.seconds();
    let at = |fraction: f64| Time::at(b.tick, dt, fraction);
    let (m, s) = (&b.motion, &b.stores);
    let k1 = rates(forces, env, at(0.0), m, s, u);
    let (m2, s2) = advance(m, s, &k1, h * 0.5);
    let k2 = rates(forces, env, at(0.5), &m2, &s2, u);
    let (m3, s3) = advance(m, s, &k2, h * 0.5);
    let k3 = rates(forces, env, at(0.5), &m3, &s3, u);
    let (m4, s4) = advance(m, s, &k3, h);
    let k4 = rates(forces, env, at(1.0), &m4, &s4, u);
    let mean = Rates {
        vel: (k1.vel + k2.vel * 2.0 + k3.vel * 2.0 + k4.vel) * (1.0 / 6.0),
        acc: (k1.acc + k2.acc * 2.0 + k3.acc * 2.0 + k4.acc) * (1.0 / 6.0),
        att: k1.att.plus(k2.att.scale(2.0)).plus(k3.att.scale(2.0)).plus(k4.att).scale(1.0 / 6.0),
        spin: (k1.spin + k2.spin * 2.0 + k3.spin * 2.0 + k4.spin) * (1.0 / 6.0),
        flow: <F::Stores as Stores<T>>::mean(&k1.flow, &k2.flow, &k3.flow, &k4.flow),
    };
    let (next, stores) = advance(m, s, &mean, h);
    let mass = forces.mass(&stores);
    let finite = next.pos.is_finite() && next.vel.is_finite() && next.att.is_finite() && next.omega.is_finite();
    if !(finite && stores.is_finite() && mass.mass.is_finite() && mass.inertia.is_finite()) {
        return Err(StepError::Diverged { tick });
    }
    Ok(RigidBody { tick, motion: next, stores, mass })
}

/// FNV-1a over the exact bits of the state: equal fingerprints mean bit-identical histories.
/// Covers the tick, the motion, mass and inertia, then the stores (none for a fixed-mass vehicle,
/// so its fingerprint is what it was before stores existed).
pub fn fingerprint<S: Stores>(b: &RigidBody<S>) -> u64 {
    fingerprint_with(b, core::iter::empty())
}

/// The fingerprint continued over further words a caller owns (e.g. discrete vehicle state).
pub fn fingerprint_with<S: Stores>(b: &RigidBody<S>, extra: impl Iterator<Item = u64>) -> u64 {
    let m = &b.motion;
    let q = m.att.wxyz();
    let (inertia, n) = b.mass.inertia.words();
    let floats =
        [m.pos.x, m.pos.y, m.pos.z, m.vel.x, m.vel.y, m.vel.z, q[0], q[1], q[2], q[3], m.omega.x, m.omega.y, m.omega.z, b.mass.mass];
    core::iter::once(b.tick.0)
        .chain(floats.iter().map(|f| f.to_bits()))
        .chain(inertia[..n].iter().map(|f| f.to_bits()))
        .chain(b.stores.bits())
        .chain(extra)
        .flat_map(|w| w.to_le_bytes())
        .fold(0xcbf2_9ce4_8422_2325_u64, |h, byte| (h ^ byte as u64).wrapping_mul(0x0000_0100_0000_01b3))
}
