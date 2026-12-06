//! Exact derivatives of the C172's step (`c172::grad`) against central differences of the same step, the
//! implicit-function derivatives of the two solves against differences of the converged solvers, the exact A and B
//! of the flight-coordinate rates against `linear::linearize`, and the f64 path against the recorded fingerprints.
//! Run with `--nocapture` for the tables.
//!
//! How a difference is judged. A central difference at half step h has a truncation error that goes as h^2 and a
//! rounding error that goes as 1/h. Each column is differenced at h/2, h and 2h; the dual-number derivative must
//! agree with the difference at h within four times the larger change between those three (if truncation
//! dominates, the error at h is a third of the change from 2h; if rounding does, the change is the noise) plus a
//! floor of 16 units of rounding of the output over h, plus `SOLVER` of the entry: the difference differentiates
//! the last iterate of the two solvers (manifold pressure, propeller induction) where the dual number
//! differentiates their root, and a derivative of an iterate is off by about the last step's contraction (the
//! largest seen is 4e-7 of an entry). On the ground there is one more term. The step holds its position in metres
//! from the Earth's centre, where one unit of rounding is 0.9 nm; a perturbation that moves the position inside a
//! tick by less than that (every control and parameter does: a thousandth of a nanometre) is rounded away in the
//! f64 step, so a difference cannot see the part of the response that goes through the position, while the dual
//! number carries it. That part is nothing in the air and about a thousandth of an entry on stiff tyres. So the
//! floor also has four times (the stages) the output's sensitivity to position times the position's rounding, over
//! h; entries it swamps are not counted as resolved, and the tyres' derivative is checked on the force model
//! directly instead (`on_the_ground_the_force_model_matches_differences`). Nothing else is allowed. An entry
//! outside that is a failure unless the two one-sided differences there disagree with each other and the dual number matches one of them:
//! the point sits on a corner of the model (`c172::grad`'s table), and the entry is printed as a KINK line.
#![allow(clippy::disallowed_methods)] // tests compare, they do not need bit-portability
#![allow(clippy::needless_range_loop, clippy::too_many_arguments, clippy::type_complexity)]
use simcore::c172::grad::{self, Jacobian, Schedule, NP, NU, NX};
use simcore::c172::linear::{self, linearize};
use simcore::c172::trim::{trim, Condition};
use simcore::c172::{self, Command, Params, State, C172};
use simcore::controls::{Controls, FlapLever, Inputs};
use simcore::earth::Earth;
use simcore::session::{Kind, Session};
use simcore::snapshot::Provenance;
use simcore::time::Dt;
use simcore::trajectory::{Pilot, Policy, Setup};
use simcore::world::Spawn;
use simkernel::body::Motion;
use simkernel::dual::Dual;
use simkernel::num::{self, Scalar};
use std::time::Instant;

const N: usize = grad::N;
/// The share of an entry by which a difference of the converged solvers may differ from the root's derivative.
const SOLVER: f64 = 2e-6;
/// The half step of a tyre's deflection, m: a hundredth of the smallest limit a deflection has on the ground (the
/// rolling resistance's, about 0.6 mm on a main wheel), so a difference stays on one side of stick and slide.
const TYRE_STEP: f64 = 1e-6;
/// Central-difference half steps: position m, velocity m/s, quaternion components, body rate rad/s, crankshaft
/// rad/s, fuel kg, then the controls (fraction of travel) and the parameters.
fn steps() -> [f64; N] {
    let mut h = [1e-5; N];
    h[0..3].fill(1e-2);
    h[3..6].fill(1e-4);
    h[6..10].fill(1e-6);
    h[10..13].fill(1e-5);
    h[13] = 1e-3;
    h[14..16].fill(1e-3);
    h[16..NX].fill(TYRE_STEP);
    h
}

fn name(j: usize) -> &'static str {
    let (x, u, p) = grad::names();
    if j < NX {
        x[j]
    } else if j < NX + NU {
        u[j - NX]
    } else {
        p[j - NX - NU]
    }
}

fn open(spawn: Spawn, scenario: &[&str]) -> Session {
    let mut setup = Setup::default_for(Kind::C172);
    setup.spawn = spawn;
    setup.scenario = scenario.iter().map(|s| s.to_string()).collect();
    setup.open(Provenance::Integrated).unwrap()
}

fn airborne(height: f64, speed: f64, scenario: &[&str]) -> Session {
    open(Spawn::Airborne { height, speed }, scenario)
}

fn parts(s: &Session) -> (&C172, &Earth, State, Inputs, FlapLever) {
    let (veh, env, state, controls): (&C172, &Earth, &State, &Controls) = s.c172_parts().unwrap();
    (veh, env, *state, controls.into(), controls.flaps)
}

const WIND: [&str; 4] = ["wind surface 250 10", "wind 3000 270 18", "gusts 18 11", "turbulence 5 moderate"];

/// The points the step is differentiated at.
fn cases() -> Vec<(&'static str, Session)> {
    let mut out = vec![
        ("cruise, 100 kt, 3,000 ft, trimmed", airborne(914.4, 51.44, &["trim level"])),
        ("slow flight, 54 kt, trimmed", airborne(600.0, 28.0, &["trim level"])),
        ("climb, full throttle, 76 kt, trimmed", airborne(600.0, 39.0, &["trim climb"])),
        ("level turn, 30 degrees of bank, trimmed", airborne(600.0, 50.0, &["trim turn 30"])),
        ("glide, throttle closed, 64 kt, trimmed", airborne(600.0, 33.0, &["trim glide"])),
    ];
    // A take-off roll: parked, full throttle for six seconds.
    let mut roll = open(Spawn::Parked, &[]);
    let mut wire = roll.held();
    wire[4] = 1000;
    wire[5] = 0;
    wire[6] = 0;
    roll.advance_wire(&wire, 6 * 120).unwrap();
    out.push(("ground roll, full throttle, six seconds in", roll));
    // Wind, gusts and turbulence, five seconds in, untrimmed.
    let mut windy = airborne(914.4, 51.44, &WIND);
    let held = windy.held();
    windy.advance_wire(&held, 5 * 120).unwrap();
    out.push(("wind, gusts and turbulence, five seconds in", windy));
    out
}

fn split(z: &[f64; N]) -> ([f64; NX], [f64; NU], [f64; NP]) {
    (z[..NX].try_into().unwrap(), z[NX..NX + NU].try_into().unwrap(), z[NX + NU..].try_into().unwrap())
}

fn join(state: &State, u: &Inputs, p: &Params) -> [f64; N] {
    let mut z = [0.0; N];
    z[..NX].copy_from_slice(&grad::pack(&state.body));
    z[NX..NX + NU].copy_from_slice(&u.to_array());
    z[NX + NU..].copy_from_slice(&p.to_array());
    z
}

fn flat(j: &Jacobian) -> Vec<[f64; N]> {
    (0..NX)
        .map(|i| {
            let mut row = [0.0; N];
            row[..NX].copy_from_slice(&j.dx[i]);
            row[NX..NX + NU].copy_from_slice(&j.du[i]);
            row[NX + NU..].copy_from_slice(&j.dp[i]);
            row
        })
        .collect()
}

struct Report {
    /// Per block (state, controls, parameters): largest absolute error and where; then, over the entries the
    /// difference resolves (its allowed error under a thousandth of the entry), the largest error relative to the
    /// entry; and how many entries those are, of how many that are not zero.
    blocks: [(f64, f64, String); 3],
    resolved: [(usize, usize); 3],
    kinks: Vec<String>,
    failures: Vec<String>,
}

/// Compare `jac` (rows of d f_i / d z_j) with central differences of `f` about `z`.
fn compare(label: &str, jac: &[[f64; N]], z: &[f64; N], f: &dyn Fn(&[f64; N]) -> [f64; NX]) -> Report {
    let h = steps();
    let f0 = f(z);
    let at = |j: usize, by: f64| {
        let mut w = *z;
        w[j] += by;
        f(&w)
    };
    let central = |j: usize, h: f64| -> [f64; NX] {
        let (hi, lo) = (at(j, h), at(j, -h));
        core::array::from_fn(|i| (hi[i] - lo[i]) / (2.0 * h))
    };
    let mut report = Report {
        blocks: core::array::from_fn(|_| (0.0, 0.0, String::new())),
        resolved: [(0, 0); 3],
        kinks: Vec::new(),
        failures: Vec::new(),
    };
    let block = |j: usize| {
        if j < NX {
            0
        } else if j < NX + NU {
            1
        } else {
            2
        }
    };
    let quantum = quantum(jac, z);
    for j in 0..N {
        let (half, one, two) = (central(j, 0.5 * h[j]), central(j, h[j]), central(j, 2.0 * h[j]));
        let mut sides: Option<([f64; NX], [f64; NX])> = None;
        for i in 0..NX {
            let exact = jac[i][j];
            let error = (exact - one[i]).abs();
            let spread = (two[i] - one[i]).abs().max((one[i] - half[i]).abs());
            let resolution = 4.0 * spread + (16.0 * f64::EPSILON * f0[i].abs().max(1.0) + quantum[i]) / h[j];
            let tolerance = resolution + SOLVER * exact.abs();
            if error > tolerance {
                let (up, down) = *sides.get_or_insert_with(|| {
                    let (hi, lo) = (at(j, h[j]), at(j, -h[j]));
                    (core::array::from_fn(|i| (hi[i] - f0[i]) / h[j]), core::array::from_fn(|i| (f0[i] - lo[i]) / h[j]))
                });
                let jump = (up[i] - down[i]).abs();
                let line = format!(
                    "{label} | d {} / d {} | dual {exact:+.9e} | central {:+.9e} | below {:+.9e} | above {:+.9e} | allowed {tolerance:.1e}",
                    grad::STATE_NAMES[i],
                    name(j),
                    one[i],
                    down[i],
                    up[i]
                );
                let matches = |side: f64| (exact - side).abs() <= 0.05 * jump + tolerance;
                if jump > 10.0 * tolerance && (matches(up[i]) || matches(down[i])) {
                    report.kinks.push(line);
                } else {
                    report.failures.push(line);
                }
                continue;
            }
            let b = &mut report.blocks[block(j)];
            if error > b.0 {
                b.0 = error;
                b.2 = format!("d {} / d {}", grad::STATE_NAMES[i], name(j));
            }
            let size = exact.abs().max(one[i].abs());
            if size > 0.0 {
                report.resolved[block(j)].1 += 1;
                if resolution < 1e-3 * size {
                    report.resolved[block(j)].0 += 1;
                    b.1 = b.1.max(error / size);
                }
            }
        }
    }
    report
}

/// What each output can move by when the position inside a tick rounds: four stages, the output's sensitivity to
/// each position component, one unit of rounding of that component.
fn quantum(jac: &[[f64; N]], z: &[f64; N]) -> [f64; NX] {
    core::array::from_fn(|i| 4.0 * (0..3).map(|k| jac[i][k].abs() * f64::EPSILON * z[k].abs()).sum::<f64>())
}

fn print(kind: &str, label: &str, r: &Report) {
    let b = &r.blocks;
    println!(
        "{kind} | {label} | state: abs {:.1e} ({}), rel {:.1e} over {} of {} | controls: abs {:.1e} ({}), rel {:.1e} over {} of {} | parameters: abs {:.1e} ({}), rel {:.1e} over {} of {} | kinks {} | failures {}",
        b[0].0,
        b[0].2,
        b[0].1,
        r.resolved[0].0,
        r.resolved[0].1,
        b[1].0,
        b[1].2,
        b[1].1,
        r.resolved[1].0,
        r.resolved[1].1,
        b[2].0,
        b[2].2,
        b[2].1,
        r.resolved[2].0,
        r.resolved[2].1,
        r.kinks.len(),
        r.failures.len()
    );
    for k in &r.kinks {
        println!("KINK | {k}");
    }
    for k in &r.failures {
        println!("FAIL | {k}");
    }
}

fn step_values(veh: &C172, env: &Earth, state: &State, u: &Inputs, lever: FlapLever, dt: Dt, z: &[f64; N]) -> [f64; NX] {
    let (x, ua, pa) = split(z);
    let inputs = Inputs::from_array(ua, u.magnetos, u.fuel_selector);
    let next = c172::step_with(veh, env, &grad::with_state(state, &x), &inputs, lever, Some(&Params::from_array(pa)), dt).unwrap();
    grad::pack(&next.body)
}

// ---- (a) the dual numbers themselves ----------------------------------------------------------------------------

#[test]
fn dual_arithmetic_matches_the_calculus() {
    fn f<T: Scalar>(x: T, y: T) -> T {
        num::sin(x) * num::exp(y) / num::sqrt(x) + num::atan2(y, x) - num::pow(x, 1.7) * num::cos(y * x) + (x * 3.0 - y).recip()
    }
    let (x, y) = (1.3_f64, 0.4_f64);
    let out = f(Dual::<2>::variable(x, 0), Dual::<2>::variable(y, 1));
    assert_eq!(out.v.to_bits(), f(x, y).to_bits(), "the value is the f64 arithmetic's");
    let r2 = x * x + y * y;
    let dx = (x.cos() * y.exp()) / x.sqrt() - 0.5 * x.sin() * y.exp() / (x * x.sqrt()) - y / r2 - 1.7 * x.powf(0.7) * (y * x).cos()
        + x.powf(1.7) * (y * x).sin() * y
        - 3.0 / ((3.0 * x - y) * (3.0 * x - y));
    let dy = x.sin() * y.exp() / x.sqrt() + x / r2 + x.powf(1.7) * (y * x).sin() * x + 1.0 / ((3.0 * x - y) * (3.0 * x - y));
    println!("DUAL | d/dx {:+.15e} against {dx:+.15e} | d/dy {:+.15e} against {dy:+.15e}", out.d[0], out.d[1]);
    assert!((out.d[0] - dx).abs() < 1e-14 * dx.abs().max(1.0) * 8.0 && (out.d[1] - dy).abs() < 1e-14 * dy.abs().max(1.0) * 8.0);
    // Corners follow the branch the value took.
    let v = Dual::<1>::variable(2.0, 0);
    assert_eq!(v.max(3.0).d, [0.0]);
    assert_eq!(v.max(1.0).d, [1.0]);
    assert_eq!(v.clamp(0.0, 1.0).d, [0.0]);
    assert_eq!((v * -1.0).abs().d, [1.0]);
}

// ---- (b) one step ------------------------------------------------------------------------------------------------

#[test]
fn the_step_jacobian_matches_central_differences() {
    let mut bad = 0;
    for (label, s) in cases() {
        let (veh, env, state, u, lever) = parts(&s);
        let dt = s.dt();
        let p = Params::NOMINAL;
        let jac = grad::step_jacobian(veh, env, &state, &u, lever, &p, dt).unwrap();
        // The values are the step's own: bit for bit through the parameterised path and without it.
        let plain = c172::step_with(veh, env, &state, &u, lever, None, dt).unwrap();
        assert_eq!(jac.next, c172::step_with(veh, env, &state, &u, lever, Some(&p), dt).unwrap(), "{label}: dual values");
        assert_eq!(c172::fingerprint(&jac.next), c172::fingerprint(&plain), "{label}: nominal parameters change the step");
        let r = compare(label, &flat(&jac), &join(&state, &u, &p), &|z| step_values(veh, env, &state, &u, lever, dt, z));
        print("STEP", label, &r);
        bad += r.failures.len();
        // A directional derivative is the Jacobian applied to the direction.
        let (tx, tu, tp): ([f64; NX], [f64; NU], [f64; NP]) = (
            core::array::from_fn(|i| 0.3 - 0.1 * i as f64),
            core::array::from_fn(|i| 0.2 * i as f64 - 0.5),
            core::array::from_fn(|i| 0.1 + 0.05 * i as f64),
        );
        let (next, d) = grad::jvp(veh, env, &state, &u, lever, &p, dt, &tx, &tu, &tp).unwrap();
        assert_eq!(next, jac.next);
        for i in 0..NX {
            let sum: f64 = (0..NX).map(|j| jac.dx[i][j] * tx[j]).sum::<f64>()
                + (0..NU).map(|j| jac.du[i][j] * tu[j]).sum::<f64>()
                + (0..NP).map(|j| jac.dp[i][j] * tp[j]).sum::<f64>();
            let size: f64 = (0..NX).map(|j| (jac.dx[i][j] * tx[j]).abs()).sum::<f64>()
                + (0..NU).map(|j| (jac.du[i][j] * tu[j]).abs()).sum::<f64>()
                + (0..NP).map(|j| (jac.dp[i][j] * tp[j]).abs()).sum::<f64>();
            assert!((sum - d[i]).abs() <= 1e-12 * size, "{label}: jvp row {i}: {} against {sum}", d[i]);
        }
        // The quaternion: the new one stays on the unit sphere.
        let q1 = jac.next.body.motion.att.wxyz();
        let mut off: f64 = 0.0;
        for j in 0..NX {
            off = off.max((0..4).map(|k| q1[k] * jac.dx[6 + k][j]).sum::<f64>().abs());
        }
        // Rotation-vector form against differences of the step in those coordinates (attitude columns and rows).
        let red = jac.reduced(&state);
        let h = 1e-6;
        let mut worst: f64 = 0.0;
        for a in 0..3 {
            let turned = |by: f64| {
                let mut theta = [0.0; 3];
                theta[a] = by;
                let mut x = grad::pack(&state.body);
                let q = grad::rotated([x[6], x[7], x[8], x[9]], theta);
                x[6..10].copy_from_slice(&q);
                c172::step_with(veh, env, &grad::with_state(&state, &x), &u, lever, Some(&p), dt).unwrap()
            };
            let (hi, lo) = (turned(h), turned(-h));
            let (xh, xl) = (grad::pack(&hi.body), grad::pack(&lo.body));
            for i in 0..3 {
                let t: [[f64; 4]; 3] = [[-q1[1], q1[0], q1[3], -q1[2]], [-q1[2], -q1[3], q1[0], q1[1]], [-q1[3], q1[2], -q1[1], q1[0]]];
                let fd: f64 = (0..4).map(|k| 2.0 * t[i][k] * (xh[6 + k] - xl[6 + k]) / (2.0 * h)).sum();
                worst = worst.max((fd - red.dx[6 + i][6 + a]).abs());
            }
            for i in 0..3 {
                worst = worst.max(((xh[3 + i] - xl[3 + i]) / (2.0 * h) - red.dx[3 + i][6 + a]).abs() / (1.0 + red.dx[3 + i][6 + a].abs()));
            }
        }
        println!("QUAT | {label} | q1 . J = {off:.1e} | rotation-vector columns against differences: {worst:.1e}");
        assert!(off < 1e-9, "{label}: the new quaternion's derivative leaves the unit sphere, {off}");
        let rounding = quantum(&flat(&jac), &join(&state, &u, &p)).into_iter().fold(0.0, f64::max) / h;
        assert!(worst < 1e-6 + rounding, "{label}: rotation-vector form {worst}");
    }
    assert_eq!(bad, 0, "entries outside the differences' error that are not corners (FAIL lines above)");
}

/// A point on a corner of the model: the glide with the crankshaft stopped, its speed exactly zero (`w.max(0.0)` in
/// the engine, the rotor's hold in the torque balance). The central difference in the crankshaft's speed straddles
/// the corner; the dual number is the derivative of the branch the value took and matches the difference on one
/// side. The comparison reports it (KINK lines) and nothing else is out.
#[test]
fn a_corner_is_reported_not_averaged() {
    let (label, s) = cases().into_iter().find(|(l, _)| l.starts_with("glide")).unwrap();
    let (veh, env, state, u, lever) = parts(&s);
    let mut x = grad::pack(&state.body);
    x[13] = 0.0;
    let state = grad::with_state(&state, &x);
    let (dt, p) = (s.dt(), Params::NOMINAL);
    let jac = grad::step_jacobian(veh, env, &state, &u, lever, &p, dt).unwrap();
    let name = format!("{label}, crankshaft stopped");
    let r = compare(&name, &flat(&jac), &join(&state, &u, &p), &|z| step_values(veh, env, &state, &u, lever, dt, z));
    print("STEP", &name, &r);
    assert!(r.failures.is_empty());
    assert!(!r.kinks.is_empty() && r.kinks.iter().all(|k| k.contains("/ d engine_speed |")), "the corner is in the crankshaft's speed");
}

/// The tyres' derivative, on the force model itself (`grad::rates`: the accelerations at one instant), where a
/// difference is not limited by the position's rounding inside a tick: the state, the controls and the parameters
/// against central differences at the ground roll.
#[test]
fn on_the_ground_the_force_model_matches_differences() {
    let (label, s) = cases().into_iter().find(|(l, _)| l.starts_with("ground")).unwrap();
    let (veh, env, state, u, _) = parts(&s);
    let (tick, dt) = (state.body.tick, s.dt());
    let z0 = join(&state, &u, &Params::NOMINAL);
    assert!(
        veh.evaluate(
            simcore::time::Time::at(tick, dt, 0.0),
            &state.body.motion,
            &state.body.stores,
            &Command { inputs: u, discrete: state.discrete },
            env
        )
        .contacts
            == 3
    );
    let f = |z: &[f64; N]| -> [f64; linear::N] {
        let (x, ua, pa) = split(z);
        let (m, st) = grad::unpack(&x);
        let cmd = Command { inputs: Inputs::from_array(ua, u.magnetos, u.fuel_selector), discrete: state.discrete };
        grad::rates(veh, env, tick, dt, &m, &st, &cmd, Some(&Params::from_array(pa)))
    };
    let zd: [Dual<N>; N] = core::array::from_fn(|i| Dual::variable(z0[i], i));
    let (m, st) = grad::unpack::<Dual<N>>(&core::array::from_fn(|i| zd[i]));
    let cmd =
        Command { inputs: Inputs::from_array(core::array::from_fn(|j| zd[NX + j]), u.magnetos, u.fuel_selector), discrete: state.discrete };
    let out = grad::rates(veh, env, tick, dt, &m, &st, &cmd, Some(&Params::from_array(core::array::from_fn(|j| zd[NX + NU + j]))));
    // Steps a thousand times the position's rounding where the tyres see them: a contact point moves by the step
    // (position), by the step times its arm (quaternion), or with the centre of mass (fuel, cg_x).
    let mut h = [1e-5; N];
    h[0..3].fill(1e-3);
    h[3..6].fill(1e-4);
    h[6..10].fill(1e-4);
    h[10..13].fill(1e-5);
    h[13] = 1e-3;
    h[14..16].fill(1.0);
    h[16..NX].fill(TYRE_STEP);
    h[NX + NU + 1] = 1e-3;
    let mut worst = (0.0, String::new());
    let mut failures = 0;
    for j in 0..N {
        let d = |h: f64| -> [f64; linear::N] {
            let (mut hi, mut lo) = (z0, z0);
            hi[j] += h;
            lo[j] -= h;
            let (a, b) = (f(&hi), f(&lo));
            core::array::from_fn(|i| (a[i] - b[i]) / (2.0 * h))
        };
        let (one, two) = (d(h[j]), d(2.0 * h[j]));
        // The accelerations and the crankshaft's: rows u', v', w', p', q', r', engine_speed'.
        for i in [0, 1, 2, 3, 4, 5, 12] {
            let exact = out[i].d[j];
            let error = (exact - one[i]).abs();
            // The tyres' forces round with the contact point's position: stiffness 1e5 N/m times 1 nm, over h.
            let allowed = 4.0 * (two[i] - one[i]).abs() + 1e-4 * exact.abs() + 1e-6 / h[j];
            let size = exact.abs().max(one[i].abs());
            if size > 1e-2 / h[j] * 1e-4 && error / size > worst.0 {
                worst = (error / size, format!("d {}' / d {}: {exact:+.6e} against {:+.6e}", linear::NAMES[i].0, name(j), one[i]));
            }
            if error > allowed {
                failures += 1;
                println!("FAIL | {label} | d {}' / d {} | dual {exact:+.9e} | central {:+.9e}, {:+.9e} at twice the step | allowed {allowed:.1e}", linear::NAMES[i].0, name(j), one[i], two[i]);
            }
        }
    }
    println!(
        "GROUND | {label} | force model, 7 rates by 34 columns: worst relative disagreement {:.1e} ({}) | failures {failures}",
        worst.0, worst.1
    );
    assert_eq!(failures, 0);
}

// ---- (c) a rollout -----------------------------------------------------------------------------------------------

/// The rollout the derivative is of: the step repeated with the discrete state of the unperturbed flight.
fn rollout_values(
    veh: &C172,
    env: &Earth,
    state: &State,
    u: &dyn Fn(usize, &[f64; NU]) -> Inputs,
    lever: FlapLever,
    dt: Dt,
    frozen: Option<&[State]>,
    steps: usize,
    z: &[f64; N],
) -> [f64; NX] {
    let (x, ua, pa) = split(z);
    let p = Params::from_array(pa);
    let mut s = grad::with_state(state, &x);
    for k in 0..steps {
        let next = c172::step_with(veh, env, &s, &u(k, &ua), lever, Some(&p), dt).unwrap();
        s = match frozen {
            Some(flight) => State { body: next.body, ..flight[k + 1] },
            None => next,
        };
    }
    grad::pack(&s.body)
}

#[test]
fn the_rollout_jacobian_matches_central_differences() {
    const STEPS: usize = 120;
    let mut bad = 0;
    for (label, s) in cases().into_iter().filter(|(l, _)| l.starts_with("cruise") || l.starts_with("wind") || l.starts_with("level turn")) {
        let (veh, env, state, u, lever) = parts(&s);
        let dt = s.dt();
        let p = Params::NOMINAL;
        // Held controls, and controls that move every tick (an elevator doublet over the second).
        let moving: Vec<(Inputs, FlapLever)> = (0..STEPS)
            .map(|k| {
                let mut v = u;
                v.pitch += 0.02 * (2.0 * core::f64::consts::PI * k as f64 / STEPS as f64).sin();
                v.roll += 0.01 * (k as f64 / STEPS as f64);
                (v, lever)
            })
            .collect();
        for (which, schedule) in [("held", Schedule::Held { inputs: &u, lever, steps: STEPS }), ("moving", Schedule::Each(&moving))] {
            let clock = Instant::now();
            let jac = grad::rollout_jacobian(veh, env, &state, schedule, &p, dt).unwrap();
            let took = clock.elapsed().as_secs_f64();
            let base = u.to_array();
            let at = |k: usize, ua: &[f64; NU]| -> Inputs {
                let now = match schedule {
                    Schedule::Held { .. } => u,
                    Schedule::Each(all) => all[k].0,
                };
                // The offset the control derivative is with respect to.
                let moved: [f64; NU] = core::array::from_fn(|j| now.to_array()[j] + (ua[j] - base[j]));
                Inputs::from_array(moved, u.magnetos, u.fuel_selector)
            };
            let mut flight = vec![state];
            for k in 0..STEPS {
                flight.push(c172::step_with(veh, env, &flight[k], &at(k, &base), lever, Some(&p), dt).unwrap());
            }
            assert_eq!(jac.next, flight[STEPS], "{label}, {which}: the rollout's values are the flight's");
            let z = join(&state, &u, &p);
            let name = format!("{label}, {STEPS} ticks, controls {which}");
            let r = compare(&name, &flat(&jac), &z, &|z| rollout_values(veh, env, &state, &at, lever, dt, Some(&flight), STEPS, z));
            print("ROLLOUT", &name, &r);
            bad += r.failures.len();
            // What holding the discrete state leaves out: the same differences with the discrete update live.
            let h = steps();
            let mut left_out: (f64, String) = (0.0, String::new());
            for j in 0..N {
                let run = |by: f64, frozen: Option<&[State]>| {
                    let mut w = z;
                    w[j] += by;
                    rollout_values(veh, env, &state, &at, lever, dt, frozen, STEPS, &w)
                };
                let (a, b, c, d) = (run(h[j], None), run(-h[j], None), run(h[j], Some(&flight)), run(-h[j], Some(&flight)));
                for i in 0..NX {
                    let (live, held) = ((a[i] - b[i]) / (2.0 * h[j]), (c[i] - d[i]) / (2.0 * h[j]));
                    let size = live.abs().max(held.abs());
                    // Only entries a difference resolves.
                    let floor = 1e4 * f64::EPSILON * a[i].abs().max(1.0) / h[j];
                    if size > floor && (live - held).abs() / size > left_out.0 {
                        left_out = (
                            (live - held).abs() / size,
                            format!("d {} / d {}: {live:+.4e} live, {held:+.4e} held", grad::STATE_NAMES[i], name_of(j)),
                        );
                    }
                }
            }
            println!(
                "ROLLOUT | {name} | {:.1} ms for the Jacobian ({:.0} us a tick) | holding the discrete state changes an entry by at most {:.1e} of its size ({})",
                took * 1e3,
                took * 1e6 / STEPS as f64,
                left_out.0,
                left_out.1
            );
        }
    }
    assert_eq!(bad, 0, "entries outside the differences' error that are not corners (FAIL lines above)");
}

fn name_of(j: usize) -> &'static str {
    name(j)
}

// ---- (d) the implicit solves ------------------------------------------------------------------------------------

#[test]
fn the_manifold_pressure_derivative_is_the_converged_solvers() {
    let veh = C172::build().unwrap();
    let e = &veh.data.engine;
    let names = ["speed", "throttle", "inlet pressure", "inlet temperature", "ambient pressure"];
    let solve = |x: &[f64; 5], ice: f64| e.manifold(x[0], x[1], ice, x[2], x[3], x[4]);
    let dual = |x: &[f64; 5], ice: f64| {
        let d: [Dual<5>; 5] = core::array::from_fn(|i| Dual::variable(x[i], i));
        e.manifold(d[0], d[1], ice, d[2], d[3], d[4])
    };
    // Differences in the variables listed (the others held), with the half steps given.
    let check = |label: &str, x: [f64; 5], ice: f64, vary: &[usize]| -> [f64; 5] {
        let (map, air) = dual(&x, ice);
        let plain = solve(&x, ice);
        assert_eq!((map.v.to_bits(), air.v.to_bits()), (plain.0.to_bits(), plain.1.to_bits()), "{label}: values");
        let branch = e.manifold_solve(x[0], e.throttle_area(x[1], ice), x[2], x[3], x[4]).evaluations;
        for &i in vary {
            let h = [1e-3, 1e-6, 1e-1, 1e-4, 1e-1][i];
            let (mut hi, mut lo) = (x, x);
            hi[i] += h;
            lo[i] -= h;
            let (a, b) = (solve(&hi, ice), solve(&lo, ice));
            let (fd_map, fd_air) = ((a.0 - b.0) / (2.0 * h), (a.1 - b.1) / (2.0 * h));
            let (em, ea) = ((map.d[i] - fd_map).abs(), (air.d[i] - fd_air).abs());
            println!(
                "MANIFOLD | {label} (solve returned after {branch} evaluations) | d MAP / d {}: {:+.9e} against {fd_map:+.9e} | d air / d {}: {:+.9e} against {fd_air:+.9e}",
                names[i], map.d[i], names[i], air.d[i]
            );
            // Differences of a root converged to 2e-10 Pa: rounding 4e-10 / h, truncation below 1e-6 of the slope.
            assert!(em <= 1e-6 * fd_map.abs() + 1e-9 / h, "{label}: d MAP / d {}", names[i]);
            assert!(ea <= 1e-6 * fd_air.abs() + 1e-13 / h, "{label}: d air / d {}", names[i]);
        }
        map.d
    };
    let all = [0, 1, 2, 3, 4];
    check("cruise, half throttle, 2,400 rpm", [251.0, 0.5, 90_000.0, 283.0, 90_000.0], 0.0, &all);
    check("idle, 700 rpm", [73.0, 0.02, 101_000.0, 288.0, 101_000.0], 0.0, &all);
    check("full throttle, 2,600 rpm, with ram pressure", [272.0, 1.0, 96_500.0, 280.0, 95_000.0], 0.0, &all);
    let inside = check("part throttle, windmilling at 300 rpm", [31.0, 0.3, 95_000.0, 280.0, 95_000.0], 0.0, &all);
    // The top of the bracket: an engine that takes no air (stopped). The manifold is at the inlet pressure and
    // follows it; nothing else moves it. The speed is at its bound, so it is not differenced.
    let top = check("stopped engine: the top of the bracket", [0.0, 0.3, 95_000.0, 280.0, 95_000.0], 0.0, &[1, 2, 3, 4]);
    assert_eq!(e.manifold_solve(0.0, e.throttle_area(0.3, 0.0), 95_000.0, 280.0, 95_000.0).evaluations, 2);
    assert_eq!(top, [0.0, 0.0, 1.0, 0.0, 0.0], "at the top the manifold pressure has the inlet pressure's derivative");
    // The two sides differ: inside the bracket the throttle moves the manifold pressure and the inlet pressure
    // moves it by less than itself.
    assert!(inside[1] > 1e3 && inside[2] < 0.99 && inside[2] > 0.0, "inside the bracket: {inside:?}");
    // The floor: a bore iced shut passes less than the engine takes at 500 Pa. The pressure is the constant floor.
    let floor = check("bore iced shut: the floor of the bracket", [251.0, 0.5, 90_000.0, 283.0, 90_000.0], 1.0, &all);
    assert_eq!(e.manifold_solve(251.0, e.throttle_area(0.5, 1.0), 90_000.0, 283.0, 90_000.0).evaluations, 1);
    assert_eq!(floor, [0.0; 5], "at the floor the manifold pressure is a constant");
}

#[test]
fn the_induction_derivative_is_the_converged_solvers() {
    let veh = C172::build().unwrap();
    let names = ["speed", "axial speed", "density", "speed of sound"];
    let mut worst: f64 = 0.0;
    for (label, x) in [
        ("cruise, 2,400 rpm at 50 m/s", [251.0, 50.0, 1.1, 335.0]),
        ("static, 2,300 rpm", [241.0, 0.0, 1.225, 340.0]),
        ("climb, 2,500 rpm at 39 m/s", [262.0, 39.0, 1.15, 338.0]),
        ("windmilling, 1,000 rpm at 45 m/s", [105.0, 45.0, 1.1, 335.0]),
    ] {
        for i in [0, 3, 7] {
            let st = veh.propeller.station(i);
            let solve = |x: &[f64; 4]| {
                let s = st.induction(x[0], x[1], x[2], x[3], [0.0, 0.0]);
                [s.vi, s.ap]
            };
            let d: [Dual<4>; 4] = core::array::from_fn(|k| Dual::variable(x[k], k));
            let (vi, ap) = st.induction_in(d[0], d[1], d[2], d[3], [0.0, 0.0]);
            assert_eq!([vi.v.to_bits(), ap.v.to_bits()], solve(&x).map(f64::to_bits), "{label}: values");
            let mut line = format!("INDUCTION | {label}, station {i} | vi {:.4} m/s, a' {:.5}", vi.v, ap.v);
            for k in 0..4 {
                let h = [1e-3, 1e-3, 1e-5, 1e-2][k];
                let (mut hi, mut lo) = (x, x);
                hi[k] += h;
                lo[k] -= h;
                let (a, b) = (solve(&hi), solve(&lo));
                let fd = [(a[0] - b[0]) / (2.0 * h), (a[1] - b[1]) / (2.0 * h)];
                // The solver converges to 1e-12: rounding 2e-12 / h on a difference; truncation under 1e-5 of it.
                let (e0, e1) = ((vi.d[k] - fd[0]).abs(), (ap.d[k] - fd[1]).abs());
                for (e, size) in [(e0, fd[0].abs()), (e1, fd[1].abs())] {
                    if size > 1e-9 / h {
                        worst = worst.max(e / size);
                    }
                }
                line += &format!(" | d/d {}: {:+.6e} ({:+.6e}), {:+.6e} ({:+.6e})", names[k], vi.d[k], fd[0], ap.d[k], fd[1]);
                assert!(e0 <= 1e-5 * fd[0].abs() + 1e-8 / h && e1 <= 1e-5 * fd[1].abs() + 1e-8 / h, "{line}");
            }
            println!("{line}");
        }
    }
    println!("INDUCTION | worst relative disagreement {worst:.1e}");
}

// ---- the continuous derivative against `linear::linearize` -------------------------------------------------------

const LM: usize = linear::N + linear::M;

/// The exact A (13 by 13) and B (13 by 4) of `linear::rates` at a state: the force model and the kinematics on
/// duals; the map from flight coordinates to the kernel's state by differences at two steps, extrapolated (it is
/// kinematics only, smooth, and its difference error is below 1e-9 of an entry).
fn exact_linear(veh: &C172, env: &Earth, state: &State, inputs: &Inputs, dt: Dt) -> (Vec<f64>, Vec<f64>, [f64; linear::N]) {
    let tick = state.body.tick;
    let t = simcore::time::Time::at(tick, dt, 0.0);
    let m = &state.body.motion;
    let origin = linear::Origin::here(env, t, m.pos);
    let z = linear::to_flight(env, t, &origin, m, &state.body.stores);
    let coordinates = |z: &[f64; linear::N]| -> [f64; 14] {
        let (motion, speed) = linear::from_flight(env, t, &origin, z);
        let q = motion.att.wxyz();
        let q0 = m.att.wxyz();
        // The same sign of quaternion as the state's.
        let sign = if (0..4).map(|k| q[k] * q0[k]).sum::<f64>() < 0.0 { -1.0 } else { 1.0 };
        [
            motion.pos.x,
            motion.pos.y,
            motion.pos.z,
            motion.vel.x,
            motion.vel.y,
            motion.vel.z,
            sign * q[0],
            sign * q[1],
            sign * q[2],
            sign * q[3],
            motion.omega.x,
            motion.omega.y,
            motion.omega.z,
            speed,
        ]
    };
    let mut tangent = [[0.0; LM]; 14];
    for j in 0..linear::N {
        let d = |h: f64| -> [f64; 14] {
            let (mut hi, mut lo) = (z, z);
            hi[j] += h;
            lo[j] -= h;
            let (a, b) = (coordinates(&hi), coordinates(&lo));
            core::array::from_fn(|i| (a[i] - b[i]) / (2.0 * h))
        };
        let h = linear::STEPS[j] * 10.0;
        let (one, half) = (d(h), d(0.5 * h));
        for i in 0..14 {
            tangent[i][j] = (4.0 * half[i] - one[i]) / 3.0;
        }
    }
    let base = coordinates(&z);
    let x: [Dual<LM>; 14] = core::array::from_fn(|i| Dual { v: base[i], d: tangent[i] });
    let (start, _) = linear::from_flight(env, t, &origin, &z);
    let lifted: Motion<Dual<LM>> = Motion {
        pos: simkernel::frames::v(x[0], x[1], x[2]),
        vel: simkernel::frames::v(x[3], x[4], x[5]),
        att: simkernel::frames::Rot::from_wxyz_raw([x[6], x[7], x[8], x[9]]),
        omega: simkernel::frames::v(x[10], x[11], x[12]),
    };
    let _ = start;
    let mut u: Inputs<Dual<LM>> = Inputs::from_array(inputs.to_array().map(Dual::constant), inputs.magnetos, inputs.fuel_selector);
    u.pitch = Dual::variable(inputs.pitch, linear::N);
    u.roll = Dual::variable(inputs.roll, linear::N + 1);
    u.yaw = Dual::variable(inputs.yaw, linear::N + 2);
    u.throttle = Dual::variable(inputs.throttle, linear::N + 3);
    // The engine speed is a flight coordinate; the tanks and the tyres' deflections are held (`linear::differences`).
    let mut stores = state.body.stores.map(Dual::constant);
    stores[c172::ENGINE] = x[13];
    let out = grad::rates(veh, env, tick, dt, &lifted, &stores, &Command { inputs: u, discrete: state.discrete }, None);
    let a = (0..linear::N * linear::N).map(|k| out[k / linear::N].d[k % linear::N]).collect();
    let b = (0..linear::N * linear::M).map(|k| out[k / linear::M].d[linear::N + k % linear::M]).collect();
    (a, b, core::array::from_fn(|i| out[i].v))
}

/// The worst disagreement of two matrices, each entry's against the largest entry of its row, and where.
fn disagreement(exact: &[f64], other: &[f64], cols: usize, col_name: &dyn Fn(usize) -> String) -> (f64, String) {
    let mut worst = (0.0, String::new());
    for i in 0..linear::N {
        let scale = (0..cols).map(|j| exact[i * cols + j].abs()).fold(0.0, f64::max);
        for j in 0..cols {
            let (x, y) = (exact[i * cols + j], other[i * cols + j]);
            if scale > 0.0 && (x - y).abs() / scale > worst.0 {
                worst =
                    ((x - y).abs() / scale, format!("d {}' / d {}: exact {x:+.6e}, differences {y:+.6e}", linear::NAMES[i].0, col_name(j)));
            }
        }
    }
    worst
}

#[test]
fn the_exact_linearisation_agrees_with_the_differenced_one() {
    let conditions: Vec<(&str, f64, Condition)> = vec![
        ("level, 97 kt, 2,000 ft", 600.0, Condition::level(50.0)),
        ("level, 117 kt, 5,000 ft", 1524.0, Condition::level(60.0)),
        ("level, 58 kt, 2,000 ft (slow flight)", 600.0, Condition::level(30.0)),
        ("climb, full throttle, 76 kt", 600.0, Condition::climb(39.0, 1.0)),
        ("glide, throttle closed, 64 kt", 600.0, Condition::glide(33.0)),
        (
            "descent at 3 degrees, 80 kt",
            600.0,
            Condition { path: simcore::c172::trim::Path::Angle(-3.0_f64.to_radians()), ..Condition::level(41.0) },
        ),
        ("level turn, 30 degrees right, 97 kt", 600.0, Condition::turn(50.0, 30.0_f64.to_radians())),
        ("level turn, 45 degrees left, 97 kt", 600.0, Condition::turn(50.0, -45.0_f64.to_radians())),
    ];
    for (label, height, cond) in conditions {
        let s = airborne(height, cond.speed, &[]);
        let (veh, env, state, controls) = s.c172_parts().unwrap();
        let t = trim(veh, env, state, controls, &cond, s.dt()).unwrap();
        // The generic rates are `linear::rates`, bit for bit, in f64.
        let cmd = Command { inputs: t.inputs, discrete: t.state.discrete };
        let (m, st) = (&t.state.body.motion, &t.state.body.stores);
        let mine: [f64; linear::N] = grad::rates(veh, env, t.state.body.tick, s.dt(), m, st, &cmd, None);
        let theirs = linear::rates(veh, env, t.state.body.tick, s.dt(), m, st, &cmd).z;
        assert_eq!(mine.map(f64::to_bits), theirs.map(f64::to_bits), "{label}: grad::rates is not linear::rates");
        let (a, b, _) = exact_linear(veh, env, &t.state, &t.inputs, s.dt());
        let state_name = |j: usize| linear::NAMES[j].0.to_string();
        let control_name = |j: usize| linear::CONTROL_NAMES[j].to_string();
        let mut line = format!("LINEARIZE | {label}");
        let mut at_one = 0.0;
        for scale in [1.0, 0.25] {
            let fd = linearize(veh, env, &t.state, &t.inputs, s.dt(), scale);
            let (wa, wb) = (disagreement(&a, &fd.a, linear::N, &state_name), disagreement(&b, &fd.b, linear::M, &control_name));
            line += &format!(" | steps x{scale}: A {:.1e} ({}), B {:.1e} ({})", wa.0, wa.1, wb.0, wb.1);
            if scale == 1.0 {
                at_one = wa.0.max(if label.starts_with("glide") || label.starts_with("climb") { 0.0 } else { wb.0 });
            }
        }
        println!("{line}");
        // The differences' own stated flatness is 2 % at four times the step; against the exact derivative they
        // are held to a tenth of that. The throttle column at a closed or fully open throttle is a corner (the
        // difference straddles the stop and gives half the one-sided slope), reported above and not asserted.
        assert!(at_one < 2e-3, "{label}: {at_one}");
    }
}

/// A short look at the glide that does not trim (33.26 m/s, 1,050 m, `load 377 229 0 0`, `fuel 15 15`): where the
/// exact A and the differenced one part at that spawn with the throttle closed.
#[test]
fn a_look_at_the_glide_that_does_not_trim() {
    for scenario in [&["load 377 229 0 0", "fuel 15 15"][..], &[][..]] {
        let s = airborne(1050.0, 33.26, scenario);
        let (veh, env, state, controls) = s.c172_parts().unwrap();
        let result = trim(veh, env, state, controls, &Condition::glide(33.26), s.dt());
        let (at, inputs, what) = match &result {
            Ok(t) => (t.state, t.inputs, "trimmed".to_string()),
            Err(e) => {
                let mut u: Inputs = controls.into();
                u.throttle = 0.0;
                (*state, u, format!("not trimmed ({e:?}); the spawn with the throttle closed"))
            }
        };
        let (a, _, _) = exact_linear(veh, env, &at, &inputs, s.dt());
        println!("GLIDE | scenario {scenario:?} | {what}");
        for scale in [1.0, 0.1, 0.01] {
            let fd = linearize(veh, env, &at, &inputs, s.dt(), scale);
            let w = disagreement(&a, &fd.a, linear::N, &|j| linear::NAMES[j].0.to_string());
            println!("GLIDE |   A by differences at steps x{scale} against exact: worst {:.2e} of its row ({})", w.0, w.1);
        }
    }
}

// ---- (e) the f64 path --------------------------------------------------------------------------------------------

/// `simrun bench` through the library: the hold pilot deciding every 12 ticks, 36,000 ticks.
fn bench(scenario: &[&str]) -> u64 {
    let mut setup = Setup::default_for(Kind::C172);
    setup.scenario = c172::scenario::Scenario::parse(&scenario.join("\n")).unwrap().text;
    let mut session = setup.open(Provenance::Integrated).unwrap();
    let every = 12;
    let (held, trimmed) = (session.held(), matches!(session.trim(), Some(Ok(_))));
    let mut pilot = Pilot::new(setup.kind, Policy::Hold, 0, &session.snapshot(), every as f64 / setup.hz as f64, &held, trimmed);
    for _ in 0..36_000 / every {
        let action = pilot.act(&session.snapshot());
        session.advance_wire(&action, every).unwrap();
    }
    session.fingerprint()
}

#[test]
fn the_f64_step_is_the_recorded_one() {
    assert_eq!(format!("{:016x}", bench(&[])), "a7cf2fe88887c4f4");
    assert_eq!(format!("{:016x}", bench(&WIND)), "7d7e5f53250085c2");
}

// ---- cost --------------------------------------------------------------------------------------------------------

#[test]
fn what_a_derivative_costs() {
    let s = airborne(914.4, 51.44, &["trim level"]);
    let (veh, env, state, u, lever) = parts(&s);
    let (dt, p) = (s.dt(), Params::NOMINAL);
    let time = |f: &mut dyn FnMut()| {
        let mut best = f64::INFINITY;
        for _ in 0..5 {
            let clock = Instant::now();
            for _ in 0..200 {
                f();
            }
            best = best.min(clock.elapsed().as_secs_f64() / 200.0);
        }
        best * 1e6
    };
    let plain = time(&mut || {
        std::hint::black_box(c172::step_with(veh, env, std::hint::black_box(&state), &u, lever, None, dt).unwrap());
    });
    let one = time(&mut || {
        std::hint::black_box(
            grad::jvp(veh, env, std::hint::black_box(&state), &u, lever, &p, dt, &[1.0; NX], &[0.0; NU], &[0.0; NP]).unwrap(),
        );
    });
    let full = time(&mut || {
        std::hint::black_box(grad::step_jacobian(veh, env, std::hint::black_box(&state), &u, lever, &p, dt).unwrap());
    });
    println!(
        "COST | one step: {plain:.0} us in f64 | {one:.0} us with one directional derivative (jvp), {:.1}x | {full:.0} us with the whole 16 x 34 Jacobian in one pass, {:.1}x (68 steps by central differences: {:.0} us)",
        one / plain,
        full / plain,
        68.0 * plain
    );
}
