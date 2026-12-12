//! The instructor's adapter: a stretch of a recorded flight flown again with its controls corrected by a few smooth
//! shapes, and the exact derivative of what an examiner measures with respect to the size of each shape.
//!
//! The checkride's debrief (web/checkride/coach.js) asks, for a criterion the pilot failed, for the nearest flight that
//! would have passed: the pilot's own controls plus a small correction. A correction is `K` or fewer shapes, each a
//! hat (a triangle) in time on one continuous control, `Shape`: at tick `k` of the stretch the control is the pilot's
//! plus the sum of each shape's coefficient times its weight there, held to the control's travel as the wire holds it.
//! `rollout` flies the stretch on `Dual<K>`, one derivative direction per shape, through the same step the simulator
//! flies (the kernel's step, the discrete update and the judge, as `grad::rollout_jacobian` does, with the vehicle as
//! built), and after every tick reports the quantities the scorer grades, each with its `K` derivatives:
//! `NAMES`. With every coefficient zero the motion is the recorded flight's and the values are its snapshot's to 1e-9
//! (the measurements are rotated in another order); the derivatives agree with central differences of the whole flight
//! to a few per cent of their size, the part the held discrete state leaves out (`core/tests/coach.rs`).
//!
//! What is not differentiated is what `grad` leaves out: the discrete state (flaps, gusts and turbulence, the systems,
//! the touchdown record) advances on the values. Contact is reported as a value per tick (`contact`); the time of an
//! event (a touchdown) moves with the controls, and the caller differentiates it from the rates around the event.
use super::{judge, mass, Command, Discrete, State, Stepped, Stores, C172, FUEL_LEFT, FUEL_RIGHT, STORES};
use crate::controls::{Controls, FlapLever, Inputs};
use crate::env::{Atmosphere, Env};
use crate::frames::v;
use crate::num;
use crate::sim::{SimError, Status};
use crate::time::{Dt, Time};
use crate::world::Anchor;
use simkernel::body::Motion;
use simkernel::dual::Dual;
use simkernel::num::Scalar;
use simkernel::step::{Forces, RigidBody, StepError};

/// The most shapes one rollout carries (the derivative directions of `Dual<K>`).
pub const K: usize = 8;
/// The quantities reported after every tick.
pub const OUT: usize = 11;
/// Their names: the snapshot's fields of the same names (`snapshot::WIRE`), computed the same way, and the ground
/// velocity along and across the runway. Metres, m/s, radians.
pub const NAMES: [&str; OUT] = [
    "height_above_runway",
    "runway_along",
    "runway_across",
    "vertical_speed",
    "speed_along",
    "speed_across",
    "roll",
    "pitch",
    "heading",
    "true_airspeed",
    "altitude_msl",
];

/// A correction's shape: on the continuous control `control` (an index into `Inputs::CONTINUOUS`), a hat of height
/// one at tick `centre` of the stretch, falling to zero `half` ticks either side.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Shape {
    pub control: usize,
    pub centre: f64,
    pub half: f64,
}

impl Shape {
    /// The shape's weight at tick `k` of the stretch.
    pub fn weight(&self, k: f64) -> f64 {
        let x = (k - self.centre).abs() / self.half;
        if x >= 1.0 {
            0.0
        } else {
            1.0 - x
        }
    }
}

/// The travel of each continuous control, as the wire holds it: the stick, pedals and trim -1 to 1, the levers 0 to 1.
fn travel(j: usize) -> (f64, f64) {
    if j < 4 {
        (-1.0, 1.0)
    } else {
        (0.0, 1.0)
    }
}

/// The pilot's control `j` at tick `k` with the correction `coeffs` applied, as a plain number: what the corrected
/// log should hold (before its rounding to the wire's thousandths).
pub fn corrected(base: &Inputs, k: usize, shapes: &[Shape], coeffs: &[f64]) -> [f64; 9] {
    let mut u = base.to_array();
    for (s, c) in shapes.iter().zip(coeffs) {
        let w = s.weight(k as f64);
        if w != 0.0 {
            u[s.control] += c * w;
        }
    }
    core::array::from_fn(|j| u[j].clamp(travel(j).0, travel(j).1))
}

/// A stretch flown: after each tick, the values of `NAMES`, their derivatives (`grads[t][o][i]`: output `o` by
/// shape `i`), whether a wheel touched the ground, and whether the aircraft had crashed.
#[derive(Clone, Debug, Default)]
pub struct Track {
    pub values: Vec<[f64; OUT]>,
    pub grads: Vec<[[f64; K]; OUT]>,
    pub contact: Vec<bool>,
    pub crashed: Vec<bool>,
}

type Body = RigidBody<[Dual<K>; STORES], Dual<K>>;

/// One tick on duals, the vehicle as built: `grad`'s step with no parameters varied.
#[allow(clippy::too_many_arguments)]
fn advance<E: Env + Env<Dual<K>>>(
    veh: &C172,
    env: &E,
    body: &Body,
    discrete: &Discrete,
    status: Status,
    u: &Inputs<Dual<K>>,
    lever: FlapLever,
    dt: Dt,
) -> Result<(Body, Discrete, Status), SimError> {
    if let Status::Crashed(_) = status {
        return Ok((RigidBody { tick: body.tick.next(), ..*body }, *discrete, status));
    }
    let forces = Stepped { vehicle: veh, loading: discrete.loading, params: None };
    let cmd = Command { inputs: *u, discrete: *discrete };
    let next = simkernel::step::step(&forces, env, body, &cmd, dt).map_err(|StepError::Diverged { tick }| SimError::Diverged { tick })?;
    let t = Time::at(body.tick, dt, 1.0);
    let (motion, stores): (Motion, Stores) = (next.motion.value(), next.stores.map(|x| x.v));
    let plain = Inputs::from_array(u.to_array().map(|x| x.v), u.magnetos, u.fuel_selector);
    let d = veh.update_with(discrete, &stores, &plain, lever, env, t, &motion, dt.seconds());
    let cg = mass::mass_props_with(&d.loading, [stores[FUEL_LEFT], stores[FUEL_RIGHT]], None).1;
    Ok((next, d, judge(veh, env, t, &motion, cg)))
}

/// What the examiner measures, from the motion at `t`, as the snapshot computes it (`snapshot::frame`).
fn measure<E: Env + Env<Dual<K>>>(env: &E, anchor: &Anchor, t: Time, m: &Motion<Dual<K>>) -> [Dual<K>; OUT] {
    let local = <E as Env<Dual<K>>>::locate(env, t, m.pos);
    let anchor_pos = <E as Env<f64>>::place(env, t, anchor.at, anchor.elevation);
    let to_anchor = <E as Env<f64>>::locate(env, t, anchor_pos).ned.inverse();
    // The rotation into the anchor's frame as three columns (it is a constant: the anchor carries no derivative).
    let col = [to_anchor.apply(v(1.0, 0.0, 0.0)), to_anchor.apply(v(0.0, 1.0, 0.0)), to_anchor.apply(v(0.0, 0.0, 1.0))];
    let d = [m.pos.x - anchor_pos.x, m.pos.y - anchor_pos.y, m.pos.z - anchor_pos.z];
    let from = |i: usize| {
        let c = |k: usize| [col[k].x, col[k].y, col[k].z][i];
        d[0] * c(0) + d[1] * c(1) + d[2] * c(2)
    };
    let (fx, fy, fz) = (from(0), from(1), from(2));
    let h = anchor.heading.radians();
    let (ch, sh) = (num::cos(h), num::sin(h));
    let ground = local.ned.inverse().apply(m.vel - local.frame_velocity);
    let [qw, qx, qy, qz] = m.att.then(local.ned.inverse()).wxyz();
    let one = Dual::<K>::ONE;
    let roll = num::atan2((qw * qx + qy * qz) * 2.0, one - (qx * qx + qy * qy) * 2.0);
    let pitch = num::asin(((qw * qy - qz * qx) * 2.0).clamp(-1.0, 1.0));
    let yaw = num::atan2((qw * qz + qx * qy) * 2.0, one - (qy * qy + qz * qz) * 2.0);
    let air = match <E as Env<Dual<K>>>::atmosphere(env, t, m.pos) {
        Atmosphere::Gas { velocity, .. } => m.vel - velocity,
        Atmosphere::Vacuum => m.vel - local.frame_velocity,
    };
    let tas = num::sqrt(air.x * air.x + air.y * air.y + air.z * air.z);
    [
        -fz,
        fx * ch + fy * sh,
        -fx * sh + fy * ch,
        -ground.z,
        ground.x * ch + ground.y * sh,
        -ground.x * sh + ground.y * ch,
        roll,
        pitch,
        yaw,
        tas,
        local.altitude - local.geoid,
    ]
}

/// Fly `controls` (one entry a tick, the wire's controls) from `start`, with `shapes` scaled by `coeffs` added, and
/// report after every tick what `NAMES` lists with its derivatives by shape. `anchor` is the session's (the runway
/// frame the snapshot reports in).
#[allow(clippy::too_many_arguments)]
pub fn rollout<E: Env + Env<Dual<K>>>(
    veh: &C172,
    env: &E,
    anchor: &Anchor,
    start: &State,
    controls: &[Controls],
    shapes: &[Shape],
    coeffs: &[f64],
    dt: Dt,
) -> Result<Track, SimError> {
    assert!(shapes.len() <= K && coeffs.len() == shapes.len() && shapes.iter().all(|s| s.control < 9 && s.half > 0.0));
    let x = super::grad::pack(&start.body);
    let (motion, stores) = super::grad::unpack(&x.map(Dual::<K>::constant));
    let mass = Stepped::<Dual<K>> { vehicle: veh, loading: start.discrete.loading, params: None }.mass(&stores);
    let mut body: Body = RigidBody { tick: start.body.tick, motion, stores, mass };
    let (mut discrete, mut status) = (start.discrete, start.status);
    let mut out = Track::default();
    for (k, u) in controls.iter().enumerate() {
        let base: Inputs = u.into();
        let mut duals = base.to_array().map(Dual::<K>::constant);
        for (i, (s, c)) in shapes.iter().zip(coeffs).enumerate() {
            let w = s.weight(k as f64);
            if w != 0.0 {
                duals[s.control].v += c * w;
                duals[s.control].d[i] += w;
            }
        }
        let held: [Dual<K>; 9] = core::array::from_fn(|j| duals[j].clamp(travel(j).0, travel(j).1));
        let inputs = Inputs::from_array(held, base.magnetos, base.fuel_selector);
        (body, discrete, status) = advance(veh, env, &body, &discrete, status, &inputs, u.flaps, dt)?;
        let m = measure(env, anchor, Time::at(body.tick, dt, 0.0), &body.motion);
        out.values.push(m.map(|q| q.v));
        out.grads.push(m.map(|q| q.d));
        out.contact.push(discrete.systems.air_time == 0.0);
        out.crashed.push(matches!(status, Status::Crashed(_)));
    }
    Ok(out)
}
