//! An orbit sandbox on the kernel: one craft, one point-mass world, nothing else.
//!
//! The planet and the tug are the ones `kernel/tests` flies (same gravitational parameter, same
//! radius, same rocket). This module only chooses them and remembers the state. `step` is the kernel's.
//! A replay is the same spawn and the same burns, so the fingerprint matches to the bit.

use crate::env::{Atmosphere, Env, Geodetic, Local, SurfaceProbe};
use crate::frames::{v, Body, Inertial, Rot, V};
use crate::num::Angle;
use crate::time::{Dt, Tick, Time};
use simkernel::body::{Inertia, MassProps, Motion, Wrench};
use simkernel::step::{fingerprint, step, Forces, Load, RigidBody, StepError};

/// Earth's gravitational parameter, m^3/s^2 (the kernel test's).
pub const MU: f64 = 3.986_004_418e14;
/// Equatorial radius, m (the kernel test's sphere).
pub const RADIUS: f64 = 6_378_137.0;
pub const DRY_KG: f64 = 600.0;
pub const EXHAUST_VELOCITY: f64 = 3000.0;
/// The sandbox's fixed step, seconds. Time warp repeats it; it does not change.
pub const DT_SECONDS: f64 = 1.0;

/// A point mass, vacuum, a spherical surface that nothing is meant to hit.
pub struct PointMass;

impl Env for PointMass {
    fn gravity(&self, _: Time, pos: V<Inertial>) -> V<Inertial> {
        let r = pos.norm();
        pos * (-MU / (r * r * r))
    }
    fn atmosphere(&self, _: Time, _: V<Inertial>) -> Atmosphere {
        Atmosphere::Vacuum
    }
    fn surface(&self, _: Time, pos: V<Inertial>) -> SurfaceProbe {
        SurfaceProbe { depth: RADIUS - pos.norm(), normal: pos.unit().unwrap_or(v(0.0, 0.0, 1.0)), velocity: V::ZERO }
    }
    fn locate(&self, _: Time, pos: V<Inertial>) -> Local {
        Local {
            at: Geodetic::from_angles(Angle::ZERO, Angle::ZERO),
            altitude: pos.norm() - RADIUS,
            geoid: 0.0,
            ned: Rot::from_axes(v(1.0, 0.0, 0.0), v(0.0, 1.0, 0.0), v(0.0, 0.0, 1.0)),
            frame_velocity: V::ZERO,
            frame_spin: V::ZERO,
        }
    }
    fn place(&self, _: Time, _: Geodetic, altitude: f64) -> V<Inertial> {
        v(RADIUS + altitude, 0.0, 0.0)
    }
}

/// Which way the engine points. `Coast` burns nothing.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Axis {
    Coast,
    Prograde,
    Retrograde,
    RadialOut,
    Normal,
}

impl Axis {
    pub fn parse(code: u32) -> Option<Axis> {
        match code {
            0 => Some(Axis::Coast),
            1 => Some(Axis::Prograde),
            2 => Some(Axis::Retrograde),
            3 => Some(Axis::RadialOut),
            4 => Some(Axis::Normal),
            _ => None,
        }
    }
    pub fn code(self) -> u32 {
        match self {
            Axis::Coast => 0,
            Axis::Prograde => 1,
            Axis::Retrograde => 2,
            Axis::RadialOut => 3,
            Axis::Normal => 4,
        }
    }
}

/// Thrust in newtons along `axis`. Zero thrust is a coast whatever the axis.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Burn {
    pub thrust_n: f64,
    pub axis: Axis,
}

impl Burn {
    pub const COAST: Burn = Burn { thrust_n: 0.0, axis: Axis::Coast };
}

/// The tug: one engine, one propellant tank. Thrust is along the commanded inertial direction,
/// expressed in the body frame. Propellant flows at thrust / exhaust velocity and stops at empty.
pub struct Craft;

impl Forces for Craft {
    type Controls = Burn;
    type Stores = [f64; 1];
    fn mass(&self, stores: &[f64; 1]) -> MassProps {
        let m = DRY_KG + stores[0];
        MassProps { mass: m, inertia: Inertia::Principal(v(0.4 * m, 0.4 * m, 0.4 * m)) }
    }
    fn load<E: Env>(&self, _: Time, motion: &Motion, stores: &[f64; 1], burn: &Burn, _: &E) -> Load<[f64; 1]> {
        let dir = thrust_direction(motion, burn.axis);
        let thrust = if stores[0] > 0.0 { dir.map_or(0.0, |_| burn.thrust_n) } else { 0.0 };
        let force = dir.unwrap_or(V::ZERO) * thrust;
        Load { wrench: Wrench { force, moment: V::ZERO }, flow: [-thrust / EXHAUST_VELOCITY] }
    }
}

fn thrust_direction(motion: &Motion, axis: Axis) -> Option<V<Body>> {
    let inertial = match axis {
        Axis::Coast => return None,
        Axis::Prograde => motion.vel.unit()?,
        Axis::Retrograde => -motion.vel.unit()?,
        Axis::RadialOut => motion.pos.unit()?,
        Axis::Normal => motion.pos.cross(motion.vel).unit()?,
    };
    Some(motion.att.inverse().apply(inertial))
}

fn level() -> Rot<Body, Inertial> {
    Rot::from_axes(v(1.0, 0.0, 0.0), v(0.0, 1.0, 0.0), v(0.0, 0.0, 1.0))
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Sandbox {
    pub body: RigidBody<[f64; 1]>,
    pub dt: Dt,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum OrbitError {
    NotFinite,
    Altitude,
    Speed,
    FlightPath,
    Propellant,
    Thrust,
    Axis,
    Ticks,
    Diverged { tick: u64 },
}

/// Circular speed at `alt_m` above the sphere, m/s.
pub fn circular_speed(alt_m: f64) -> f64 {
    crate::num::sqrt(MU / (RADIUS + alt_m))
}

/// Place the craft on the +x axis. `speed` is m/s, `fpa_deg` is the flight-path angle (0 is a circular
/// direction: velocity along +y). `propellant` is kilograms in the tank.
pub fn spawn(alt_m: f64, speed: f64, fpa_deg: f64, propellant: f64) -> Result<Sandbox, OrbitError> {
    if ![alt_m, speed, fpa_deg, propellant].iter().all(|x| x.is_finite()) {
        return Err(OrbitError::NotFinite);
    }
    if !(1.0..=2.0e8).contains(&alt_m) {
        return Err(OrbitError::Altitude);
    }
    if !(0.0..=2.0e4).contains(&speed) {
        return Err(OrbitError::Speed);
    }
    if !(-90.0..=90.0).contains(&fpa_deg) {
        return Err(OrbitError::FlightPath);
    }
    if !(0.0..=1.0e6).contains(&propellant) {
        return Err(OrbitError::Propellant);
    }
    let Ok(dt) = Dt::parse(DT_SECONDS) else {
        return Err(OrbitError::NotFinite);
    };
    let r = RADIUS + alt_m;
    let fpa = Angle::from_degrees(fpa_deg);
    let stores = [propellant];
    Ok(Sandbox {
        dt,
        body: RigidBody {
            tick: Tick(0),
            motion: Motion { pos: v(r, 0.0, 0.0), vel: v(speed * fpa.sin(), speed * fpa.cos(), 0.0), att: level(), omega: V::ZERO },
            stores,
            mass: Craft.mass(&stores),
        },
    })
}

pub fn parse_burn(thrust_n: f64, axis: u32) -> Result<Burn, OrbitError> {
    if !thrust_n.is_finite() || !(0.0..=1.0e7).contains(&thrust_n) {
        return Err(OrbitError::Thrust);
    }
    let Some(axis) = Axis::parse(axis) else {
        return Err(OrbitError::Axis);
    };
    Ok(Burn { thrust_n, axis })
}

/// Advance `ticks` steps holding `burn`. The step size stays `DT_SECONDS`.
pub fn step_n(sandbox: &Sandbox, burn: Burn, ticks: u64) -> Result<Sandbox, OrbitError> {
    if ticks > 1_000_000 {
        return Err(OrbitError::Ticks);
    }
    let mut body = sandbox.body;
    for _ in 0..ticks {
        body = match step(&Craft, &PointMass, &body, &burn, sandbox.dt) {
            Ok(next) => next,
            Err(StepError::Diverged { tick }) => return Err(OrbitError::Diverged { tick: tick.0 }),
        };
    }
    Ok(Sandbox { body, dt: sandbox.dt })
}

pub fn fingerprint_of(sandbox: &Sandbox) -> u64 {
    fingerprint(&sandbox.body)
}

/// The same spawn, the same segments `(ticks, burn)`, in order.
pub fn replay(start: &Sandbox, segments: &[(u64, Burn)]) -> Result<Sandbox, OrbitError> {
    let mut sandbox = *start;
    for (ticks, burn) in segments {
        sandbox = step_n(&sandbox, *burn, *ticks)?;
    }
    Ok(sandbox)
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Readout {
    pub tick: u64,
    pub pos: [f64; 3],
    pub vel: [f64; 3],
    pub mass: f64,
    pub propellant: f64,
    pub radius: f64,
    pub speed: f64,
    pub energy: f64,
}

pub fn readout(sandbox: &Sandbox) -> Readout {
    let m = &sandbox.body.motion;
    let radius = m.pos.norm();
    let speed = m.vel.norm();
    Readout {
        tick: sandbox.body.tick.0,
        pos: [m.pos.x, m.pos.y, m.pos.z],
        vel: [m.vel.x, m.vel.y, m.vel.z],
        mass: sandbox.body.mass.mass,
        propellant: sandbox.body.stores[0],
        radius,
        speed,
        energy: 0.5 * speed * speed - MU / radius,
    }
}

/// Hohmann's first burn, from a circular orbit at `alt1_m` to an apogee `alt2_m` above the sphere.
/// Returns the thrust (N) that spends the rocket-equation propellant in `burn_seconds`.
pub fn hohmann_thrust(alt1_m: f64, alt2_m: f64, propellant_kg: f64, burn_seconds: f64) -> f64 {
    let (r1, r2) = (RADIUS + alt1_m, RADIUS + alt2_m);
    let delta_v = circular_speed(alt1_m) * (crate::num::sqrt(2.0 * r2 / (r1 + r2)) - 1.0);
    let mass = DRY_KG + propellant_kg;
    let spent = mass - mass * crate::num::exp(-delta_v / EXHAUST_VELOCITY);
    spent * EXHAUST_VELOCITY / burn_seconds
}
