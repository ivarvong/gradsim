//! Shared helpers for the SR-71 tests: a world, airborne starts, a trim solver and simple pilots.
#![allow(clippy::disallowed_methods)] // tests compare, they do not need bit-portability
#![allow(dead_code)]
use simcore::air;
use simcore::controls::{Axis, Lever};
use simcore::earth::Earth;
use simcore::env::{Env, Geodetic};
use simcore::frames::{v, Body, Inertial, Rot, V};
use simcore::num::Angle;
use simcore::sr71::controls::{Controls, GearLever};
use simcore::sr71::fuel::{self, LB};
use simcore::sr71::{spawn, step, AirData, Command, Evaluation, FuelLoad, Sr71, State, FT, G0, KT};
use simcore::time::{Dt, Time};
use simcore::world::{Anchor, Spawn};

pub const HZ: u32 = 120;
pub fn dt() -> Dt {
    Dt::from_hz(HZ).unwrap()
}

/// Level ground at Edwards (Rogers Dry Lake elevation, about 700 m above the ellipsoid), 1976 atmosphere.
pub fn edwards() -> (Earth, Anchor) {
    let env = Earth::level(0.0).with_us1976();
    let at = Geodetic::parse(34.905, -117.884).unwrap();
    (env.clone(), Anchor::on_ground(&env, at, Angle::from_degrees(0.0)))
}

pub fn vehicle() -> Sr71 {
    Sr71::build().expect("the SR-71 data files parse")
}

pub fn axis(x: f64) -> Axis {
    simcore::controls::Controls::from_analog([x.clamp(-1.0, 1.0), 0.0, 0.0, 0.0, 0.0, 0.0]).unwrap().pitch
}
pub fn lever(x: f64) -> Lever {
    simcore::controls::Controls::from_analog([0.0, 0.0, 0.0, 0.0, x.clamp(0.0, 1.0), 0.0]).unwrap().throttle
}

pub fn controls(pitch: f64, roll: f64, yaw: f64, power: f64) -> Controls {
    Controls {
        pitch: axis(pitch),
        roll: axis(roll),
        yaw: axis(yaw),
        power: [lever(power), lever(power)],
        gear: GearLever::Up,
        ..Controls::PARKED
    }
}

pub fn fuel_for_weight(weight_lb: f64) -> FuelLoad {
    FuelLoad::proportional((weight_lb - fuel::ZERO_FUEL_LB) * LB).unwrap()
}

/// Speed of sound at a height above the ellipsoid in the 1976 atmosphere.
pub fn sound(height: f64) -> f64 {
    air::standard(height).unwrap().speed_of_sound()
}

/// Airborne, wings level heading north, at `height` m and `mach`, with `weight_lb`.
pub fn airborne(height: f64, mach: f64, weight_lb: f64, power: f64) -> State {
    let (env, anchor) = edwards();
    spawn(&env, &anchor, Spawn::airborne(height, mach * sound(height)).unwrap(), &fuel_for_weight(weight_lb), power)
}

pub fn evaluate<E: Env>(veh: &Sr71, env: &E, s: &State, u: &Controls) -> Evaluation {
    veh.evaluate(
        Time::at(s.body.tick, dt(), 0.0),
        &s.body.motion,
        &s.body.stores,
        &Command { controls: *u, discrete: s.discrete },
        env,
        dt().seconds(),
    )
}

/// Rotate the state's attitude by `pitch` radians about body y (nose up), keeping the velocity.
pub fn pitched(s: &State, pitch: f64) -> State {
    let mut out = *s;
    let (c, sn) = (pitch.cos(), pitch.sin());
    let r: Rot<Body, Body> = Rot::from_axes(v(c, 0.0, -sn), v(0.0, 1.0, 0.0), v(sn, 0.0, c));
    out.body.motion.att = r.then(s.body.motion.att);
    out
}

/// Residuals of straight and level flight: along-track and vertical accelerations (m/s^2, including the
/// centripetal acceleration of following the Earth's curvature) and pitch acceleration (rad/s^2).
fn residual<E: Env>(veh: &Sr71, env: &E, s: &State, u: &Controls) -> [f64; 3] {
    let e = evaluate(veh, env, s, u);
    let m = &s.body.motion;
    let t = Time::at(s.body.tick, dt(), 0.0);
    let acc: V<Inertial> = m.att.apply(e.wrench.force) * (1.0 / e.mass.mass) + env.gravity(t, m.pos);
    let local = env.locate(t, m.pos);
    let rel = m.vel - local.frame_velocity;
    let up = m.pos.unit().unwrap();
    let horizontal = rel - up * rel.dot(up);
    let along = horizontal.unit().unwrap();
    let r = m.pos.norm();
    let spin = e.mass.inertia.angular_acceleration(e.wrench.moment, m.omega);
    [acc.dot(along), acc.dot(up) + horizontal.dot(horizontal) / r, spin.y]
}

/// Trim for straight and level flight: pitch attitude, pitch stick (with trim at zero) and power. Returns the
/// trimmed state (engines spooled to the trimmed power) and controls, or None if no trim exists.
pub fn trim<E: Env>(veh: &Sr71, env: &E, s0: &State, gear: GearLever) -> Option<(State, Controls, f64)> {
    // Start from the angle of attack the lift needs at the normal-force slope.
    let a0 = air(env, s0);
    let cl = s0.body.mass.mass * G0 / (a0.qbar() * simcore::sr71::aero::S);
    let guess = (cl / (veh.aero.cn_alpha(a0.mach()) * 57.3) + 0.01).clamp(0.0, 0.25);
    let mut x = [guess, 0.05_f64, 0.8];
    let make = |x: &[f64; 3]| {
        let mut s = pitched(s0, x[0]);
        s.body.stores[fuel::TANKS] = x[2];
        s.body.stores[fuel::TANKS + 1] = x[2];
        let mut u = controls(x[1], 0.0, 0.0, x[2]);
        u.gear = gear;
        (s, u)
    };
    for _ in 0..40 {
        let (s, u) = make(&x);
        let r = residual(veh, env, &s, &u);
        if r[0].abs() + r[1].abs() < 1e-2 && r[2].abs() < 2e-3 {
            return Some((s, u, x[0]));
        }
        let mut j = [[0.0; 3]; 3];
        for k in 0..3 {
            // The stick is quantised to thousandths: perturb it by more than that.
            let h = [1e-5, 0.004, 1e-4][k];
            let mut xp = x;
            xp[k] += h;
            let (sp, up) = make(&xp);
            let rp = residual(veh, env, &sp, &up);
            for i in 0..3 {
                j[i][k] = (rp[i] - r[i]) / h;
            }
        }
        let dx = solve3(j, [-r[0], -r[1], -r[2]])?;
        let limits = [0.03, 0.2, 0.2];
        for k in 0..3 {
            x[k] += dx[k].clamp(-limits[k], limits[k]);
        }
        if !(x[1].abs() <= 1.0 && (0.0..=1.0).contains(&x[2])) {
            x[1] = x[1].clamp(-1.0, 1.0);
            x[2] = x[2].clamp(0.0, 1.0);
        }
    }
    let (s, u) = make(&x);
    let r = residual(veh, env, &s, &u);
    if r[0].abs() + r[1].abs() < 2e-2 && r[2].abs() < 5e-3 && x[2] <= 1.0 && x[2] >= 0.0 {
        return Some((s, u, x[0]));
    }
    // The thrust needed may fall in the step between military power and minimum afterburner, which no lever
    // position gives: trim vertically and in pitch with the lever just past the detent, and let it accelerate.
    let mut y = [x[0], x[1]];
    for _ in 0..30 {
        let xx = [y[0], y[1], 0.71];
        let (s, u) = make(&xx);
        let r = residual(veh, env, &s, &u);
        if r[1].abs() < 1e-2 && r[2].abs() < 2e-3 {
            return Some((s, u, y[0]));
        }
        let h = [1e-5, 0.004];
        let mut j = [[0.0; 2]; 2];
        for k in 0..2 {
            let mut yp = xx;
            yp[k] += h[k];
            let (sp, up) = make(&yp);
            let rp = residual(veh, env, &sp, &up);
            j[0][k] = (rp[1] - r[1]) / h[k];
            j[1][k] = (rp[2] - r[2]) / h[k];
        }
        let det = j[0][0] * j[1][1] - j[0][1] * j[1][0];
        if det.abs() < 1e-14 {
            return None;
        }
        let d0 = (-r[1] * j[1][1] + r[2] * j[0][1]) / det;
        let d1 = (-r[2] * j[0][0] + r[1] * j[1][0]) / det;
        y[0] += d0.clamp(-0.03, 0.03);
        y[1] = (y[1] + d1.clamp(-0.2, 0.2)).clamp(-1.0, 1.0);
    }
    None
}

fn solve3(a: [[f64; 3]; 3], b: [f64; 3]) -> Option<[f64; 3]> {
    let det = |m: [[f64; 3]; 3]| {
        m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0])
            + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0])
    };
    let d = det(a);
    if d.abs() < 1e-14 {
        return None;
    }
    let mut out = [0.0; 3];
    for k in 0..3 {
        let mut m = a;
        for i in 0..3 {
            m[i][k] = b[i];
        }
        out[k] = det(m) / d;
    }
    Some(out)
}

pub fn air<E: Env>(env: &E, s: &State) -> AirData {
    AirData::of(env, Time::at(s.body.tick, dt(), 0.0), &s.body.motion).unwrap()
}

pub fn height<E: Env>(env: &E, s: &State) -> f64 {
    env.locate(Time::at(s.body.tick, dt(), 0.0), s.body.motion.pos).altitude
}

pub fn weight_lb(s: &State) -> f64 {
    s.body.mass.mass / LB
}

pub fn fly<E: Env>(veh: &Sr71, env: &E, mut s: State, seconds: f64, mut law: impl FnMut(&State) -> Controls) -> State {
    for _ in 0..(seconds * HZ as f64) as u64 {
        let u = law(&s);
        s = step(veh, env, &s, &u, dt()).unwrap();
    }
    s
}

pub const UNITS: (f64, f64, f64, f64) = (FT, KT, LB, G0);

pub fn debug_residual<E: Env>(veh: &Sr71, env: &E, s: &State, u: &Controls) -> [f64; 3] {
    residual(veh, env, s, u)
}

/// Fuel left in each tank after the automatic sequencing has burned a full load down to `weight_lb` in
/// supersonic flight (c.g. target 24.5 %), and the c.g. path on the way: (weight lb, c.g. % MAC) every 2 000 lb.
pub fn sequenced(weight_lb: f64, mach: f64) -> (FuelLoad, Vec<(f64, f64)>) {
    let mut tanks = fuel::full();
    let mut path = Vec::new();
    let mut next_mark = f64::INFINITY;
    loop {
        let (cg, mp) = fuel::mass(&tanks);
        let w = mp.mass / LB;
        if w <= next_mark {
            path.push((w, fuel::percent_mac(cg)));
            next_mark = w - 2000.0;
        }
        if w <= weight_lb || fuel::total(&tanks) < 1.0 {
            break;
        }
        let (rate, _) = fuel::draw(&tanks, 1.0, fuel::percent_mac(cg), fuel::target_cg(mach));
        for i in 0..fuel::TANKS {
            tanks[i] = (tanks[i] + rate[i] * 5.0).max(0.0);
        }
    }
    (FuelLoad::parse(tanks).unwrap(), path)
}

/// Airborne with the fuel the sequencing leaves at this weight in supersonic flight.
pub fn cruising(height: f64, mach: f64, weight_lb: f64, power: f64) -> State {
    let (env, anchor) = edwards();
    spawn(&env, &anchor, Spawn::airborne(height, mach * sound(height)).unwrap(), &sequenced(weight_lb, mach).0, power)
}

pub mod law;

/// What the host hands the extension, read from the snapshot the way the page does.
pub fn sensed(veh: &Sr71, env: &Earth, anchor: &Anchor, s: &State, u: &Controls) -> simcore::snapshot::Snapshot {
    simcore::snapshot::observe_sr71(veh, env, anchor, dt(), s, u, simcore::snapshot::Provenance::Integrated)
}

/// Settings the pilot gives the SAS and autopilot for one call.
#[derive(Clone, Copy, Debug)]
pub struct Pilot {
    pub controls: Controls,
    pub sas: bool,
    pub mode: law::Mode,
    pub heading_hold: bool,
    pub target_heading: f64,
    pub target_pitch: f64,
    pub target_mach: f64,
}

/// Fly with the SAS/autopilot law called every 4 ticks (30 Hz), its answer held between calls, as the page does.
pub fn fly_law(veh: &Sr71, env: &Earth, s: State, seconds: f64, pilot: impl FnMut(&State, f64) -> Pilot) -> (State, Vec<Controls>) {
    fly_law_every(veh, env, s, seconds, CALL_TICKS, pilot)
}

/// How often the law is asked, in ticks.
pub const CALL_TICKS: u64 = 4;

pub fn fly_law_every(
    veh: &Sr71,
    env: &Earth,
    mut s: State,
    seconds: f64,
    every: u64,
    mut pilot: impl FnMut(&State, f64) -> Pilot,
) -> (State, Vec<Controls>) {
    let (_, anchor) = edwards();
    let mut memory = law::Memory::ZERO;
    let mut held = Controls::PARKED;
    let mut flown = Vec::new();
    let ticks = (seconds * HZ as f64) as u64;
    for tick in 0..ticks {
        let t = tick as f64 / HZ as f64;
        if tick % every == 0 {
            let p = pilot(&s, t);
            let snap = sensed(veh, env, &anchor, &s, &p.controls);
            let m = law::Flying {
                p: snap.body_rate[0],
                q: snap.body_rate[1],
                r: snap.body_rate[2],
                ay: snap.specific_force[1],
                roll: snap.roll.radians(),
                pitch: snap.pitch.radians(),
                heading: snap.heading.radians(),
                tas: snap.true_airspeed,
                mach: snap.mach,
                keas: snap.sr71.map_or(0.0, |r| r.keas),
                stick_pitch: p.controls.pitch.get(),
                stick_roll: p.controls.roll.get(),
                pedal: p.controls.yaw.get(),
                sas: p.sas,
                mode: p.mode,
                heading_hold: p.heading_hold,
                target_heading: p.target_heading,
                target_pitch: p.target_pitch,
                target_mach: p.target_mach,
                memory,
            };
            let a = law::fly(&m);
            memory = a.memory;
            let mut wire = p.controls.wire();
            wire[0] = a.pitch as i32;
            wire[1] = a.roll as i32;
            wire[2] = a.yaw as i32;
            held = Controls::parse(wire).unwrap();
        }
        flown.push(held);
        s = step(veh, env, &s, &held, dt()).unwrap();
    }
    (s, flown)
}

/// The same planet on a day `delta_t` kelvin off standard at every height, with the standard pressure profile
/// (how the manual's charts state temperature deviations).
pub struct OffStandard {
    pub earth: Earth,
    pub delta_t: f64,
}

impl Env for OffStandard {
    fn gravity(&self, t: Time, pos: V<Inertial>) -> V<Inertial> {
        self.earth.gravity(t, pos)
    }
    fn atmosphere(&self, t: Time, pos: V<Inertial>) -> simcore::env::Atmosphere {
        match self.earth.atmosphere(t, pos) {
            simcore::env::Atmosphere::Vacuum => simcore::env::Atmosphere::Vacuum,
            simcore::env::Atmosphere::Gas { density, speed_of_sound, velocity, .. } => {
                let temp = speed_of_sound * speed_of_sound / (air::GAMMA * air::R);
                let p = density * air::R * temp;
                let hot = temp + self.delta_t;
                simcore::env::Atmosphere::Gas {
                    density: p / (air::R * hot),
                    speed_of_sound: (air::GAMMA * air::R * hot).sqrt(),
                    velocity,
                    temperature: hot,
                }
            }
        }
    }
    fn surface(&self, t: Time, pos: V<Inertial>) -> simcore::env::SurfaceProbe {
        self.earth.surface(t, pos)
    }
    fn locate(&self, t: Time, pos: V<Inertial>) -> simcore::env::Local {
        self.earth.locate(t, pos)
    }
    fn place(&self, t: Time, at: Geodetic, altitude: f64) -> V<Inertial> {
        self.earth.place(t, at, altitude)
    }
}
