//! Putting a vehicle into the world.
use crate::env::{Env, Geodetic};
use crate::frames::{v, Body, Inertial, Ned, Rot};
use crate::num::Angle;
use crate::sim::{State, Status};
use crate::time::{Tick, Time};
use crate::vehicle::{Motion, Vehicle};

/// A fixed point and direction on the ground, e.g. a runway threshold.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Anchor {
    pub at: Geodetic,
    /// Ground height above the ellipsoid at `at`, m. Read from the world, never supplied.
    pub elevation: f64,
    pub heading: Angle,
}

impl Anchor {
    /// The point on the ground at `at`, whatever the terrain there is.
    pub fn on_ground<E: Env>(env: &E, at: Geodetic, heading: Angle) -> Anchor {
        let t = Time::EPOCH;
        Anchor { at, elevation: env.surface(t, env.place(t, at, 0.0)).depth, heading }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Spawn {
    /// At rest on its gear at the anchor, sitting square on whatever slope is there.
    Parked,
    /// Wings level along the anchor heading, `height` m above it at `speed` m/s over the ground.
    Airborne { height: f64, speed: f64 },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SpawnError {
    /// Height must be finite and above the ground, speed finite and not negative.
    Airborne,
}

impl Spawn {
    /// An airborne spawn from untrusted numbers: `height` m above the ground, `speed` m/s over it.
    pub fn airborne(height: f64, speed: f64) -> Result<Spawn, SpawnError> {
        if height.is_finite() && height > 0.0 && speed.is_finite() && speed >= 0.0 {
            Ok(Spawn::Airborne { height, speed })
        } else {
            Err(SpawnError::Airborne)
        }
    }
}

/// The state at tick zero. A parked vehicle moves and turns with the planet under it.
pub fn spawn<E: Env>(veh: &Vehicle, env: &E, anchor: &Anchor, how: Spawn) -> State {
    State { tick: Tick(0), motion: initial_motion(env, anchor, how, veh.rest_height), mass: veh.loaded, status: Status::Flying }
}

/// Where a vehicle starts: parked on its gear with its centre of mass `rest_height` above the ground, or
/// airborne. Shared by every vehicle.
pub fn initial_motion<E: Env>(env: &E, anchor: &Anchor, how: Spawn, rest_height: f64) -> Motion {
    let t = Time::EPOCH;
    let ground = env.place(t, anchor.at, anchor.elevation);
    let local = env.locate(t, ground);
    let (s, c) = (anchor.heading.sin(), anchor.heading.cos());
    let level: Rot<Body, Ned> = Rot::from_axes(v(c, s, 0.0), v(-s, c, 0.0), v(0.0, 0.0, 1.0));
    let (pos, att, speed): (_, Rot<Body, Inertial>, f64) = match how {
        Spawn::Airborne { height, speed } => (env.place(t, anchor.at, anchor.elevation + height), level.then(local.ned), speed),
        Spawn::Parked => {
            let normal = env.surface(t, ground).normal;
            let ahead = local.ned.apply(v(c, s, 0.0));
            let att = match (ahead - normal * ahead.dot(normal)).unit() {
                // Body z points into the ground, body x along the heading within the surface.
                Some(forward) => Rot::from_axes(forward, (-normal).cross(forward), -normal),
                None => level.then(local.ned),
            };
            (ground + normal * rest_height, att, 0.0)
        }
    };
    let here = env.locate(t, pos);
    Motion {
        pos,
        vel: here.frame_velocity + here.ned.apply(v(c * speed, s * speed, 0.0)),
        att,
        omega: att.inverse().apply(here.frame_spin),
    }
}
