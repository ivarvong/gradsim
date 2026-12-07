//! The C172 in flight coordinates, its continuous derivative there, and its linearisation by central differences.
//!
//! The kernel integrates an inertial position and velocity, a quaternion and a body rate on a turning, round Earth.
//! Steady flight is not a fixed point of that state (the position moves, the quaternion turns with the Earth), so
//! its Jacobian there has no modes to read. The flight coordinates `z` below are the ones in which steady flight is
//! an equilibrium, and they are the textbook's state: Stevens, Lewis and Johnson, Aircraft Control and Simulation,
//! 3rd ed., section 2.5 (the flat-Earth body-axes equations), with the engine's speed added because this model
//! integrates it.
//!
//! | index | name | unit | meaning |
//! |---|---|---|---|
//! | 0..3 | u, v, w | m/s | velocity through the air mass at the centre of mass (wind included), body axes |
//! | 3..6 | p, q, r | rad/s | angular velocity relative to inertial space, body axes (the kernel's `omega`) |
//! | 6..9 | roll, pitch, heading | rad | Euler angles of the body from the local north-east-down frame |
//! | 9, 10 | north, east | m | offset from an origin in the origin's north-east plane |
//! | 11 | altitude | m | height above the ellipsoid |
//! | 12 | engine_speed | rad/s | crankshaft speed |
//!
//! The fuel in the two tanks is held fixed (it changes the mass over hours, not the modes), and so is the discrete
//! state (flaps, engine temperatures, failures, the turbulence filters). Controls for the input matrix: elevator
//! (`pitch`, to which the trim wheel adds), aileron (`roll`), rudder (`yaw`) and `throttle`, in the units of
//! `controls::Inputs` (fraction of travel).
//!
//! Two linearisations, both by central differences in `z` and the controls:
//! - `linearize`: A = d(dz/dt)/dz and B = d(dz/dt)/du of the continuous derivative `rates` (the force model at one
//!   instant, with the kinematics written out);
//! - `linearize_step`: Ad = dz[k+1]/dz[k] and Bd = dz[k+1]/du[k] of the pure step (the kernel's RK4 over one tick,
//!   controls and discrete state held).
//!
//! They describe the same dynamics: the eigenvalues of Ad are exp(lambda dt) for the eigenvalues lambda of A, to
//! the integrator's fifth-order error (`core/tests/linear.rs` checks it).
// Matrices are indexed by row and column as the cited routines write them.
#![allow(clippy::needless_range_loop)]
use super::{mass, Command, Discrete, State, Stepped, Stores, C172, ENGINE, FUEL_LEFT, FUEL_RIGHT};
use crate::controls::Inputs;
use crate::env::{Atmosphere, Env, Geodetic};
use crate::frames::{v, Body, Inertial, Ned, Rot, V};
use crate::num;
use crate::time::{Dt, Tick, Time};
use simkernel::body::Motion;
use simkernel::step::RigidBody;

/// The number of flight coordinates and of controls.
pub const N: usize = 13;
pub const M: usize = 4;
pub const NAMES: [(&str, &str); N] = [
    ("u", "m/s"),
    ("v", "m/s"),
    ("w", "m/s"),
    ("p", "rad/s"),
    ("q", "rad/s"),
    ("r", "rad/s"),
    ("roll", "rad"),
    ("pitch", "rad"),
    ("heading", "rad"),
    ("north", "m"),
    ("east", "m"),
    ("altitude", "m"),
    ("engine_speed", "rad/s"),
];
pub const CONTROL_NAMES: [&str; M] = ["pitch", "roll", "yaw", "throttle"];
pub const U: usize = 0;
pub const V_: usize = 1;
pub const W: usize = 2;
pub const P: usize = 3;
pub const Q: usize = 4;
pub const R: usize = 5;
pub const ROLL: usize = 6;
pub const PITCH: usize = 7;
pub const HEADING: usize = 8;
pub const NORTH: usize = 9;
pub const EAST: usize = 10;
pub const ALTITUDE: usize = 11;
pub const SPEED: usize = 12;

/// Central-difference half steps for each coordinate and for the controls. CHOSEN: large against the solvers'
/// 1e-12 tolerances and rounding, small against the curvature of the forces (the test compares two step sizes).
pub const STEPS: [f64; N] = [1e-3, 1e-3, 1e-3, 1e-5, 1e-5, 1e-5, 1e-5, 1e-5, 1e-5, 1.0, 1.0, 1.0, 1e-2];
pub const CONTROL_STEP: f64 = 1e-4;

/// Where north and east are measured from.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Origin {
    pub at: V<Inertial>,
    pub ned: Rot<Ned, Inertial>,
}

impl Origin {
    pub fn here<E: Env>(env: &E, t: Time, pos: V<Inertial>) -> Origin {
        Origin { at: pos, ned: env.locate(t, pos).ned }
    }
}

/// The body's attitude from the local level frame for roll, pitch and heading (the aerospace 3-2-1 sequence).
pub fn attitude(roll: f64, pitch: f64, heading: f64) -> Rot<Body, Ned> {
    let (sr, cr) = (num::sin(roll), num::cos(roll));
    let (sp, cp) = (num::sin(pitch), num::cos(pitch));
    let (sy, cy) = (num::sin(heading), num::cos(heading));
    Rot::from_axes(
        v(cp * cy, cp * sy, -sp),
        v(sr * sp * cy - cr * sy, sr * sp * sy + cr * cy, sr * cp),
        v(cr * sp * cy + sr * sy, cr * sp * sy - sr * cy, cr * cp),
    )
}

/// The velocity of the air mass at a point (the planet's turning and the wind); the ground's in a vacuum.
pub fn air_velocity<E: Env>(env: &E, t: Time, pos: V<Inertial>) -> V<Inertial> {
    match env.atmosphere(t, pos) {
        Atmosphere::Gas { velocity, .. } => velocity,
        Atmosphere::Vacuum => env.locate(t, pos).frame_velocity,
    }
}

/// The flight coordinates of a motion.
pub fn to_flight<E: Env>(env: &E, t: Time, origin: &Origin, m: &Motion, s: &Stores) -> [f64; N] {
    let local = env.locate(t, m.pos);
    let air = m.att.inverse().apply(m.vel - air_velocity(env, t, m.pos));
    let (roll, pitch, heading) = m.att.then(local.ned.inverse()).euler();
    let offset = origin.ned.inverse().apply(m.pos - origin.at);
    [air.x, air.y, air.z, m.omega.x, m.omega.y, m.omega.z, roll, pitch, heading, offset.x, offset.y, local.altitude, s[ENGINE]]
}

/// The motion and crankshaft speed with these flight coordinates.
pub fn from_flight<E: Env>(env: &E, t: Time, origin: &Origin, z: &[f64; N]) -> (Motion, f64) {
    // North and east pick the point of the ground; the altitude is set above it.
    let under = env.locate(t, origin.at + origin.ned.apply(v(z[NORTH], z[EAST], 0.0)));
    let pos = env.place(t, Geodetic::from_angles(under.at.lat(), under.at.lon()), z[ALTITUDE]);
    let local = env.locate(t, pos);
    let att = attitude(z[ROLL], z[PITCH], z[HEADING]).then(local.ned);
    let vel = air_velocity(env, t, pos) + att.apply(v(z[U], z[V_], z[W]));
    (Motion { pos, vel, att, omega: v(z[P], z[Q], z[R]) }, z[SPEED])
}

/// The continuous derivative at one instant.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Rates {
    /// d z / d t, in `NAMES` order.
    pub z: [f64; N],
    /// What an accelerometer at the centre of mass reads, body axes, m/s^2 (the forces other than gravity over the
    /// mass). Its y component is the slip ball.
    pub specific_force: V<Body>,
}

/// The time derivative of the flight coordinates at tick `tick`: the force model's accelerations and the
/// kinematics of a body over a turning, round planet.
///
/// - (u, v, w)' = -omega x (u, v, w) + R'(a - D v_air / D t), with `a` the inertial acceleration and the air mass's
///   velocity differentiated along the path (by central difference over one tick each way: it is the planet's
///   turning plus the wind, smooth in both).
/// - (p, q, r)' from Euler's equations (`Inertia::angular_acceleration`).
/// - Euler angle rates from the body's rate relative to the local level frame: omega less the planet's spin and
///   the transport rate of the level frame over the ground (taken on a sphere of the local geocentric radius).
/// - north', east' and altitude' are the velocity over the ground in the local level frame.
/// - the crankshaft's acceleration from its torque balance.
pub fn rates<E: Env>(veh: &C172, env: &E, tick: Tick, dt: Dt, m: &Motion, s: &Stores, cmd: &Command) -> Rates {
    let t = Time::at(tick, dt, 0.0);
    let e = veh.evaluate(t, m, s, cmd, env);
    let specific = e.wrench.force * (1.0 / e.mass.mass);
    let acc = m.att.apply(specific) + env.gravity(t, m.pos);
    let spin = e.mass.inertia.angular_acceleration(e.wrench.moment, m.omega);
    let local = env.locate(t, m.pos);
    let h = dt.seconds();
    let along = |k: f64| air_velocity(env, Time::at(tick, dt, k), m.pos + m.vel * (k * h));
    let air_rate = (along(1.0) - along(-1.0)) * (1.0 / (2.0 * h));
    let to_body = m.att.inverse();
    let air = to_body.apply(m.vel - air_velocity(env, t, m.pos));
    let air_dot = to_body.apply(acc - air_rate) - m.omega.cross(air);
    let ground = local.ned.inverse().apply(m.vel - local.frame_velocity);
    let radius = m.pos.norm();
    let transport: V<Ned> = v(ground.y / radius, -ground.x / radius, -ground.y * local.at.lat().tan() / radius);
    let turning = m.omega - to_body.apply(local.frame_spin + local.ned.apply(transport));
    let (roll, pitch, _) = m.att.then(local.ned.inverse()).euler();
    let (sr, cr) = (num::sin(roll), num::cos(roll));
    let (sp, cp) = (num::sin(pitch), num::cos(pitch));
    let level = turning.y * sr + turning.z * cr;
    Rates {
        z: [
            air_dot.x,
            air_dot.y,
            air_dot.z,
            spin.x,
            spin.y,
            spin.z,
            turning.x + level * sp / cp,
            turning.y * cr - turning.z * sr,
            level / cp,
            ground.x,
            ground.y,
            -ground.z,
            e.flow[ENGINE],
        ],
        specific_force: specific,
    }
}

/// A linear model about a point: `a` is N by N and `b` N by M, row-major (`a[i * N + j]` = d out_i / d z_j).
#[derive(Clone, Debug, PartialEq)]
pub struct Linear {
    pub a: Vec<f64>,
    pub b: Vec<f64>,
    /// The point: flight coordinates and the four controls.
    pub z: [f64; N],
    pub u: [f64; M],
    /// What the model maps the point to: dz/dt for `linearize`, the next z for `linearize_step`.
    pub f: [f64; N],
}

fn control(u: &Inputs) -> [f64; M] {
    [u.pitch, u.roll, u.yaw, u.throttle]
}

fn with_control(u: &Inputs, k: usize, value: f64) -> Inputs {
    let mut out = *u;
    match k {
        0 => out.pitch = value,
        1 => out.roll = value,
        2 => out.yaw = value,
        _ => out.throttle = value,
    }
    out
}

/// Central differences of `f` (flight coordinates and inputs to N numbers) about a state. `wrap` names an output
/// that is an angle, whose difference is taken the short way round.
fn differences<E: Env>(
    env: &E,
    t: Time,
    state: &State,
    inputs: &Inputs,
    scale: f64,
    wrap: Option<usize>,
    f: impl Fn(&Motion, &Stores, &Inputs) -> [f64; N],
) -> Linear {
    let m = &state.body.motion;
    let held = state.body.stores;
    let origin = Origin::here(env, t, m.pos);
    let z = to_flight(env, t, &origin, m, &state.body.stores);
    let at = |z: &[f64; N], u: &Inputs| {
        let (motion, speed) = from_flight(env, t, &origin, z);
        // The engine speed is a flight coordinate; the tanks and the tyres' deflections are held as they are.
        let mut stores = held;
        stores[super::ENGINE] = speed;
        f(&motion, &stores, u)
    };
    let turn = |x: f64| {
        if x > core::f64::consts::PI {
            x - 2.0 * core::f64::consts::PI
        } else if x < -core::f64::consts::PI {
            x + 2.0 * core::f64::consts::PI
        } else {
            x
        }
    };
    let slope = |hi: [f64; N], lo: [f64; N], h: f64, out: &mut [f64], cols: usize, j: usize| {
        for i in 0..N {
            let d = hi[i] - lo[i];
            out[i * cols + j] = if wrap == Some(i) { turn(d) } else { d } / (2.0 * h);
        }
    };
    let mut a = vec![0.0; N * N];
    for j in 0..N {
        let h = STEPS[j] * scale;
        let (mut hi, mut lo) = (z, z);
        hi[j] += h;
        lo[j] -= h;
        slope(at(&hi, inputs), at(&lo, inputs), h, &mut a, N, j);
    }
    let u = control(inputs);
    let mut b = vec![0.0; N * M];
    for j in 0..M {
        let h = CONTROL_STEP * scale;
        slope(at(&z, &with_control(inputs, j, u[j] + h)), at(&z, &with_control(inputs, j, u[j] - h)), h, &mut b, M, j);
    }
    Linear { a, b, z, u, f: at(&z, inputs) }
}

/// A and B of the continuous derivative about `state` with `inputs` held: d(dz/dt) = A dz + B du. `scale`
/// multiplies the difference steps (1 for `STEPS`).
pub fn linearize<E: Env>(veh: &C172, env: &E, state: &State, inputs: &Inputs, dt: Dt, scale: f64) -> Linear {
    let tick = state.body.tick;
    let discrete: Discrete = state.discrete;
    differences(env, Time::at(tick, dt, 0.0), state, inputs, scale, None, |m, s, u| {
        rates(veh, env, tick, dt, m, s, &Command { inputs: *u, discrete }).z
    })
}

/// Ad and Bd of one pure step about `state` with `inputs` held: dz[k+1] = Ad dz[k] + Bd du[k], both in the
/// coordinates of the origin at `state` (north and east are offsets from where the step starts). The kernel's
/// integration only: the discrete state is held, as it is inside a tick.
pub fn linearize_step<E: Env>(veh: &C172, env: &E, state: &State, inputs: &Inputs, dt: Dt, scale: f64) -> Linear {
    let tick = state.body.tick;
    let discrete: Discrete = state.discrete;
    let loading = discrete.loading;
    let origin = Origin::here(env, Time::at(tick, dt, 0.0), state.body.motion.pos);
    let after = Time::at(tick, dt, 1.0);
    differences(env, Time::at(tick, dt, 0.0), state, inputs, scale, Some(HEADING), |m, s, u| {
        let body = RigidBody { tick, motion: *m, stores: *s, mass: mass::mass_props(&loading, [s[FUEL_LEFT], s[FUEL_RIGHT]]).0 };
        match simkernel::step::step(&Stepped { vehicle: veh, loading, params: None }, env, &body, &Command { inputs: *u, discrete }, dt) {
            Ok(next) => to_flight(env, after, &origin, &next.motion, &next.stores),
            Err(_) => [f64::NAN; N],
        }
    })
}

// ---- Eigenvalues ----------------------------------------------------------------------------------------------

/// The eigenvalues (real, imaginary) of a real `n` by `n` matrix, row-major: balancing, reduction to Hessenberg form
/// by elimination, and the shifted QR iteration (Press et al., Numerical Recipes, 2nd ed., section 11.5 and 11.6:
/// `balanc`, `elmhes`, `hqr`; the EISPACK routines of the same names). `None` if the iteration does not converge.
pub fn eigenvalues(matrix: &[f64], n: usize) -> Option<Vec<[f64; 2]>> {
    let mut a: Vec<Vec<f64>> = (0..n).map(|i| matrix[i * n..(i + 1) * n].to_vec()).collect();
    if n == 0 || a.iter().flatten().any(|x| !x.is_finite()) {
        return None;
    }
    balance(&mut a);
    hessenberg(&mut a);
    hqr(&mut a)
}

fn balance(a: &mut [Vec<f64>]) {
    let n = a.len();
    loop {
        let mut done = true;
        for i in 0..n {
            let (mut c, mut r) = (0.0, 0.0);
            for j in 0..n {
                if j != i {
                    c += a[j][i].abs();
                    r += a[i][j].abs();
                }
            }
            if c != 0.0 && r != 0.0 {
                let (mut f, s) = (1.0, c + r);
                let mut g = r / 2.0;
                while c < g {
                    f *= 2.0;
                    c *= 4.0;
                }
                g = r * 2.0;
                while c > g {
                    f /= 2.0;
                    c /= 4.0;
                }
                if (c + r) / f < 0.95 * s {
                    done = false;
                    let g = 1.0 / f;
                    for j in 0..n {
                        a[i][j] *= g;
                    }
                    for row in a.iter_mut() {
                        row[i] *= f;
                    }
                }
            }
        }
        if done {
            break;
        }
    }
}

fn hessenberg(a: &mut [Vec<f64>]) {
    let n = a.len();
    for m in 1..n.saturating_sub(1) {
        let (mut x, mut pivot) = (0.0_f64, m);
        for (j, row) in a.iter().enumerate().skip(m) {
            if row[m - 1].abs() > x.abs() {
                x = row[m - 1];
                pivot = j;
            }
        }
        if pivot != m {
            a.swap(pivot, m);
            for row in a.iter_mut() {
                row.swap(pivot, m);
            }
        }
        if x != 0.0 {
            for i in m + 1..n {
                let y = a[i][m - 1] / x;
                if y != 0.0 {
                    for j in m - 1..n {
                        a[i][j] -= y * a[m][j];
                    }
                    for row in a.iter_mut() {
                        row[m] += y * row[i];
                    }
                }
            }
        }
    }
    for (i, row) in a.iter_mut().enumerate() {
        for x in row.iter_mut().take(i.saturating_sub(1)) {
            *x = 0.0;
        }
    }
}

fn sign(a: f64, b: f64) -> f64 {
    if b >= 0.0 {
        a.abs()
    } else {
        -a.abs()
    }
}

fn hqr(a: &mut [Vec<f64>]) -> Option<Vec<[f64; 2]>> {
    let n = a.len();
    let mut out = vec![[0.0; 2]; n];
    let mut anorm = 0.0;
    for (i, row) in a.iter().enumerate() {
        for x in row.iter().skip(i.saturating_sub(1)) {
            anorm += x.abs();
        }
    }
    let mut remaining = n;
    let mut t = 0.0;
    while remaining > 0 {
        let nn = remaining - 1;
        let mut its = 0;
        loop {
            // The lowest negligible subdiagonal element splits the matrix.
            let mut l = nn;
            while l >= 1 {
                let s = a[l - 1][l - 1].abs() + a[l][l].abs();
                let s = if s == 0.0 { anorm } else { s };
                if a[l][l - 1].abs() + s == s {
                    a[l][l - 1] = 0.0;
                    break;
                }
                l -= 1;
            }
            let mut x = a[nn][nn];
            if l == nn {
                out[nn] = [x + t, 0.0];
                remaining -= 1;
                break;
            }
            let mut y = a[nn - 1][nn - 1];
            let mut w = a[nn][nn - 1] * a[nn - 1][nn];
            if l == nn - 1 {
                let p = 0.5 * (y - x);
                let q = p * p + w;
                let z = num::sqrt(q.abs());
                x += t;
                if q >= 0.0 {
                    let z = p + sign(z, p);
                    out[nn - 1] = [x + z, 0.0];
                    out[nn] = [if z != 0.0 { x - w / z } else { x + z }, 0.0];
                } else {
                    out[nn - 1] = [x + p, -z];
                    out[nn] = [x + p, z];
                }
                remaining -= 2;
                break;
            }
            if its == 60 {
                return None;
            }
            if its == 10 || its == 20 {
                // An exceptional shift.
                t += x;
                for (i, row) in a.iter_mut().enumerate().take(nn + 1) {
                    row[i] -= x;
                }
                let s = a[nn][nn - 1].abs() + a[nn - 1][nn - 2].abs();
                x = 0.75 * s;
                y = x;
                w = -0.4375 * s * s;
            }
            its += 1;
            let mut m = nn - 2;
            let (mut p, mut q, mut r);
            loop {
                let z = a[m][m];
                let (r0, s0) = (x - z, y - z);
                p = (r0 * s0 - w) / a[m + 1][m] + a[m][m + 1];
                q = a[m + 1][m + 1] - z - r0 - s0;
                r = a[m + 2][m + 1];
                let s = p.abs() + q.abs() + r.abs();
                p /= s;
                q /= s;
                r /= s;
                if m == l {
                    break;
                }
                let u = a[m][m - 1].abs() * (q.abs() + r.abs());
                let v = p.abs() * (a[m - 1][m - 1].abs() + z.abs() + a[m + 1][m + 1].abs());
                if u + v == v {
                    break;
                }
                m -= 1;
            }
            for i in m + 2..=nn {
                a[i][i - 2] = 0.0;
                if i != m + 2 {
                    a[i][i - 3] = 0.0;
                }
            }
            for k in m..nn {
                if k != m {
                    p = a[k][k - 1];
                    q = a[k + 1][k - 1];
                    r = if k != nn - 1 { a[k + 2][k - 1] } else { 0.0 };
                    x = p.abs() + q.abs() + r.abs();
                    if x != 0.0 {
                        p /= x;
                        q /= x;
                        r /= x;
                    }
                }
                let s = sign(num::sqrt(p * p + q * q + r * r), p);
                if s != 0.0 {
                    if k == m {
                        if l != m {
                            a[k][k - 1] = -a[k][k - 1];
                        }
                    } else {
                        a[k][k - 1] = -s * x;
                    }
                    p += s;
                    x = p / s;
                    y = q / s;
                    let z = r / s;
                    q /= p;
                    r /= p;
                    for j in k..=nn {
                        let mut pp = a[k][j] + q * a[k + 1][j];
                        if k != nn - 1 {
                            pp += r * a[k + 2][j];
                            a[k + 2][j] -= pp * z;
                        }
                        a[k + 1][j] -= pp * y;
                        a[k][j] -= pp * x;
                    }
                    let last = if nn < k + 3 { nn } else { k + 3 };
                    for row in a.iter_mut().take(last + 1).skip(l) {
                        let mut pp = x * row[k] + y * row[k + 1];
                        if k != nn - 1 {
                            pp += z * row[k + 2];
                            row[k + 2] -= pp * r;
                        }
                        row[k + 1] -= pp * q;
                        row[k] -= pp;
                    }
                }
            }
        }
    }
    Some(out)
}

// ---- Modes ----------------------------------------------------------------------------------------------------

/// One mode of the linear model: a real eigenvalue, or a complex pair (given once, positive imaginary part).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Mode {
    /// The eigenvalue, 1/s.
    pub real: f64,
    pub imag: f64,
}

impl Mode {
    /// Undamped natural frequency, rad/s (the eigenvalue's modulus).
    pub fn frequency(&self) -> f64 {
        num::sqrt(self.real * self.real + self.imag * self.imag)
    }
    /// Damping ratio: 1 or more for a real stable root, negative for a divergence.
    pub fn damping(&self) -> f64 {
        let w = self.frequency();
        if w > 0.0 {
            -self.real / w
        } else {
            0.0
        }
    }
    /// Time constant of a real root, s (negative: time to grow by e).
    pub fn time_constant(&self) -> f64 {
        -1.0 / self.real
    }
    /// Period of an oscillation, s.
    pub fn period(&self) -> f64 {
        2.0 * core::f64::consts::PI / self.imag
    }
}

/// The classical modes, each `None` when the model does not have it in that form (e.g. a short period that has
/// split into two real roots).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Modes {
    pub short_period: Option<Mode>,
    pub phugoid: Option<Mode>,
    /// The crankshaft's speed settling against the propeller's torque (a real root).
    pub engine: Option<Mode>,
    pub dutch_roll: Option<Mode>,
    pub roll: Option<Mode>,
    pub spiral: Option<Mode>,
}

/// The rows and columns `keep` of an N by N matrix.
pub fn block(a: &[f64], keep: &[usize]) -> Vec<f64> {
    keep.iter().flat_map(|i| keep.iter().map(move |j| a[i * N + j])).collect()
}

/// The longitudinal block: u, w, q, pitch and the engine's speed (a fixed-pitch propeller's thrust follows its
/// speed, so the engine belongs to the phugoid). The lateral block: v, p, r, roll.
pub const LONGITUDINAL: [usize; 5] = [U, W, Q, PITCH, SPEED];
pub const LATERAL: [usize; 4] = [V_, P, R, ROLL];

/// The classical modes of a continuous A (from `linearize`): the eigenvalues of the longitudinal and the lateral
/// block, named the way the textbooks do (Etkin and Reid, Dynamics of Flight, 3rd ed., ch. 6). The oscillation of
/// higher frequency of the longitudinal block is the short period and the lower the phugoid; the lateral block's
/// oscillation is the Dutch roll, its fast real root the roll subsidence and its slow one the spiral.
pub fn modes(a: &[f64]) -> Option<Modes> {
    let split = |keep: &[usize]| -> Option<(Vec<Mode>, Vec<Mode>)> {
        let all = eigenvalues(&block(a, keep), keep.len())?;
        let mut pairs: Vec<Mode> = all.iter().filter(|e| e[1] > 0.0).map(|e| Mode { real: e[0], imag: e[1] }).collect();
        let mut reals: Vec<Mode> = all.iter().filter(|e| e[1] == 0.0).map(|e| Mode { real: e[0], imag: 0.0 }).collect();
        pairs.sort_by(|x, y| y.frequency().total_cmp(&x.frequency()));
        reals.sort_by(|x, y| x.real.total_cmp(&y.real));
        Some((pairs, reals))
    };
    let (lon_pairs, lon_reals) = split(&LONGITUDINAL)?;
    let (lat_pairs, lat_reals) = split(&LATERAL)?;
    let two = lon_pairs.len() == 2;
    Some(Modes {
        short_period: two.then(|| lon_pairs[0]),
        phugoid: two.then(|| lon_pairs[1]),
        engine: (two && lon_reals.len() == 1).then(|| lon_reals[0]),
        dutch_roll: (lat_pairs.len() == 1).then(|| lat_pairs[0]),
        roll: (lat_reals.len() == 2).then(|| lat_reals[0]),
        spiral: (lat_reals.len() == 2).then(|| lat_reals[1]),
    })
}
