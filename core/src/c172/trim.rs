//! Trim: the attitude, controls and engine speed at which the C172 flies steadily.
//!
//! A steady flight condition is one where nothing in the flight coordinates of `linear` changes except the position
//! (and, in a turn, the heading at a constant rate): the velocity through the air in body axes, the body rates, roll
//! and pitch, and the crankshaft's speed all have zero derivative. `trim` solves that with Newton's method on the
//! continuous derivative `linear::rates`, the Jacobian by central differences (the general trim of Stevens, Lewis
//! and Johnson, Aircraft Control and Simulation, 3rd ed., section 3.6, with their rate-of-climb and turn-coordination
//! constraints, solved as equations where they minimise a cost).
//!
//! What is given and what is solved:
//!
//! | | given | solved |
//! |---|---|---|
//! | every condition | true airspeed, position, heading, loading, fuel, flaps, mixture, the day | angle of attack, elevator, aileron, rudder, crankshaft speed, the three body rates |
//! | path by angle (level flight, a set climb or descent) | flight-path angle through the air | throttle |
//! | path by throttle (full-power climb, glide at idle) | throttle | flight-path angle |
//! | straight | no sideslip | bank (a few tenths of a degree, against the propeller's side force) |
//! | turn | bank | sideslip (zero lateral specific force: the ball centred) and the turn rate |
//!
//! The elevator the solution needs goes on the trim wheel (stick centred), so the trimmed controls are "hands off"
//! in pitch; aileron and rudder have no trimmer in the 172 and are held. The controls are real numbers
//! (`controls::Inputs`); `Trimmed::controls` rounds them to the wire's thousandths, and `Trimmed::wire_residual`
//! says how far from steady that rounding leaves the flight.
// Matrices are indexed by row and column as the cited routines write them.
#![allow(clippy::needless_range_loop)]
use super::linear::{self, Rates, N};
use super::{Command, State, Stores, C172, ENGINE, FUEL_LEFT, FUEL_RIGHT};
use crate::controls::{Controls, Inputs, SCALE};
use crate::env::Env;
use crate::num::{self, Angle};
use crate::time::{Dt, Time};
use simkernel::step::RigidBody;

/// How the flight path is fixed.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Path {
    /// Flight-path angle through the air mass, rad (positive climbing); the throttle is solved.
    Angle(f64),
    /// Throttle lever, 0..1; the flight-path angle is solved.
    Throttle(f64),
}

/// A steady flight condition to trim for.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Condition {
    /// True airspeed, m/s.
    pub speed: f64,
    pub path: Path,
    /// Bank angle of a coordinated turn, rad (positive to the right); zero for straight flight.
    pub bank: f64,
}

impl Condition {
    pub fn level(speed: f64) -> Condition {
        Condition { speed, path: Path::Angle(0.0), bank: 0.0 }
    }
    /// A climb (or powered descent) at a throttle setting.
    pub fn climb(speed: f64, throttle: f64) -> Condition {
        Condition { speed, path: Path::Throttle(throttle), bank: 0.0 }
    }
    /// A glide with the throttle closed (the engine idling; fail it in the scenario for a dead-engine glide).
    pub fn glide(speed: f64) -> Condition {
        Condition { speed, path: Path::Throttle(0.0), bank: 0.0 }
    }
    /// A level coordinated turn at `bank` rad.
    pub fn turn(speed: f64, bank: f64) -> Condition {
        Condition { speed, path: Path::Angle(0.0), bank }
    }
    /// The words of a scenario's `trim` directive: `level`, `climb [throttle %]`, `glide`, `descend <deg>`,
    /// `turn <bank deg>`. The speed comes from the spawn.
    pub fn parse(words: &[&str], speed: f64) -> Option<Condition> {
        let number = |i: usize| words.get(i).and_then(|w| w.parse::<f64>().ok()).filter(|x| x.is_finite());
        let c = match (words.first().copied(), words.len()) {
            (Some("level"), 1) => Condition::level(speed),
            (Some("climb"), 1) => Condition::climb(speed, 1.0),
            (Some("climb"), 2) => Condition::climb(speed, number(1).filter(|p| (0.0..=100.0).contains(p))? / 100.0),
            (Some("glide"), 1) => Condition::glide(speed),
            (Some("descend"), 2) => Condition {
                path: Path::Angle(-Angle::from_degrees(number(1).filter(|d| (0.0..=30.0).contains(d))?).radians()),
                ..Condition::level(speed)
            },
            (Some("turn"), 2) => Condition::turn(speed, Angle::from_degrees(number(1).filter(|d| d.abs() <= 60.0)?).radians()),
            _ => return None,
        };
        Some(c)
    }
    /// A short label for manifests.
    pub fn label(&self) -> String {
        let path = match self.path {
            Path::Angle(0.0) => "level".to_string(),
            Path::Angle(g) => format!("path {:.3} deg", Angle::from_radians(g).degrees()),
            Path::Throttle(t) => format!("throttle {:.0} %", t * 100.0),
        };
        if self.bank == 0.0 {
            path
        } else {
            format!("{path}, bank {:.3} deg", Angle::from_radians(self.bank).degrees())
        }
    }
}

/// How steady a state is: the largest linear acceleration (m/s^2), angular acceleration (rad/s^2), attitude rate
/// off the condition (rad/s) and crankshaft acceleration (rad/s^2).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Residual {
    pub linear: f64,
    pub angular: f64,
    pub attitude: f64,
    pub engine: f64,
    /// Lateral specific force, m/s^2: the slip ball. Zero in a trimmed turn; in trimmed straight flight it is the
    /// component of gravity along the wing at the small bank that holds the heading.
    pub lateral: f64,
}

/// `trim` succeeds when the residual is below these: 1e-9 m/s^2, 1e-9 rad/s^2, 1e-10 rad/s, 1e-8 rad/s^2.
pub const TOLERANCE: Residual = Residual { linear: 1e-9, angular: 1e-9, attitude: 1e-10, engine: 1e-8, lateral: 1e-9 };
/// Newton iterations allowed.
pub const ITERATIONS: usize = 40;

/// A trimmed flight.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Trimmed {
    pub condition: Condition,
    /// The state at the trim: the given state's tick, position, heading, fuel and discrete state, with the solved
    /// attitude, velocity, rates and crankshaft speed.
    pub state: State,
    /// The controls that hold it, as real numbers, and rounded to the wire.
    pub inputs: Inputs,
    pub controls: Controls,
    /// Angle of attack, sideslip, roll, pitch, flight-path angle (rad), turn rate (rad/s), crankshaft speed (rad/s).
    pub alpha: f64,
    pub beta: f64,
    pub roll: f64,
    pub pitch: f64,
    pub path: f64,
    pub turn_rate: f64,
    pub engine_speed: f64,
    /// How steady the solution is with the real-valued controls, and with the wire's.
    pub residual: Residual,
    pub wire_residual: Residual,
    pub iterations: usize,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum TrimError {
    /// The speed must be finite and positive, the throttle 0..1, the bank under 80 degrees.
    Condition,
    /// The flight has ended or the vehicle is on the ground.
    NotFlying,
    /// Newton's method did not reach `TOLERANCE` (e.g. slower than the stall for the weight, or beyond the engine).
    NotConverged { residual: Residual },
    /// The steady state needs a control beyond its stop (the named control, and the position it would need).
    Saturated { control: &'static str, needs: f64 },
}

/// The unknowns, in order: angle of attack; bank (straight) or sideslip (turn); elevator; aileron; rudder; throttle
/// or flight-path angle; crankshaft speed; p, q, r; and in a turn the turn rate.
const UNKNOWNS: usize = 11;
const STEP: [f64; UNKNOWNS] = [1e-6, 1e-6, 1e-6, 1e-6, 1e-6, 1e-6, 1e-4, 1e-7, 1e-7, 1e-7, 1e-7];
/// The most one Newton step may move each unknown.
const LIMIT: [f64; UNKNOWNS] = [0.05, 0.1, 0.3, 0.3, 0.3, 0.2, 40.0, 0.2, 0.2, 0.2, 0.2];

struct Problem<'a, E: Env> {
    veh: &'a C172,
    env: &'a E,
    start: &'a State,
    base: Inputs,
    cond: Condition,
    dt: Dt,
    origin: linear::Origin,
    heading: f64,
    altitude: f64,
}

struct Point {
    z: [f64; N],
    inputs: Inputs,
    turn_rate: f64,
    path: f64,
}

impl<E: Env> Problem<'_, E> {
    fn turning(&self) -> bool {
        self.cond.bank != 0.0
    }

    fn unknowns(&self) -> usize {
        if self.turning() {
            UNKNOWNS
        } else {
            UNKNOWNS - 1
        }
    }

    /// The flight coordinates and controls for a vector of unknowns.
    fn point(&self, x: &[f64; UNKNOWNS]) -> Point {
        let alpha = x[0];
        let (roll, beta) = if self.turning() { (self.cond.bank, x[1]) } else { (x[1], 0.0) };
        let (throttle, path) = match self.cond.path {
            Path::Angle(g) => (x[5], g),
            Path::Throttle(t) => (t, x[5]),
        };
        let (sa, ca) = (num::sin(alpha), num::cos(alpha));
        let (sb, cb) = (num::sin(beta), num::cos(beta));
        // The pitch attitude that gives the flight-path angle (Stevens, Lewis and Johnson, eq. 3.6-3):
        // sin(path) = a sin(pitch) - b cos(pitch), a = cos(alpha) cos(beta), b = sin(roll) sin(beta) + cos(roll) sin(alpha) cos(beta).
        let (a, b) = (ca * cb, num::sin(roll) * sb + num::cos(roll) * sa * cb);
        let sg = num::sin(path);
        let root = num::sqrt((a * a - sg * sg + b * b).max(0.0));
        let pitch = num::atan2(a * b + sg * root, a * a - sg * sg);
        let v = self.cond.speed;
        let mut z = [0.0; N];
        z[linear::U] = v * ca * cb;
        z[linear::V_] = v * sb;
        z[linear::W] = v * sa * cb;
        z[linear::P] = x[7];
        z[linear::Q] = x[8];
        z[linear::R] = x[9];
        z[linear::ROLL] = roll;
        z[linear::PITCH] = pitch;
        z[linear::HEADING] = self.heading;
        z[linear::ALTITUDE] = self.altitude;
        z[linear::SPEED] = x[6];
        let inputs = Inputs { pitch: 0.0, trim: x[2], roll: x[3], yaw: x[4], throttle, ..self.base };
        Point { z, inputs, turn_rate: if self.turning() { x[10] } else { 0.0 }, path }
    }

    fn stores(&self, speed: f64) -> Stores {
        let mut s = self.start.body.stores;
        s[ENGINE] = speed;
        s
    }

    fn rates(&self, p: &Point, inputs: &Inputs) -> Rates {
        let tick = self.start.body.tick;
        let t = Time::at(tick, self.dt, 0.0);
        let (motion, speed) = linear::from_flight(self.env, t, &self.origin, &p.z);
        let cmd = Command { inputs: *inputs, discrete: self.start.discrete };
        linear::rates(self.veh, self.env, tick, self.dt, &motion, &self.stores(speed), &cmd)
    }

    /// The equations: the seven accelerations, the three attitude rates against the condition, and in a turn the
    /// lateral specific force.
    fn equations(&self, x: &[f64; UNKNOWNS]) -> [f64; UNKNOWNS] {
        let p = self.point(x);
        let r = self.rates(&p, &p.inputs);
        let z = r.z;
        let mut f = [0.0; UNKNOWNS];
        f[..6].copy_from_slice(&z[..6]);
        f[6] = z[linear::ROLL];
        f[7] = z[linear::PITCH];
        f[8] = z[linear::HEADING] - p.turn_rate;
        f[9] = z[linear::SPEED];
        f[10] = if self.turning() { r.specific_force.y } else { 0.0 };
        f
    }

    fn residual(&self, p: &Point, inputs: &Inputs) -> Residual {
        let r = self.rates(p, inputs);
        let z = r.z;
        let most = |xs: &[f64]| xs.iter().fold(0.0_f64, |m, x| m.max(x.abs()));
        Residual {
            linear: most(&z[..3]),
            angular: most(&z[3..6]),
            attitude: most(&[z[linear::ROLL], z[linear::PITCH], z[linear::HEADING] - p.turn_rate]),
            engine: z[linear::SPEED].abs(),
            lateral: r.specific_force.y.abs(),
        }
    }
}

fn within(r: &Residual, turning: bool) -> bool {
    let t = &TOLERANCE;
    r.linear <= t.linear
        && r.angular <= t.angular
        && r.attitude <= t.attitude
        && r.engine <= t.engine
        && (!turning || r.lateral <= t.lateral)
}

/// Solve the n by n system `a x = b` in place by Gaussian elimination with partial pivoting. `None` if singular.
pub fn solve(a: &mut [Vec<f64>], b: &mut [f64]) -> Option<Vec<f64>> {
    let n = b.len();
    for k in 0..n {
        let pivot = (k..n).fold(k, |best, i| if a[i][k].abs() > a[best][k].abs() { i } else { best });
        if a[pivot][k] == 0.0 || !a[pivot][k].is_finite() {
            return None;
        }
        a.swap(pivot, k);
        b.swap(pivot, k);
        for i in k + 1..n {
            let m = a[i][k] / a[k][k];
            if m != 0.0 {
                for j in k..n {
                    a[i][j] -= m * a[k][j];
                }
                b[i] -= m * b[k];
            }
        }
    }
    let mut x = vec![0.0; n];
    for k in (0..n).rev() {
        let s: f64 = (k + 1..n).map(|j| a[k][j] * x[j]).sum();
        x[k] = (b[k] - s) / a[k][k];
    }
    Some(x)
}

/// The start of a session: the spawned state, trimmed if the scenario asks for it and the spawn is airborne, with
/// the controls the session then holds, and how the trim went (`None` when none was asked for). A trim that fails
/// leaves the spawn as it was, with neutral controls.
pub fn at_spawn<E: Env>(
    veh: &C172,
    env: &E,
    spawned: State,
    how: crate::world::Spawn,
    scenario: &super::scenario::Scenario,
    dt: Dt,
) -> (State, Controls, Option<Result<Trimmed, TrimError>>) {
    let asked = match (how, &scenario.trim) {
        (crate::world::Spawn::Airborne { speed, .. }, Some(words)) => {
            Condition::parse(&words.split_whitespace().collect::<Vec<_>>(), speed)
        }
        _ => None,
    };
    match asked.map(|cond| trim(veh, env, &spawned, &Controls::NEUTRAL, &cond, dt)) {
        Some(Ok(t)) => (t.state, t.controls, Some(Ok(t))),
        Some(Err(e)) => (spawned, Controls::NEUTRAL, Some(Err(e))),
        None => (spawned, Controls::NEUTRAL, None),
    }
}

fn round(x: f64) -> i32 {
    (x * SCALE as f64).round() as i32
}

/// Trim the C172 for `cond` where `start` is: same place, heading, fuel, loading, flaps and systems; the switches
/// (mixture, carburettor heat, magnetos, fuel selector) of `base`. Deterministic: a fixed sequence of IEEE
/// operations on its arguments.
pub fn trim<E: Env>(veh: &C172, env: &E, start: &State, base: &Controls, cond: &Condition, dt: Dt) -> Result<Trimmed, TrimError> {
    let throttle_ok = match cond.path {
        Path::Angle(g) => g.is_finite() && g.abs() < 1.0,
        Path::Throttle(t) => (0.0..=1.0).contains(&t),
    };
    if !(cond.speed.is_finite() && cond.speed > 1.0 && throttle_ok && cond.bank.abs() < 1.4) {
        return Err(TrimError::Condition);
    }
    if start.status != crate::sim::Status::Flying {
        return Err(TrimError::NotFlying);
    }
    let t = Time::at(start.body.tick, dt, 0.0);
    let m = &start.body.motion;
    let origin = linear::Origin::here(env, t, m.pos);
    let here = linear::to_flight(env, t, &origin, m, &start.body.stores);
    let problem = Problem {
        veh,
        env,
        start,
        base: base.into(),
        cond: *cond,
        dt,
        origin,
        heading: here[linear::HEADING],
        altitude: here[linear::ALTITUDE],
    };
    let n = problem.unknowns();
    // Start: a few degrees of angle of attack, cruise power and speed, the body turning with the planet (and the turn).
    let turn_guess = if cond.bank == 0.0 { 0.0 } else { 9.81 * num::sin(cond.bank) / num::cos(cond.bank) / cond.speed };
    let spin = [here[linear::P], here[linear::Q] + turn_guess * num::sin(cond.bank), here[linear::R] + turn_guess * num::cos(cond.bank)];
    let free = match cond.path {
        Path::Angle(_) => 0.6,
        Path::Throttle(t) => 0.12 * (t - 0.55) / 0.45,
    };
    let mut x = [0.05, 0.0, 0.0, 0.0, 0.0, free, 2300.0 / super::engine::RPM, spin[0], spin[1], spin[2], turn_guess];
    let mut iterations = 0;
    let size = |f: &[f64; UNKNOWNS]| f.iter().fold(0.0_f64, |m, v| m.max(v.abs()));
    let mut f = problem.equations(&x);
    while iterations < ITERATIONS {
        let p = problem.point(&x);
        if within(&problem.residual(&p, &p.inputs), problem.turning()) {
            break;
        }
        iterations += 1;
        let mut jac = vec![vec![0.0; n]; n];
        for j in 0..n {
            let (mut hi, mut lo) = (x, x);
            hi[j] += STEP[j];
            lo[j] -= STEP[j];
            let (fh, fl) = (problem.equations(&hi), problem.equations(&lo));
            for i in 0..n {
                jac[i][j] = (fh[i] - fl[i]) / (2.0 * STEP[j]);
            }
        }
        let mut rhs: Vec<f64> = f[..n].iter().map(|v| -v).collect();
        let Some(dx) = solve(&mut jac, &mut rhs) else { break };
        // The whole step shortened so that no unknown moves past its limit, then halved while it does not help.
        let scale = (0..n).fold(1.0_f64, |s, j| if dx[j].abs() > LIMIT[j] { s.min(LIMIT[j] / dx[j].abs()) } else { s });
        let mut k = scale;
        let mut accepted = false;
        for _ in 0..12 {
            let mut tried = x;
            for j in 0..n {
                tried[j] += k * dx[j];
            }
            let f_tried = problem.equations(&tried);
            if size(&f_tried).is_finite() && (size(&f_tried) < size(&f) || k < 1.0e-3) {
                (x, f) = (tried, f_tried);
                accepted = true;
                break;
            }
            k *= 0.5;
        }
        if !accepted {
            break;
        }
    }
    let p = problem.point(&x);
    let residual = problem.residual(&p, &p.inputs);
    if !within(&residual, problem.turning()) {
        return Err(TrimError::NotConverged { residual });
    }
    let u = &p.inputs;
    for (control, value, low) in [("trim", u.trim, -1.0), ("roll", u.roll, -1.0), ("yaw", u.yaw, -1.0), ("throttle", u.throttle, 0.0)] {
        if !(low..=1.0).contains(&value) {
            return Err(TrimError::Saturated { control, needs: value });
        }
    }
    let (motion, speed) = linear::from_flight(env, t, &problem.origin, &p.z);
    let stores = problem.stores(speed);
    let mass = super::mass::mass_props(&start.discrete.loading, [stores[FUEL_LEFT], stores[FUEL_RIGHT]]).0;
    let state = State { body: RigidBody { tick: start.body.tick, motion, stores, mass }, ..*start };
    let mut wire = base.wire();
    wire[0] = 0;
    wire[1] = round(u.roll);
    wire[2] = round(u.yaw);
    wire[3] = round(u.trim);
    wire[4] = round(u.throttle);
    let controls = Controls::parse(wire).map_err(|_| TrimError::Condition)?;
    let wire_residual = problem.residual(&p, &(&controls).into());
    let (roll, beta) = if problem.turning() { (cond.bank, x[1]) } else { (x[1], 0.0) };
    Ok(Trimmed {
        condition: *cond,
        state,
        inputs: *u,
        controls,
        alpha: x[0],
        beta,
        roll,
        pitch: p.z[linear::PITCH],
        path: p.path,
        turn_rate: p.turn_rate,
        engine_speed: speed,
        residual,
        wire_residual,
        iterations,
    })
}
