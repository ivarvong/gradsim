//! System identification of the C172's model parameters by exact derivatives through the simulator's own force model.
//!
//! What is differentiated, and how:
//!
//! - A trimmed straight flight (`Trim`): the ten equations of `trim` (the six accelerations, the three attitude rates,
//!   the crankshaft's) in its ten unknowns (angle of attack, bank, elevator trim, aileron, rudder, throttle or
//!   flight-path angle, crankshaft speed, the three body rates), with the model parameters (`Params`) free. Solved by
//!   Newton's method with the exact Jacobian (dual numbers over the unknowns); its derivative with respect to the
//!   parameters by the implicit-function theorem at the solution, dx/dp = -F_x^-1 F_p, both factors exact.
//! - The state matrix A of that flight over the flight coordinates (`linear::NAMES`) and its total derivative with
//!   respect to each parameter, the trim moving with the parameter (`Hyper`: second-order numbers, the gradient over
//!   the 13 coordinates carried along the direction (dx/dp_k, e_k)). An eigenvalue's derivative is then
//!   w^T (dA/dp) v / w^T v with its right and left eigenvectors, on the longitudinal and lateral blocks that
//!   `linear::modes` names the modes on.
//! - The fit (`fit`): Levenberg-Marquardt on residuals (modelled - reference) / sigma, with each free parameter's prior
//!   (its sourced or as-built value and an uncertainty) as further residuals. The posterior covariance, the
//!   correlations and the singular values of the whitened Jacobian say which data constrain which parameter and
//!   what is not identifiable; a parameter that moves more than two prior sigmas is flagged, not accepted silently.
//!
//! The flight coordinates are mapped to a motion here in the scalar being differentiated, to first order in position
//! (north, east and altitude move the point along the local level frame, which is not rotated with them: a term of
//! order the displacement over the Earth's radius). The mode blocks do not contain position, so A's blocks are exact.
// Matrices are indexed by row and column as the cited routines write them.
#![allow(clippy::needless_range_loop)]
use super::linear::{self, Origin, ALTITUDE, EAST, HEADING, NORTH, P, PITCH, Q, R, ROLL, SPEED, U, V_, W};
use super::trim::{self, Condition, Path};
use super::{grad, Command, Params, State, C172, ENGINE};
use crate::controls::{Controls, Inputs};
use crate::env::Env;
use crate::frames::{v, Body, Inertial, Ned, Rot, V};
use crate::hyper::Hyper;
use crate::num::{self, Scalar};
use crate::time::{Dt, Time};
use simkernel::body::Motion;
use simkernel::dual::Dual;

/// Unknowns of a straight trim: alpha, bank, elevator trim, aileron, rudder, throttle or path, crankshaft speed, p, q, r.
pub const K: usize = 10;
pub const NP: usize = Params::COUNT;
const NZ: usize = linear::N;

/// The point the flight coordinates are measured about, and what is held there.
#[derive(Clone, Copy, Debug)]
pub struct Frame {
    pub start: State,
    pub base: Inputs,
    pub cond: Condition,
    pub dt: Dt,
    pos: V<Inertial>,
    ned: Rot<Ned, Inertial>,
    air: V<Inertial>,
    heading: f64,
    altitude: f64,
}

impl Frame {
    /// The frame at `start` (its place, heading, fuel, loading and flaps), straight flight only.
    pub fn new<E: Env>(env: &E, start: &State, base: &Controls, cond: Condition, dt: Dt) -> Frame {
        let t = Time::at(start.body.tick, dt, 0.0);
        let origin = Origin::here(env, t, start.body.motion.pos);
        let z = linear::to_flight(env, t, &origin, &start.body.motion, &start.body.stores);
        let (m, _) = linear::from_flight(env, t, &origin, &z);
        let local = env.locate(t, m.pos);
        Frame {
            start: *start,
            base: base.into(),
            cond,
            dt,
            pos: m.pos,
            ned: local.ned,
            air: linear::air_velocity(env, t, m.pos),
            heading: z[HEADING],
            altitude: z[ALTITUDE],
        }
    }

    /// The motion and crankshaft speed at flight coordinates `z` (see the module's note on position).
    pub fn motion<T: Scalar>(&self, z: &[T; NZ]) -> (Motion<T>, T) {
        let off: V<Ned, T> = v(z[NORTH], z[EAST], -(z[ALTITUDE] - self.altitude));
        let ned = self.ned.lift::<T>();
        let pos = self.pos.lift::<T>() + ned.apply(off);
        let att = attitude(z[ROLL], z[PITCH], z[HEADING]).then(ned);
        let vel = self.air.lift::<T>() + att.apply(v(z[U], z[V_], z[W]));
        (Motion { pos, vel, att, omega: v(z[P], z[Q], z[R]) }, z[SPEED])
    }

    /// Flight coordinates and controls for the unknowns `x` (`trim`'s point, straight flight).
    pub fn point<T: Scalar>(&self, x: &[T; K]) -> ([T; NZ], Inputs<T>) {
        let alpha = x[0];
        let roll = x[1];
        let c = T::from_f64;
        let (throttle, path) = match self.cond.path {
            Path::Angle(g) => (x[5], c(g)),
            Path::Throttle(t) => (c(t), x[5]),
        };
        let (sa, ca) = (num::sin(alpha), num::cos(alpha));
        let (a, b) = (ca, num::cos(roll) * sa);
        let sg = num::sin(path);
        let root = num::sqrt((a * a - sg * sg + b * b).max(0.0));
        let pitch = num::atan2(a * b + sg * root, a * a - sg * sg);
        let speed = self.cond.speed;
        let mut z = [T::ZERO; NZ];
        z[U] = ca * speed;
        z[W] = sa * speed;
        z[P] = x[7];
        z[Q] = x[8];
        z[R] = x[9];
        z[ROLL] = roll;
        z[PITCH] = pitch;
        z[HEADING] = c(self.heading);
        z[ALTITUDE] = c(self.altitude);
        z[SPEED] = x[6];
        let mut u = Inputs::from_array(self.base.to_array().map(T::from_f64), self.base.magnetos, self.base.fuel_selector);
        u.pitch = T::ZERO;
        u.trim = x[2];
        u.roll = x[3];
        u.yaw = x[4];
        u.throttle = throttle;
        (z, u)
    }

    /// The rates of the flight coordinates at `z` with controls `u` and parameters `p`.
    pub fn rates<T: Scalar, E: Env<T>>(&self, veh: &C172, env: &E, z: &[T; NZ], u: &Inputs<T>, p: &Params<T>) -> [T; NZ] {
        let (m, speed) = self.motion(z);
        let mut stores = self.start.body.stores.map(T::from_f64);
        stores[ENGINE] = speed;
        grad::rates(veh, env, self.start.body.tick, self.dt, &m, &stores, &Command { inputs: *u, discrete: self.start.discrete }, Some(p))
    }

    /// The trim equations.
    pub fn equations<T: Scalar, E: Env<T>>(&self, veh: &C172, env: &E, x: &[T; K], p: &Params<T>) -> [T; K] {
        let (z, u) = self.point(x);
        let r = self.rates(veh, env, &z, &u, p);
        [r[U], r[V_], r[W], r[P], r[Q], r[R], r[ROLL], r[PITCH], r[HEADING], r[SPEED]]
    }
}

/// The body's attitude from the level frame for roll, pitch and heading (`linear::attitude` in any scalar).
fn attitude<T: Scalar>(roll: T, pitch: T, heading: T) -> Rot<Body, Ned, T> {
    let (sr, cr) = (num::sin(roll), num::cos(roll));
    let (sp, cp) = (num::sin(pitch), num::cos(pitch));
    let (sy, cy) = (num::sin(heading), num::cos(heading));
    Rot::from_axes(
        v(cp * cy, cp * sy, -sp),
        v(sr * sp * cy - cr * sy, sr * sp * sy + cr * cy, sr * cp),
        v(cr * sp * cy + sr * sy, cr * sp * sy - sr * cy, cr * cp),
    )
}

/// Solve `a x = b` (n by n, row-major vectors) by Gaussian elimination with partial pivoting; `None` if singular.
pub fn solve(mut a: Vec<Vec<f64>>, mut b: Vec<Vec<f64>>) -> Option<Vec<Vec<f64>>> {
    let n = a.len();
    for k in 0..n {
        let piv = (k..n).fold(k, |best, i| if a[i][k].abs() > a[best][k].abs() { i } else { best });
        if a[piv][k] == 0.0 || !a[piv][k].is_finite() {
            return None;
        }
        a.swap(piv, k);
        b.swap(piv, k);
        for i in k + 1..n {
            let m = a[i][k] / a[k][k];
            if m != 0.0 {
                for j in k..n {
                    a[i][j] -= m * a[k][j];
                }
                for j in 0..b[i].len() {
                    b[i][j] -= m * b[k][j];
                }
            }
        }
    }
    let cols = b[0].len();
    let mut x = vec![vec![0.0; cols]; n];
    for k in (0..n).rev() {
        for c in 0..cols {
            let s: f64 = (k + 1..n).map(|j| a[k][j] * x[j][c]).sum();
            x[k][c] = (b[k][c] - s) / a[k][k];
        }
    }
    Some(x)
}

/// A trim with its derivatives with respect to the parameters.
#[derive(Clone, Debug)]
pub struct Trim {
    pub x: [f64; K],
    /// dx/dp, K by NP.
    pub dxdp: Vec<[f64; NP]>,
    pub residual: f64,
    pub iterations: usize,
}

/// The straight trim at `frame` with parameters `p`, from `guess` (the unknowns), by Newton's method with the exact
/// Jacobian; then dx/dp by the implicit-function theorem.
pub fn trim_with<E: Env + Env<Dual<K>> + Env<Dual<{ K + NP }>>>(
    veh: &C172,
    env: &E,
    frame: &Frame,
    p: &Params,
    guess: [f64; K],
) -> Option<Trim> {
    let pd: Params<Dual<K>> = Params::from_array(p.to_array().map(Dual::constant));
    let mut x = guess;
    let mut iterations = 0;
    let mut residual = f64::INFINITY;
    for _ in 0..30 {
        let xd: [Dual<K>; K] = core::array::from_fn(|i| Dual::variable(x[i], i));
        let f = frame.equations(veh, env, &xd, &pd);
        residual = f.iter().fold(0.0_f64, |m, e| m.max(e.v.abs()));
        if residual < 1e-10 {
            break;
        }
        iterations += 1;
        let a: Vec<Vec<f64>> = f.iter().map(|e| e.d.to_vec()).collect();
        let b: Vec<Vec<f64>> = f.iter().map(|e| vec![-e.v]).collect();
        let dx = solve(a, b)?;
        // A damped step: no unknown moves more than its share of a radian or 40 rad/s of engine speed at once.
        let limit = [0.05, 0.1, 0.3, 0.3, 0.3, 0.2, 40.0, 0.2, 0.2, 0.2];
        let scale = (0..K).fold(1.0_f64, |s, j| if dx[j][0].abs() > limit[j] { s.min(limit[j] / dx[j][0].abs()) } else { s });
        for j in 0..K {
            x[j] += scale * dx[j][0];
        }
    }
    if residual.is_nan() || residual >= 1e-8 {
        return None;
    }
    let xd: [Dual<{ K + NP }>; K] = core::array::from_fn(|i| Dual::variable(x[i], i));
    let p0 = p.to_array();
    let pd: Params<Dual<{ K + NP }>> = Params::from_array(core::array::from_fn(|j| Dual::variable(p0[j], K + j)));
    let f = frame.equations(veh, env, &xd, &pd);
    let a: Vec<Vec<f64>> = f.iter().map(|e| e.d[..K].to_vec()).collect();
    let b: Vec<Vec<f64>> = f.iter().map(|e| e.d[K..].iter().map(|d| -d).collect()).collect();
    let s = solve(a, b)?;
    let dxdp = s.iter().map(|row| core::array::from_fn(|j| row[j])).collect();
    Some(Trim { x, dxdp, residual, iterations })
}

/// The unknowns of a `trim::Trimmed` (straight flight).
pub fn unknowns(t: &trim::Trimmed) -> [f64; K] {
    let free = match t.condition.path {
        Path::Angle(_) => t.inputs.throttle,
        Path::Throttle(_) => t.path,
    };
    let o = t.state.body.motion.omega;
    [t.alpha, t.roll, t.inputs.trim, t.inputs.roll, t.inputs.yaw, free, t.engine_speed, o.x, o.y, o.z]
}

/// The state matrix A (NZ by NZ, row-major) at a trim, and its total derivative with respect to parameter `k` (the
/// trim moving with it), from one run of the rates on second-order numbers. `k = None`: A alone.
pub fn state_matrix<E: Env + Env<Hyper<NZ>>>(
    veh: &C172,
    env: &E,
    frame: &Frame,
    p: &Params,
    t: &Trim,
    k: Option<usize>,
) -> (Vec<f64>, Vec<f64>) {
    let along = |i: usize| k.map_or(0.0, |k| t.dxdp[i][k]);
    let x: [Hyper<NZ>; K] = core::array::from_fn(|i| Hyper { e: along(i), ..Hyper::constant(t.x[i]) });
    let p0 = p.to_array();
    let ph: Params<Hyper<NZ>> =
        Params::from_array(core::array::from_fn(|j| Hyper { e: if Some(j) == k { 1.0 } else { 0.0 }, ..Hyper::constant(p0[j]) }));
    let (mut z, u) = frame.point(&x);
    for (i, zi) in z.iter_mut().enumerate() {
        let mut seed = Hyper::constant(0.0);
        seed.d[i] = 1.0;
        *zi += seed;
    }
    let r = frame.rates(veh, env, &z, &u, &ph);
    let a = (0..NZ * NZ).map(|q| r[q / NZ].d[q % NZ]).collect();
    let da = (0..NZ * NZ).map(|q| r[q / NZ].de[q % NZ]).collect();
    (a, da)
}

// ---- complex arithmetic for the eigenvectors ----------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct C(pub f64, pub f64);
impl C {
    fn add(self, o: C) -> C {
        C(self.0 + o.0, self.1 + o.1)
    }
    fn sub(self, o: C) -> C {
        C(self.0 - o.0, self.1 - o.1)
    }
    fn mul(self, o: C) -> C {
        C(self.0 * o.0 - self.1 * o.1, self.0 * o.1 + self.1 * o.0)
    }
    fn div(self, o: C) -> C {
        let d = o.0 * o.0 + o.1 * o.1;
        C((self.0 * o.0 + self.1 * o.1) / d, (self.1 * o.0 - self.0 * o.1) / d)
    }
    fn abs(self) -> f64 {
        num::sqrt(self.0 * self.0 + self.1 * self.1)
    }
}

/// A null vector of (M - lambda I) for an eigenvalue `lambda` of the n by n real matrix `m`: inverse iteration with a
/// slightly shifted lambda (three solves of the shifted system by complex Gaussian elimination).
fn null_vector(m: &[f64], n: usize, lambda: C) -> Option<Vec<C>> {
    let shift = C(lambda.0 + 1e-9 * (1.0 + lambda.abs()), lambda.1 + 1e-9 * (1.0 + lambda.abs()));
    let mut x: Vec<C> = (0..n).map(|i| C(1.0 + 0.1 * i as f64, 0.0)).collect();
    for _ in 0..3 {
        let mut a: Vec<Vec<C>> =
            (0..n).map(|i| (0..n).map(|j| C(m[i * n + j], 0.0).sub(if i == j { shift } else { C(0.0, 0.0) })).collect()).collect();
        let mut b = x.clone();
        for k in 0..n {
            let piv = (k..n).fold(k, |best, i| if a[i][k].abs() > a[best][k].abs() { i } else { best });
            if a[piv][k].abs() == 0.0 {
                return None;
            }
            a.swap(piv, k);
            b.swap(piv, k);
            for i in k + 1..n {
                let f = a[i][k].div(a[k][k]);
                for j in k..n {
                    a[i][j] = a[i][j].sub(f.mul(a[k][j]));
                }
                b[i] = b[i].sub(f.mul(b[k]));
            }
        }
        let mut y = vec![C(0.0, 0.0); n];
        for k in (0..n).rev() {
            let mut s = b[k];
            for j in k + 1..n {
                s = s.sub(a[k][j].mul(y[j]));
            }
            y[k] = s.div(a[k][k]);
        }
        let norm = y.iter().fold(0.0_f64, |acc, c| acc.max(c.abs()));
        if !(norm > 0.0 && norm.is_finite()) {
            return None;
        }
        x = y.iter().map(|c| C(c.0 / norm, c.1 / norm)).collect();
    }
    Some(x)
}

/// d lambda for the eigenvalue `lambda` of `m` (n by n) when `m` changes by `dm`: w^T dm v / w^T v.
pub fn eigen_derivative(m: &[f64], dm: &[f64], n: usize, lambda: C) -> Option<C> {
    let v = null_vector(m, n, lambda)?;
    let mt: Vec<f64> = (0..n * n).map(|q| m[(q % n) * n + q / n]).collect();
    let w = null_vector(&mt, n, lambda)?;
    let mut num_ = C(0.0, 0.0);
    let mut den = C(0.0, 0.0);
    for i in 0..n {
        den = den.add(w[i].mul(v[i]));
        for j in 0..n {
            num_ = num_.add(w[i].mul(C(dm[i * n + j], 0.0)).mul(v[j]));
        }
    }
    Some(num_.div(den))
}

/// Which mode a quantity is of.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum ModeName {
    ShortPeriod,
    Phugoid,
    DutchRoll,
    Roll,
    Spiral,
}

/// The eigenvalue of a named mode (`linear::modes`' naming) on its block, and the block's indices.
pub fn mode_eigenvalue(a: &[f64], name: ModeName) -> Option<(C, &'static [usize])> {
    let m = linear::modes(a)?;
    let (mode, keep): (Option<linear::Mode>, &'static [usize]) = match name {
        ModeName::ShortPeriod => (m.short_period, &linear::LONGITUDINAL),
        ModeName::Phugoid => (m.phugoid, &linear::LONGITUDINAL),
        ModeName::DutchRoll => (m.dutch_roll, &linear::LATERAL),
        ModeName::Roll => (m.roll, &linear::LATERAL),
        ModeName::Spiral => (m.spiral, &linear::LATERAL),
    };
    mode.map(|e| (C(e.real, e.imag), keep))
}

/// What a residual measures.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Quantity {
    /// Period of the mode's oscillation, s.
    Period(ModeName),
    /// Time to half amplitude, s (from the real part).
    ToHalf(ModeName),
    /// The real part of the eigenvalue, 1/s.
    Root(ModeName),
    /// A trim unknown (index into the unknowns).
    Unknown(usize),
    /// An entry of the state matrix A (row, column in `linear::NAMES`) times `scale`, divided by the cosine of the
    /// trimmed angle of attack if `per_alpha` (a derivative with respect to w turned into one with respect to alpha:
    /// dw/dalpha = V / cos alpha at constant speed; `scale` carries the V). A dimensional derivative made
    /// non-dimensional with a reference's own mass and inertia, as an estimate from flight records it.
    Entry { row: usize, col: usize, scale: f64, per_alpha: bool },
}

impl Quantity {
    /// The value and its derivative from an eigenvalue (or the trim).
    fn of(self, lambda: C, d: C) -> (f64, f64) {
        match self {
            Quantity::Period(_) => (2.0 * core::f64::consts::PI / lambda.1, -2.0 * core::f64::consts::PI / (lambda.1 * lambda.1) * d.1),
            Quantity::ToHalf(_) => (core::f64::consts::LN_2 / -lambda.0, core::f64::consts::LN_2 / (lambda.0 * lambda.0) * d.0),
            Quantity::Root(_) => (lambda.0, d.0),
            Quantity::Unknown(_) | Quantity::Entry { .. } => (0.0, 0.0),
        }
    }
    fn mode(self) -> Option<ModeName> {
        match self {
            Quantity::Period(m) | Quantity::ToHalf(m) | Quantity::Root(m) => Some(m),
            Quantity::Unknown(_) | Quantity::Entry { .. } => None,
        }
    }
}

/// One reference figure at one condition.
#[derive(Clone, Debug)]
pub struct Target {
    pub label: String,
    pub condition: usize,
    pub quantity: Quantity,
    pub reference: f64,
    /// The figure's uncertainty (one sigma), in its unit.
    pub sigma: f64,
    /// Held out of the fit: reported, not fitted.
    pub held_out: bool,
    pub source: String,
}

/// A free parameter: its index in `Params`, its prior (sourced or as-built value) and uncertainty, physical bounds,
/// and the cases it applies to (`cases.0 <= case < cases.1`; elsewhere that slot keeps the start's value). Two frees
/// may share an index over disjoint cases: one data set's own centre of mass or inertia, a nuisance parameter.
#[derive(Clone, Copy, Debug)]
pub struct Free {
    pub index: usize,
    pub prior: f64,
    pub sigma: f64,
    pub bounds: (f64, f64),
    pub cases: (usize, usize),
}

impl Free {
    /// Every case.
    pub const ALL: (usize, usize) = (0, usize::MAX);
    fn covers(&self, case: usize) -> bool {
        self.cases.0 <= case && case < self.cases.1
    }
}

/// The parameters each case is evaluated with: `start`, with each free's value where it applies.
fn per_case(start: &Params, free: &[Free], x: &[f64], n: usize) -> Vec<Params> {
    (0..n)
        .map(|c| {
            let mut a = start.to_array();
            for (k, f) in free.iter().enumerate() {
                if f.covers(c) {
                    a[f.index] = x[k];
                }
            }
            Params::from_array(a)
        })
        .collect()
}

/// A condition to trim at: the frame and a first guess.
#[derive(Clone, Debug)]
pub struct Case {
    pub frame: Frame,
    pub guess: [f64; K],
}

/// The model's values of the targets and their derivatives with respect to every parameter.
pub fn evaluate<E: Env + Env<Dual<K>> + Env<Dual<{ K + NP }>> + Env<Hyper<NZ>>>(
    veh: &C172,
    env: &E,
    cases: &mut [Case],
    targets: &[Target],
    p: &Params,
    derivatives: bool,
) -> Option<(Vec<f64>, Vec<[f64; NP]>)> {
    let each = vec![*p; cases.len()];
    evaluate_each(veh, env, cases, targets, &each, derivatives)
}

/// `evaluate` with each case's own parameters.
pub fn evaluate_each<E: Env + Env<Dual<K>> + Env<Dual<{ K + NP }>> + Env<Hyper<NZ>>>(
    veh: &C172,
    env: &E,
    cases: &mut [Case],
    targets: &[Target],
    each: &[Params],
    derivatives: bool,
) -> Option<(Vec<f64>, Vec<[f64; NP]>)> {
    let mut values = vec![f64::NAN; targets.len()];
    let mut grads = vec![[0.0; NP]; targets.len()];
    for (c, case) in cases.iter_mut().enumerate() {
        let p = &each[c];
        let t = trim_with(veh, env, &case.frame, p, case.guess)?;
        case.guess = t.x;
        let mine: Vec<usize> = (0..targets.len()).filter(|&i| targets[i].condition == c).collect();
        let (a, _) = state_matrix(veh, env, &case.frame, p, &t, None);
        let mut eig: Vec<(usize, C, &'static [usize])> = Vec::new();
        let mut entries: Vec<usize> = Vec::new();
        let secant = 1.0 / num::cos(t.x[0]);
        for &i in &mine {
            match targets[i].quantity {
                Quantity::Unknown(j) => {
                    values[i] = t.x[j];
                    grads[i] = t.dxdp[j];
                }
                Quantity::Entry { row, col, scale, per_alpha } => {
                    values[i] = a[row * NZ + col] * scale * if per_alpha { secant } else { 1.0 };
                    entries.push(i);
                }
                q => {
                    let (lambda, keep) = mode_eigenvalue(&a, q.mode()?)?;
                    values[i] = q.of(lambda, C(0.0, 0.0)).0;
                    eig.push((i, lambda, keep));
                }
            }
        }
        if derivatives && !(eig.is_empty() && entries.is_empty()) {
            for k in 0..NP {
                let (_, da) = state_matrix(veh, env, &case.frame, p, &t, Some(k));
                for &i in &entries {
                    if let Quantity::Entry { row, col, scale, per_alpha } = targets[i].quantity {
                        let (e, de) = (a[row * NZ + col], da[row * NZ + col]);
                        grads[i][k] = if per_alpha {
                            // d(e sec alpha) = de sec alpha + e sec alpha tan alpha dalpha.
                            scale * secant * (de + e * (num::sin(t.x[0]) * secant) * t.dxdp[0][k])
                        } else {
                            scale * de
                        };
                    }
                }
                for &(i, lambda, keep) in &eig {
                    let (b, db) = (linear::block(&a, keep), linear::block(&da, keep));
                    let d = eigen_derivative(&b, &db, keep.len(), lambda)?;
                    grads[i][k] = targets[i].quantity.of(lambda, d).1;
                }
            }
        }
    }
    Some((values, grads))
}

/// The outcome of a fit.
#[derive(Clone, Debug)]
pub struct Fit {
    /// The start with every all-case free at its fitted value.
    pub params: Params,
    /// Each free's fitted value, in the order given.
    pub values: Vec<f64>,
    pub before: Vec<f64>,
    pub after: Vec<f64>,
    /// Posterior standard deviation of each free parameter, and their correlation matrix.
    pub sigma: Vec<f64>,
    pub correlation: Vec<Vec<f64>>,
    /// Singular values of the whitened data Jacobian (data rows only, parameters scaled by their prior sigma), largest
    /// first, with each one's direction over the free parameters.
    pub singular: Vec<(f64, Vec<f64>)>,
    pub cost: (f64, f64),
    pub iterations: usize,
}

/// Eigen-decomposition of a symmetric matrix by Jacobi rotations: (values, vectors as columns).
fn symmetric_eigen(mut a: Vec<Vec<f64>>) -> (Vec<f64>, Vec<Vec<f64>>) {
    let n = a.len();
    let mut v: Vec<Vec<f64>> = (0..n).map(|i| (0..n).map(|j| if i == j { 1.0 } else { 0.0 }).collect()).collect();
    for _ in 0..100 {
        let off: f64 = (0..n).flat_map(|i| (0..n).filter(move |&j| j != i).map(move |j| (i, j))).map(|(i, j)| a[i][j] * a[i][j]).sum();
        if off < 1e-24 {
            break;
        }
        for p in 0..n {
            for q in p + 1..n {
                if a[p][q].abs() < 1e-300 {
                    continue;
                }
                let theta = (a[q][q] - a[p][p]) / (2.0 * a[p][q]);
                let t = theta.signum() / (theta.abs() + num::sqrt(theta * theta + 1.0));
                let t = if theta == 0.0 { 1.0 } else { t };
                let c = 1.0 / num::sqrt(t * t + 1.0);
                let s = t * c;
                for k in 0..n {
                    let (akp, akq) = (a[k][p], a[k][q]);
                    a[k][p] = c * akp - s * akq;
                    a[k][q] = s * akp + c * akq;
                }
                for k in 0..n {
                    let (apk, aqk) = (a[p][k], a[q][k]);
                    a[p][k] = c * apk - s * aqk;
                    a[q][k] = s * apk + c * aqk;
                }
                for k in 0..n {
                    let (vkp, vkq) = (v[k][p], v[k][q]);
                    v[k][p] = c * vkp - s * vkq;
                    v[k][q] = s * vkp + c * vkq;
                }
            }
        }
    }
    ((0..n).map(|i| a[i][i]).collect(), v)
}

/// Levenberg-Marquardt over the free parameters, the targets not held out fitted, with the priors as residuals.
pub fn fit<E: Env + Env<Dual<K>> + Env<Dual<{ K + NP }>> + Env<Hyper<NZ>>>(
    veh: &C172,
    env: &E,
    cases: &mut [Case],
    targets: &[Target],
    start: &Params,
    free: &[Free],
    iterations: usize,
) -> Option<Fit> {
    let nf = free.len();
    let fitted: Vec<usize> = (0..targets.len()).filter(|&i| !targets[i].held_out).collect();
    let n = cases.len();
    let cost_of = |values: &[f64], x: &[f64]| -> f64 {
        let square = |v: f64| v * v;
        let data: f64 = fitted.iter().map(|&i| square((values[i] - targets[i].reference) / targets[i].sigma)).sum();
        let prior: f64 = free.iter().zip(x).map(|(f, v)| square((v - f.prior) / f.sigma)).sum();
        data + prior
    };
    let a0 = start.to_array();
    let mut x: Vec<f64> = free.iter().map(|f| a0[f.index]).collect();
    // The derivative of target i along free k: its case's derivative along k's slot, where k applies.
    let column = |grads: &[[f64; NP]], i: usize, k: usize| if free[k].covers(targets[i].condition) { grads[i][free[k].index] } else { 0.0 };
    let (before, mut grads) = evaluate_each(veh, env, cases, targets, &per_case(start, free, &x, n), true)?;
    let mut values = before.clone();
    let mut cost = cost_of(&values, &x);
    let first = cost;
    let mut mu = 1e-2;
    let mut done = 0;
    for _ in 0..iterations {
        done += 1;
        // Rows: fitted data, then priors; columns: free parameters in units of their prior sigma.
        let mut jt_j = vec![vec![0.0; nf]; nf];
        let mut jt_r = vec![0.0; nf];
        let mut add = |row: Vec<f64>, r: f64| {
            for i in 0..nf {
                jt_r[i] += row[i] * r;
                for j in 0..nf {
                    jt_j[i][j] += row[i] * row[j];
                }
            }
        };
        for &i in &fitted {
            let t = &targets[i];
            add((0..nf).map(|k| column(&grads, i, k) * free[k].sigma / t.sigma).collect(), (values[i] - t.reference) / t.sigma);
        }
        for (k, f) in free.iter().enumerate() {
            let mut row = vec![0.0; nf];
            row[k] = 1.0;
            add(row, (x[k] - f.prior) / f.sigma);
        }
        let mut improved = false;
        for _ in 0..8 {
            let m: Vec<Vec<f64>> =
                (0..nf).map(|i| (0..nf).map(|j| jt_j[i][j] + if i == j { mu * (1.0 + jt_j[i][i]) } else { 0.0 }).collect()).collect();
            let step = solve(m, jt_r.iter().map(|r| vec![-r]).collect())?;
            let trial: Vec<f64> =
                free.iter().enumerate().map(|(k, f)| (x[k] + step[k][0] * f.sigma).clamp(f.bounds.0, f.bounds.1)).collect();
            let each = per_case(start, free, &trial, n);
            let mut trial_cases = cases.to_vec();
            if let Some((tv, _)) = evaluate_each(veh, env, &mut trial_cases, targets, &each, false) {
                let tc = cost_of(&tv, &trial);
                if tc.is_finite() && tc < cost {
                    let (v2, g2) = evaluate_each(veh, env, cases, targets, &each, true)?;
                    x = trial;
                    values = v2;
                    grads = g2;
                    cost = tc;
                    mu = (mu * 0.3).max(1e-6);
                    improved = true;
                    break;
                }
            }
            mu *= 10.0;
        }
        if !improved {
            break;
        }
    }
    // Posterior: the inverse of J^T J (whitened, with priors) at the solution, back in the parameters' units.
    let mut info = vec![vec![0.0; nf]; nf];
    let mut data_only = vec![vec![0.0; nf]; nf];
    for &i in &fitted {
        let t = &targets[i];
        let row: Vec<f64> = (0..nf).map(|k| column(&grads, i, k) * free[k].sigma / t.sigma).collect();
        for x in 0..nf {
            for y in 0..nf {
                info[x][y] += row[x] * row[y];
                data_only[x][y] += row[x] * row[y];
            }
        }
    }
    for (k, row) in info.iter_mut().enumerate() {
        row[k] += 1.0;
    }
    let identity: Vec<Vec<f64>> = (0..nf).map(|i| (0..nf).map(|j| if i == j { 1.0 } else { 0.0 }).collect()).collect();
    let cov = solve(info, identity)?;
    let sigma: Vec<f64> = (0..nf).map(|k| num::sqrt(cov[k][k]) * free[k].sigma).collect();
    let correlation = (0..nf).map(|i| (0..nf).map(|j| cov[i][j] / num::sqrt(cov[i][i] * cov[j][j])).collect()).collect();
    let (vals, vecs) = symmetric_eigen(data_only);
    let mut singular: Vec<(f64, Vec<f64>)> =
        (0..nf).map(|k| (num::sqrt(vals[k].max(0.0)), (0..nf).map(|i| vecs[i][k]).collect())).collect();
    singular.sort_by(|x, y| y.0.total_cmp(&x.0));
    let mut a = start.to_array();
    for (k, f) in free.iter().enumerate() {
        if f.cases == Free::ALL {
            a[f.index] = x[k];
        }
    }
    Some(Fit {
        params: Params::from_array(a),
        values: x,
        before,
        after: values,
        sigma,
        correlation,
        singular,
        cost: (first, cost),
        iterations: done,
    })
}
