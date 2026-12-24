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
//!
//! On the ground there is a second thing a difference cannot do, and it is not rounding. A tread that rolls or
//! slides sits at its friction limit: its deflection relaxes onto `limit / K` in `GRIP_TAU` and stays within the
//! distance the limit moved in the last `GRIP_TAU` (a fraction of a micrometre in a steady roll). That is the corner
//! between stick and slide (`vehicle::follow`, the force's `clamp`). Any perturbation that moves the limit or the
//! deflection by more than that gap crosses it, in one direction only, so a central difference averages the two
//! sides. The dual number is the derivative on the side the value is on, which is the derivative of the function
//! in the neighbourhood the gap leaves. So the tyres are checked where a difference is clean: `vehicle::grip`
//! itself on each side of every switch; the whole force model and the whole step with the vehicle held on its
//! brakes (stuck: no corner near) and rolling with the treads set 5 % inside or 5 % past their limits (one side
//! each); and at the natural rolling state the one-sided differences, which the dual number must match on one
//! side. Rollouts through a touchdown and a braked ground roll are compared with differences too, and what those
//! resolve is printed and bounded, not assumed (`rollouts_on_the_ground`).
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
use simcore::time::{Dt, Time};
use simcore::trajectory::{Pilot, Policy, Setup};
use simcore::vehicle::{grip, Tread, GRIP_TAU};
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

/// The half steps on the ground: small enough that a tread set 5 % from its limit stays on its side (a position
/// step of 0.1 mm changes a main wheel's load by 5 N in 4,000 and its limit's deflection by a thousandth).
///
/// The controls' half step is 1e-2 of travel, not the 1e-5 used in the air. On the ground a control reaches the
/// tyres through the contact points' positions, which are inertial coordinates about 6.4e6 m from the Earth's centre
/// and round to about 1e-9 m. Within a tick the step is then a sawtooth in a control: traced on the ground roll
/// with the treads 5 % inside their limits, att_y less its dual-number tangent rises at 2e-9 per unit of aileron and
/// drops by about 1.8e-13 every 7e-5 to 9e-5 of travel, where a contact point's coordinate rounds to the next
/// representable value. The dual number has the slope of the unrounded function. A difference narrower than a tooth
/// has the slope of one tooth, 0.08 % off. One spanning a hundred teeth averages them: 1.6e-6 off at 1e-2, against
/// 4e-5 at 1e-3. There is no corner: every tread's branch, the bungee's limit, the relaxation's length and the
/// force's clamp stay on their sides through the step's four stages (lab notebook gradsim-systems-2026-12-12).
/// (For one step. Over a rollout the treads cross stick and slide within a second, and 1e-2 of brake is past a
/// corner, so `ground_steps` keeps the air's 1e-5 there.)
fn ground_step_steps() -> [f64; N] {
    let mut h = ground_steps();
    h[NX..NX + grad::NU].fill(1e-2);
    h
}

/// The half steps on the ground over a rollout.
fn ground_steps() -> [f64; N] {
    let mut h = steps();
    h[0..3].fill(1e-4);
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
    // Wind, gusts and turbulence, five seconds in, untrimmed.
    let mut windy = airborne(914.4, 51.44, &WIND);
    let held = windy.held();
    windy.advance_wire(&held, 5 * 120).unwrap();
    out.push(("wind, gusts and turbulence, five seconds in", windy));
    out
}

/// A parked C172 flown on the wire for `seconds`: throttle and both brakes in thousandths.
fn driven(mut s: Session, throttle: i32, brakes: i32, seconds: u64) -> Session {
    let mut wire = s.held();
    wire[4] = throttle;
    wire[5] = brakes;
    wire[6] = brakes;
    s.advance_wire(&wire, seconds * 120).unwrap();
    s
}

/// A take-off roll: parked, full throttle for six seconds (about 10 m/s).
fn rolling() -> Session {
    driven(open(Spawn::Parked, &[]), 1000, 0, 6)
}

/// Held on the brakes at full throttle for three seconds, then at 95 % for one: every tread stuck, the mains
/// carrying the thrust. Full throttle alone leaves the nosewheel on its corner: the mains' tyres give about 5 mm under
/// the thrust, the free nosewheel rolls that far forward, and its rolling resistance (0.5 mm of tread) is at its limit.
/// Easing the throttle lets the mains' treads carry the aircraft a quarter of a millimetre back, and the nosewheel's
/// tread with them, inside its limit.
fn held_on_the_brakes() -> Session {
    driven(driven(open(Spawn::Parked, &[]), 1000, 1000, 3), 950, 1000, 1)
}

/// The take-off roll, then the throttle closed and both brakes at 60 % for one second.
fn braking() -> Session {
    driven(rolling(), 0, 600, 1)
}

/// `state` with each wheel's deflection along its heading scaled by `by`. A rolling or sliding tread sits at its
/// limit, so 1.05 puts it past the limit (sliding, the force at the limit) and 0.95 inside it (the spring).
fn treads(state: &State, by: f64) -> State {
    let mut out = *state;
    for leg in 0..3 {
        out.body.stores[c172::DEFLECTION + 2 * leg] *= by;
        // Inside the limit means both ways: held by static friction the tread across can sit at its limit too
        // (the right main does at full throttle on the brakes since the downwash lag).
        if by < 1.0 {
            out.body.stores[c172::DEFLECTION + 2 * leg + 1] *= by;
        }
    }
    out
}

/// The points on the ground: the vehicle held by static friction, and rolling and braking with the treads on one
/// side of their limit.
fn ground_cases() -> Vec<(&'static str, Session, f64)> {
    vec![
        ("held on the brakes, full throttle, treads 5 % inside their limits (every tread stuck)", held_on_the_brakes(), 0.95),
        ("ground roll, full throttle, treads 5 % past their limits (sliding)", rolling(), 1.05),
        ("ground roll, full throttle, treads 5 % inside their limits", rolling(), 0.95),
        ("braking at 60 %, treads 5 % past their limits (sliding)", braking(), 1.05),
        ("braking at 60 %, treads 5 % inside their limits", braking(), 0.95),
    ]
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
    /// Every entry outside the difference's own error (the kinks and the failures): how far the dual number is
    /// from the central difference as a share of the entry, and whether the difference resolves the entry (its
    /// own error under a thousandth of it).
    misses: Vec<(f64, bool)>,
    /// Over every entry that is not zero, inside the difference's error or not: how many the difference resolves
    /// to a thousandth, a hundredth and a tenth of the entry (`LEVELS`), and the largest disagreement with the
    /// dual number among each, as a share of the entry.
    levels: [(usize, f64); 3],
}

const LEVELS: [f64; 3] = [1e-3, 1e-2, 1e-1];

/// Compare `jac` (rows of d f_i / d z_j) with central differences of `f` about `z`.
fn compare(label: &str, jac: &[[f64; N]], z: &[f64; N], f: &dyn Fn(&[f64; N]) -> [f64; NX]) -> Report {
    compare_at(label, jac, z, &steps(), f)
}

/// `compare` with the half steps given.
fn compare_at(label: &str, jac: &[[f64; N]], z: &[f64; N], h: &[f64; N], f: &dyn Fn(&[f64; N]) -> [f64; NX]) -> Report {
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
        misses: Vec::new(),
        levels: [(0, 0.0); 3],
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
            let entry = exact.abs().max(one[i].abs());
            for (k, level) in LEVELS.iter().enumerate() {
                if entry > 0.0 && resolution < level * entry {
                    report.levels[k] = (report.levels[k].0 + 1, report.levels[k].1.max(error / entry));
                }
            }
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
                let size = exact.abs().max(one[i].abs());
                report.misses.push((error / size, resolution < 1e-3 * size));
                let matches = |side: f64| (exact - side).abs() <= 0.05 * jump + tolerance;
                // A corner: the one-sided differences disagree and the dual is one of them. Either clearly (a jump
                // of ten tolerances, the dual within 5 % of it), or exactly (a jump of two tolerances, the dual equal
                // to one side to 1e-3 of its size: the tyre's force limits, `vehicle::follow`, met by a state that
                // sits on one, as the held-on-the-brakes case does in d right_tyre_across / d vel_z since the
                // downwash lag, dual = above to 1e-4).
                let exactly = |side: f64| (exact - side).abs() <= 1e-3 * size;
                if (jump > 10.0 * tolerance && (matches(up[i]) || matches(down[i])))
                    || (jump > 2.0 * tolerance && (exactly(up[i]) || exactly(down[i])))
                {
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

/// The shortest arm from the centre of mass to a point the step asks the surface about (a wheel's contact point), m.
/// The C172's gear stands 1.2 m below and 1.27 m beside or 1 m and more ahead of it.
const CONTACT_ARM: f64 = 1.0;

/// What each output can move by when a point inside a tick rounds: four stages, one unit of rounding of the position
/// (the centre of mass, and every contact point `pos + att.apply(at)` with it, 6.4e6 m from the Earth's centre where
/// a unit is 1.4e-9 m). The contact points round each on its own, so a wheel can sink or rise against the others:
/// a rotation by the unit over the arm, a quaternion change of half that, bounded through the output's sensitivity
/// to the attitude. Without it, differences below h = 1e-3 lose a wheel's motion against the other (the dual keeps
/// it: 0.15 % of d omega_x / d roll on the ground, measured 2026-12-12, lab notebook gradsim-fd-frontier).
fn quantum(jac: &[[f64; N]], z: &[f64; N]) -> [f64; NX] {
    let unit = f64::EPSILON * (z[0] * z[0] + z[1] * z[1] + z[2] * z[2]).sqrt();
    core::array::from_fn(|i| {
        4.0 * ((0..3).map(|k| jac[i][k].abs() * f64::EPSILON * z[k].abs()).sum::<f64>()
            + (6..10).map(|k| jac[i][k].abs()).sum::<f64>() * unit / (2.0 * CONTACT_ARM))
    })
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
        bad += check_step(label, veh, env, state, u, lever, s.dt(), &steps());
    }
    assert_eq!(bad, 0, "entries outside the differences' error that are not corners (FAIL lines above)");
}

/// The same on the ground, at the points where a difference stays on one side of stick and slide.
#[test]
fn on_the_ground_the_step_jacobian_matches_central_differences() {
    let mut bad = 0;
    for (label, s, by) in ground_cases() {
        let (veh, env, state, u, lever) = parts(&s);
        bad += check_step(label, veh, env, treads(&state, by), u, lever, s.dt(), &ground_step_steps());
    }
    assert_eq!(bad, 0, "entries outside the differences' error that are not corners (FAIL lines above)");
}

/// The whole step at the natural rolling state, where every tread is on its corner: what a difference resolves
/// there, printed by level as for the rollouts (`rollouts_on_the_ground`), with the same bound.
#[test]
fn on_rolling_tyres_a_step_difference_straddles_the_corner() {
    for (label, s) in [
        ("ground roll, full throttle, six seconds in (treads at their limits)", rolling()),
        ("braking at 60 %, one second in (treads at their limits)", braking()),
    ] {
        let (veh, env, state, u, lever) = parts(&s);
        let (dt, p) = (s.dt(), Params::NOMINAL);
        let jac = grad::step_jacobian(veh, env, &state, &u, lever, &p, dt).unwrap();
        assert_eq!(jac.next, c172::step_with(veh, env, &state, &u, lever, Some(&p), dt).unwrap(), "{label}: dual values");
        let r =
            compare_at(label, &flat(&jac), &join(&state, &u, &p), &ground_steps(), &|z| step_values(veh, env, &state, &u, lever, dt, z));
        let inside: usize = r.resolved.iter().map(|x| x.1).sum();
        let l = r.levels;
        println!(
            "CORNER | {label} | one step: entries not zero {} | the difference resolves {} to a thousandth, the dual number within {:.1e} of those; {} to a hundredth, within {:.1e}; {} to a tenth, within {:.1e} | outside the difference's own error {}: {} with the two sides apart and the dual number on one, {} others",
            inside + r.misses.len(),
            l[0].0,
            l[0].1,
            l[1].0,
            l[1].1,
            l[2].0,
            l[2].1,
            r.misses.len(),
            r.kinks.len(),
            r.failures.len()
        );
        for line in r.kinks.iter().chain(r.failures.iter()).take(4) {
            println!("CORNER |   outside: {line}");
        }
    }
}

/// One step's Jacobian at a point against differences with half steps `h`; the number of entries outside.
fn check_step(label: &str, veh: &C172, env: &Earth, state: State, u: Inputs, lever: FlapLever, dt: Dt, h: &[f64; N]) -> usize {
    let mut bad = 0;
    {
        let p = Params::NOMINAL;
        let jac = grad::step_jacobian(veh, env, &state, &u, lever, &p, dt).unwrap();
        // The values are the step's own: bit for bit through the parameterised path and without it.
        let plain = c172::step_with(veh, env, &state, &u, lever, None, dt).unwrap();
        assert_eq!(jac.next, c172::step_with(veh, env, &state, &u, lever, Some(&p), dt).unwrap(), "{label}: dual values");
        assert_eq!(c172::fingerprint(&jac.next), c172::fingerprint(&plain), "{label}: nominal parameters change the step");
        let r = compare_at(label, &flat(&jac), &join(&state, &u, &p), h, &|z| step_values(veh, env, &state, &u, lever, dt, z));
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
    bad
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

/// A small function's derivatives by dual numbers against differences: `jac[i][j]` is d output i / d input j at
/// `x`, `h` the half steps. A column listed in `sided` is differenced on that side only (+1 above, -1 below: the
/// point is on a corner in that input and the derivative is one side's); the others centrally. A difference is
/// trusted to four times its change between two step sizes, a ten-millionth of the entry and the rounding of
/// the output over the step. Returns the worst disagreement relative to the entry (over entries above the
/// rounding) and the number of entries outside; prints those.
fn small(
    label: &str,
    x: &[f64],
    h: &[f64],
    sided: &[(usize, f64)],
    f: &dyn Fn(&[f64]) -> Vec<f64>,
    jac: &[Vec<f64>],
    outputs: &[&str],
    inputs: &[&str],
) -> (f64, usize) {
    let f0 = f(x);
    let (mut worst, mut failures): (f64, usize) = (0.0, 0);
    for j in 0..x.len() {
        let at = |by: f64| {
            let mut w = x.to_vec();
            w[j] += by;
            f(&w)
        };
        let side = sided.iter().find(|(k, _)| *k == j).map(|(_, s)| *s);
        // The difference at the step and its error estimate, per output.
        let (fd, spread): (Vec<f64>, Vec<f64>) = match side {
            Some(s) => {
                // One-sided at h and h/2, extrapolated: the error left is second order.
                let (one, half) = (at(s * h[j]), at(s * 0.5 * h[j]));
                (0..f0.len())
                    .map(|i| {
                        let (a, b) = ((one[i] - f0[i]) / (s * h[j]), (half[i] - f0[i]) / (s * 0.5 * h[j]));
                        (2.0 * b - a, (b - a).abs())
                    })
                    .unzip()
            }
            None => {
                let (hi, lo, hi2, lo2) = (at(h[j]), at(-h[j]), at(2.0 * h[j]), at(-2.0 * h[j]));
                (0..f0.len())
                    .map(|i| {
                        let (a, b) = ((hi[i] - lo[i]) / (2.0 * h[j]), (hi2[i] - lo2[i]) / (4.0 * h[j]));
                        (a, (b - a).abs())
                    })
                    .unzip()
            }
        };
        for i in 0..f0.len() {
            let exact = jac[i][j];
            let error = (exact - fd[i]).abs();
            let rounding = 64.0 * f64::EPSILON * f0[i].abs().max(1e-12) / h[j];
            let allowed = 4.0 * spread[i] + 1e-7 * exact.abs() + rounding;
            let size = exact.abs().max(fd[i].abs());
            if size > 1e3 * rounding {
                worst = worst.max(error / size);
            }
            if error > allowed {
                failures += 1;
                println!(
                    "FAIL | {label} | d {} / d {} | dual {exact:+.9e} | difference {:+.9e} | allowed {allowed:.1e}",
                    outputs[i], inputs[j], fd[i]
                );
            }
        }
    }
    (worst, failures)
}

/// The tyre's friction on its own (`vehicle::grip`): the ground's force along and across the wheel and the
/// deflection's two rates, differentiated in all ten of its arguments, on each side of every switch it has. This is
/// where static holding is checked: stuck (the deflection follows the slip, the force is the spring's) and sliding
/// (the deflection held at the limit, the force the friction limit's), forward and back, and the unstrained
/// tread at the instant of touchdown, where the derivative is one-sided by definition.
#[test]
fn the_tyre_grip_matches_differences_on_each_side_of_stick_and_slide() {
    let veh = C172::build().unwrap();
    let Tread::Tyre(tyre) = veh.gear[1].tread else { panic!("the left main wheel has a tyre") };
    let Tread::Skid { stiffness: skid } = veh.gear[3].tread else { panic!("the tail has a skid") };
    let load = 4366.0;
    let springs = tyre.at(load);
    let (kx, ky, length) = (springs.fore_aft, springs.lateral, springs.relaxation);
    // The springs with the load, by the same route: Smiley and Horne's fits, on each of their pieces.
    let mut spring_worst: f64 = 0.0;
    for load in [300.0, 1500.0, 2700.0, 4366.0, 9000.0, 16_000.0, 30_000.0] {
        let run = |x: &[f64]| {
            let s = tyre.at(x[0]);
            vec![tyre.deflection(x[0]), s.fore_aft, s.lateral, s.relaxation]
        };
        let d = Dual::<1>::variable(load, 0);
        let s = tyre.at(d);
        let jac: Vec<Vec<f64>> = [tyre.deflection(d), s.fore_aft, s.lateral, s.relaxation].iter().map(|o| o.d.to_vec()).collect();
        let names = ["deflection", "K_x", "K_lambda", "relaxation"];
        let (worst, failures) = small(&format!("springs at {load} N"), &[load], &[load * 1e-5], &[], &run, &jac, &names, &["load"]);
        println!(
            "TYRE | springs at {load:>6} N | deflection {:.2} mm of {:.0} mm width | d K_x / d load {:+.4e} | d K_lambda / d load {:+.4e} | d relaxation / d load {:+.4e} | worst {worst:.1e}",
            1e3 * tyre.deflection(load),
            1e3 * tyre.width,
            jac[1][0],
            jac[2][0],
            jac[3][0]
        );
        assert_eq!(failures, 0);
        spring_worst = spring_worst.max(worst);
    }
    let names =
        ["K_x", "K_lambda", "relaxation", "load", "limit_along", "limit_across", "z_along", "z_across", "slip_along", "slip_across"];
    let outputs = ["F_along", "F_across", "dz_along/dt", "dz_across/dt"];
    let value = |x: &[f64], tyre: bool| -> Vec<f64> {
        let (f, r) = grip([x[0], x[1]], tyre.then_some(x[2]), x[3], x[4], x[5], [x[6], x[7]], x[8], x[9]);
        vec![f[0], f[1], r[0], r[1]]
    };
    let dual = |x: &[f64; 10], tyre: bool| -> (Vec<f64>, Vec<Vec<f64>>) {
        let d: [Dual<10>; 10] = core::array::from_fn(|i| Dual::variable(x[i], i));
        let (f, r) = grip([d[0], d[1]], tyre.then_some(d[2]), d[3], d[4], d[5], [d[6], d[7]], d[8], d[9]);
        let out = [f[0], f[1], r[0], r[1]];
        (out.iter().map(|o| o.v).collect(), out.iter().map(|o| o.d.to_vec()).collect())
    };
    // The limits: rolling resistance alone, rolling plus full brake, and the side force's (a dry runway).
    let (rolling, braked, across) = (0.02 * load, 0.48 * load, 0.7 * load);
    let (cap_r, cap_b, unit) = (rolling / kx, braked / kx, across / ky);
    // Rolling at 30 m/s the lateral state is a longer string: the reach is the distance rolled in `GRIP_TAU`.
    let fast = 30.0;
    let unit_fast = unit * (fast * GRIP_TAU / length);
    let skid_load = 500.0;
    let cap_s = 0.5 * skid_load / skid;
    println!(
        "TYRE | main wheel at {load} N: K_x {kx:.0} N/m, K_lambda {ky:.0} N/m, relaxation {length:.4} m | limit deflections: rolling {:.3} mm, braked {:.2} mm, side {:.1} mm",
        1e3 * cap_r,
        1e3 * cap_b,
        1e3 * 1.5 * unit
    );
    let wheel = |limit: f64, z: [f64; 2], slip: [f64; 2]| [kx, ky, length, load, limit, across, z[0], z[1], slip[0], slip[1]];
    let tail = |z: [f64; 2], slip: [f64; 2]| [skid, skid, 0.0, skid_load, 0.5 * skid_load, 0.5 * skid_load, z[0], z[1], slip[0], slip[1]];
    let tau = GRIP_TAU;
    // (label, arguments, a tyre or a skid, columns differenced on one side, what the branch must show)
    type Shows = Box<dyn Fn(&[Vec<f64>]) -> bool>;
    let near = |a: f64, b: f64| (a - b).abs() <= 1e-9 * b.abs().max(1.0);
    let cases: Vec<(&str, [f64; 10], bool, Vec<(usize, f64)>, Shows)> = vec![
        (
            "held on the brakes, pulled forward: stuck",
            wheel(braked, [0.4 * cap_b, 0.3 * unit], [0.003, 0.002]),
            true,
            vec![],
            // The deflection follows the slip and nothing else; the force is the spring's.
            Box::new(move |j| j[2][8] == 1.0 && j[2][6] == 0.0 && j[2][4] == 0.0 && near(j[0][6], -kx) && j[0][4] == 0.0 && j[0][8] < 0.0),
        ),
        (
            "held on the brakes, pushed back: stuck",
            wheel(braked, [-0.4 * cap_b, -0.3 * unit], [-0.003, -0.002]),
            true,
            vec![],
            Box::new(move |j| j[2][8] == 1.0 && j[2][6] == 0.0 && near(j[0][6], -kx) && j[0][4] == 0.0),
        ),
        (
            "brakes on at 30 m/s: sliding forward",
            wheel(braked, [1.02 * cap_b, 0.3 * unit_fast], [fast, 0.5]),
            true,
            vec![],
            // The deflection returns to its limit and does not follow the slip; the force is the limit.
            Box::new(move |j| j[2][8] == 0.0 && near(j[2][6], -1.0 / tau) && j[0][6] == 0.0 && j[0][8] == 0.0 && j[0][4] == -1.0),
        ),
        (
            "brakes on at 30 m/s backwards: sliding back",
            wheel(braked, [-1.02 * cap_b, -0.3 * unit_fast], [-fast, -0.5]),
            true,
            vec![],
            Box::new(move |j| j[2][8] == 0.0 && near(j[2][6], -1.0 / tau) && j[0][6] == 0.0 && j[0][8] == 0.0 && j[0][4] == 1.0),
        ),
        (
            "rolling at 30 m/s, the tread 10 % short of its limit",
            wheel(rolling, [0.9 * cap_r, 0.2 * unit_fast], [fast, 0.3]),
            true,
            vec![],
            // The deflection closes on its limit (not the slip); the force is still the spring's.
            Box::new(move |j| j[2][8] == 0.0 && near(j[2][6], -1.0 / tau) && j[0][6] < -0.5 * kx && j[0][4] != 0.0),
        ),
        (
            "unstrained and held: the slip inside the bound",
            wheel(braked, [0.0, 0.0], [0.01, 0.005]),
            true,
            vec![],
            Box::new(|j| j[2][8] == 1.0 && j[2][6] == 0.0 && j[3][9] == 1.0),
        ),
        (
            "unstrained at touchdown, 30 m/s forward: sliding from the first instant",
            wheel(rolling, [0.0, 0.0], [fast, 2.0]),
            true,
            vec![(6, 1.0)],
            // One-sided in the deflection: the side it is moving into.
            Box::new(move |j| j[2][8] == 0.0 && near(j[2][6], -1.0 / tau) && near(j[2][4], 1.0 / (kx * tau))),
        ),
        (
            "unstrained at touchdown, 30 m/s backwards",
            wheel(rolling, [0.0, 0.0], [-fast, -2.0]),
            true,
            vec![(6, -1.0)],
            Box::new(move |j| j[2][8] == 0.0 && near(j[2][6], -1.0 / tau) && near(j[2][4], -1.0 / (kx * tau))),
        ),
        (
            "yawed rolling at 30 m/s, the side force below its ceiling",
            wheel(rolling, [1.02 * cap_r, 0.4 * unit_fast], [fast, 0.5]),
            true,
            vec![],
            Box::new(|j| j[1][7] < 0.0 && j[3][9] == 1.0 && j[3][7] < 0.0),
        ),
        (
            "yawed rolling at 5 m/s (the reach is the relaxation length)",
            wheel(rolling, [1.02 * cap_r, -0.4 * unit], [5.0, -0.2]),
            true,
            vec![],
            Box::new(|j| j[1][7] < 0.0 && j[3][9] == 1.0 && j[3][2] != 0.0),
        ),
        (
            "skidding sideways at 30 m/s: the side force at its ceiling",
            wheel(rolling, [1.02 * cap_r, 1.7 * unit_fast], [fast, 20.0]),
            true,
            vec![],
            // The force is the side limit: it does not change with the deflection or the slip.
            Box::new(|j| j[1][7] == 0.0 && j[1][9] == 0.0 && j[1][5] == -1.0 && j[3][9] == 0.0),
        ),
        (
            "skidding the other way",
            wheel(rolling, [1.02 * cap_r, -1.7 * unit_fast], [fast, -20.0]),
            true,
            vec![],
            Box::new(|j| j[1][7] == 0.0 && j[1][9] == 0.0 && j[1][5] == 1.0 && j[3][9] == 0.0),
        ),
        (
            "tail skid, held",
            tail([0.4 * cap_s, -0.4 * cap_s], [0.002, -0.001]),
            false,
            vec![],
            Box::new(move |j| j[2][8] == 1.0 && j[3][9] == 1.0 && near(j[0][6], -skid) && near(j[1][7], -skid)),
        ),
        (
            "tail skid, dragging",
            tail([1.05 * cap_s, -1.05 * cap_s], [20.0, -3.0]),
            false,
            vec![],
            Box::new(|j| j[2][8] == 0.0 && j[3][9] == 0.0 && j[0][6] == 0.0 && j[1][7] == 0.0 && j[0][4] == -1.0 && j[1][5] == 1.0),
        ),
        (
            "wheel off the ground: the deflection released",
            {
                let mut x = wheel(rolling, [0.3 * cap_r, -0.2 * unit], [fast, 0.5]);
                x[3] = -10.0;
                x
            },
            true,
            vec![],
            Box::new(move |j| {
                (0..10).all(|k| j[0][k] == 0.0 && j[1][k] == 0.0)
                    && near(j[2][6], -1.0 / tau)
                    && near(j[3][7], -1.0 / tau)
                    && j[2][8] == 0.0
            }),
        ),
    ];
    let mut worst: f64 = 0.0;
    let mut bad = 0;
    for (label, x, tyre, sided, shows) in cases {
        let (values, jac) = dual(&x, tyre);
        assert_eq!(
            values.iter().map(|v| v.to_bits()).collect::<Vec<_>>(),
            value(&x, tyre).iter().map(|v| v.to_bits()).collect::<Vec<_>>(),
            "{label}: values"
        );
        // Half steps: a millionth of each spring, load and limit; ten nanometres of deflection (every case is at
        // least 2 % of the smallest limit, 12 micrometres, from a switch); a micrometre a second of slip.
        let mut h: [f64; 10] = core::array::from_fn(|k| 1e-6 * x[k].abs().max(1.0));
        (h[6], h[7], h[8], h[9]) = (1e-8, 1e-8, 1e-6, 1e-6);
        let (w, failures) = small(label, &x, &h, &sided, &|x| value(x, tyre), &jac, &outputs, &names);
        println!(
            "GRIP | {label} | F {:+.1} N, {:+.1} N; dz/dt {:+.4} m/s, {:+.4} m/s | d F_along / d z_along {:+.4e}, / d slip {:+.4e}, / d limit {:+.3} | d dz_along/dt / d slip {:+.3}, / d z_along {:+.3} | d F_across / d z_across {:+.4e} | worst {w:.1e} | failures {failures}",
            values[0], values[1], values[2], values[3], jac[0][6], jac[0][8], jac[0][4], jac[2][8], jac[2][6], jac[1][7]
        );
        assert!(shows(&jac), "{label}: the derivative is not the branch's");
        worst = worst.max(w);
        bad += failures;
    }
    println!("GRIP | worst relative disagreement over every branch {worst:.1e}; the springs with load {spring_worst:.1e}");
    assert_eq!(bad, 0);
}

/// The rows the force model is checked on at the ground: the six accelerations and the crankshaft's
/// (`grad::rates`), then the eight rates of the treads' deflections.
const GROUND_ROWS: usize = 15;
fn ground_row_name(i: usize) -> String {
    match i {
        0..=5 => format!("{}'", linear::NAMES[i].0),
        6 => "engine_speed'".to_string(),
        _ => format!("{}'", grad::STATE_NAMES[16 + i - 7]),
    }
}

fn ground_rows<T: Scalar>(
    veh: &C172,
    env: &Earth,
    state: &State,
    dt: Dt,
    m: &Motion<T>,
    st: &[T; c172::STORES],
    cmd: &Command<T>,
    p: &Params<T>,
) -> [T; GROUND_ROWS]
where
    Earth: simcore::env::Env<T>,
{
    let tick = state.body.tick;
    let r = grad::rates(veh, env, tick, dt, m, st, cmd, Some(p));
    let e = veh.evaluate_with(Time::at(tick, dt, 0.0), m, st, cmd, env, Some(p));
    core::array::from_fn(|i| match i {
        0..=5 => r[i],
        6 => r[12],
        _ => e.flow[c172::DEFLECTION + i - 7],
    })
}

/// The force model's values and its exact Jacobian at a state: `GROUND_ROWS` by `N`.
fn ground_model<'a>(
    veh: &'a C172,
    env: &'a Earth,
    state: &State,
    u: &Inputs,
    dt: Dt,
) -> ([f64; N], impl Fn(&[f64; N]) -> [f64; GROUND_ROWS] + 'a, Vec<[f64; N]>) {
    let z0 = join(state, u, &Params::NOMINAL);
    let (state, u) = (*state, *u);
    let f = move |z: &[f64; N]| -> [f64; GROUND_ROWS] {
        let (x, ua, pa) = split(z);
        let (m, st) = grad::unpack(&x);
        let cmd = Command { inputs: Inputs::from_array(ua, u.magnetos, u.fuel_selector), discrete: state.discrete };
        ground_rows(veh, env, &state, dt, &m, &st, &cmd, &Params::from_array(pa))
    };
    let zd: [Dual<N>; N] = core::array::from_fn(|i| Dual::variable(z0[i], i));
    let (m, st) = grad::unpack::<Dual<N>>(&core::array::from_fn(|i| zd[i]));
    let cmd =
        Command { inputs: Inputs::from_array(core::array::from_fn(|j| zd[NX + j]), u.magnetos, u.fuel_selector), discrete: state.discrete };
    let out = ground_rows(veh, env, &state, dt, &m, &st, &cmd, &Params::from_array(core::array::from_fn(|j| zd[NX + NU + j])));
    assert_eq!(out.map(|o| o.v.to_bits()), f(&z0).map(f64::to_bits), "the dual run's values are the plain one's");
    (z0, f, out.iter().map(|o| o.d).collect())
}

/// The half steps for the force model on the ground. Steps a thousand times the position's rounding where the tyres
/// see them: a contact point moves by the step (position), by the step times its arm (quaternion), or with the
/// centre of mass (fuel, cg_x); and small enough that a tread 5 % from its limit stays on its side.
fn force_steps() -> [f64; N] {
    let mut h = [1e-5; N];
    h[0..3].fill(1e-4);
    h[3..6].fill(1e-4);
    h[6..10].fill(1e-5);
    h[10..13].fill(1e-5);
    h[13] = 1e-3;
    h[14..16].fill(1.0);
    h[16..NX].fill(TYRE_STEP);
    h[NX + NU + 1] = 1e-4;
    h
}

/// The tyres' derivative, on the force model itself (the accelerations and the deflections' rates at one instant),
/// where a difference is not limited by the position's rounding inside a tick: the state, the controls and the
/// parameters against central differences, with the vehicle held by static friction and with its treads on each
/// side of their limits.
#[test]
fn on_the_ground_the_force_model_matches_differences() {
    let mut bad = 0;
    for (label, s, by) in ground_cases() {
        let (veh, env, state, u, _) = parts(&s);
        let (state, dt) = (treads(&state, by), s.dt());
        let cmd = Command { inputs: u, discrete: state.discrete };
        assert_eq!(veh.evaluate(Time::at(state.body.tick, dt, 0.0), &state.body.motion, &state.body.stores, &cmd, env).contacts, 3);
        let (z0, f, jac) = ground_model(veh, env, &state, &u, dt);
        let h = force_steps();
        let mut worst = (0.0, String::new());
        let mut failures = 0;
        for j in 0..N {
            let d = |h: f64| -> [f64; GROUND_ROWS] {
                let (mut hi, mut lo) = (z0, z0);
                hi[j] += h;
                lo[j] -= h;
                let (a, b) = (f(&hi), f(&lo));
                core::array::from_fn(|i| (a[i] - b[i]) / (2.0 * h))
            };
            let (one, two) = (d(h[j]), d(2.0 * h[j]));
            for i in 0..GROUND_ROWS {
                let exact = jac[i][j];
                let error = (exact - one[i]).abs();
                // The tyres' forces round with the contact point's position: stiffness 1e5 N/m times 1 nm, over h
                // (a deflection's own step moves no position).
                let floor = if (16..NX).contains(&j) { 1e-10 } else { 1e-6 };
                let allowed = 4.0 * (two[i] - one[i]).abs() + 1e-4 * exact.abs() + floor / h[j];
                let size = exact.abs().max(one[i].abs());
                if size > 1e-2 / h[j] * 1e-4 && error / size > worst.0 {
                    worst = (error / size, format!("d {} / d {}: {exact:+.6e} against {:+.6e}", ground_row_name(i), name(j), one[i]));
                }
                if error > allowed {
                    failures += 1;
                    println!(
                        "FAIL | {label} | d {} / d {} | dual {exact:+.9e} | central {:+.9e}, {:+.9e} at twice the step | allowed {allowed:.1e}",
                        ground_row_name(i),
                        name(j),
                        one[i],
                        two[i]
                    );
                }
            }
        }
        // Which side each wheel is on, read from the derivative: a stuck tread's deflection follows the slip (its
        // rate changes one for one with the velocity along the wheel), a sliding one's does not.
        let ahead = state.body.motion.att.apply(simkernel::frames::v(1.0, 0.0, 0.0));
        let follows: Vec<f64> =
            (0..3).map(|leg| (0..3).map(|k| jac[7 + 2 * leg][3 + k] * [ahead.x, ahead.y, ahead.z][k]).sum::<f64>()).collect();
        let springs: Vec<f64> = (0..3).map(|leg| jac[0][16 + 2 * leg]).collect();
        println!(
            "GROUND | {label} | force model, {GROUND_ROWS} rates by {N} columns: worst relative disagreement {:.1e} ({}) | failures {failures} | d dz_along/dt / d speed along the wheel, nose left right: {:.3} {:.3} {:.3} | d u' / d z_along: {:+.1} {:+.1} {:+.1}",
            worst.0, worst.1, follows[0], follows[1], follows[2], springs[0], springs[1], springs[2]
        );
        if label.starts_with("held") {
            assert!(follows.iter().all(|f| (*f - 1.0).abs() < 0.01), "{label}: every tread stuck");
            assert!(springs.iter().all(|k| *k < -1.0), "{label}: every tread a spring");
        } else {
            // Rolling: no tread's deflection follows the slip. Past the limit the force does not see the deflection.
            assert!(follows.iter().all(|f| f.abs() < 0.1), "{label}: no tread follows the slip");
            assert!(springs.iter().all(|k| if by > 1.0 { *k == 0.0 } else { *k < -1.0 }), "{label}: the side of the limit");
        }
        bad += failures;
    }
    assert_eq!(bad, 0);
}

/// The corner itself. In a ground roll each tread sits at its limit, so a difference in anything that moves the
/// deflection or the limit crosses from sliding to stuck on one side. Here: the natural state six seconds into the
/// roll and one second into braking, differenced in each wheel's deflection on each side. The two sides disagree
/// (by the tread's whole stiffness) and the dual number is one of them: the side the value is on.
#[test]
fn a_rolling_tread_is_on_the_corner_between_stick_and_slide() {
    for (label, s) in [("ground roll, full throttle, six seconds in", rolling()), ("braking at 60 %, one second in", braking())] {
        let (veh, env, state, u, _) = parts(&s);
        let (z0, f, jac) = ground_model(veh, env, &state, &u, s.dt());
        for leg in 0..3 {
            let j = 16 + 2 * leg;
            // A step of 2 % of the deflection, outward (past the limit) and inward: well beyond the gap the tread
            // keeps from its limit.
            let h = 0.02 * z0[j];
            let (mut out, mut inn) = (z0, z0);
            out[j] += h;
            inn[j] -= h;
            let (f0, a, b) = (f(&z0), f(&out), f(&inn));
            // d u' / d z_along: the tread's stiffness over the mass on the inside, nothing past the limit.
            let (past, inside, exact) = ((a[0] - f0[0]) / h, (f0[0] - b[0]) / h, jac[0][j]);
            let close = |x: f64| (exact - x).abs() <= 1e-3 * past.abs().max(inside.abs());
            let side = if close(past) {
                "past the limit (sliding)"
            } else if close(inside) {
                "inside the limit (the spring)"
            } else {
                "neither"
            };
            println!(
                "CORNER | {label} | {} = {:.6} mm | d u' / d z: dual {exact:+.4}, difference inside {inside:+.4}, past {past:+.4}, central {:+.4} | the dual number is the side {side}",
                grad::STATE_NAMES[j],
                1e3 * z0[j],
                0.5 * (past + inside)
            );
            assert!(side != "neither", "{label}: the dual number is neither side's derivative");
            assert!((past - inside).abs() > 10.0, "{label}: the two sides differ by the tread's stiffness over the mass");
        }
    }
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

// ---- rollouts through ground contact --------------------------------------------------------------------------------

/// A rollout of `steps` ticks with the controls held, its Jacobian by dual numbers and the comparison with
/// differences of the same rollout (the discrete state of the unperturbed flight, as the derivative holds it).
/// Also the ticks at which the number of wheels on the ground changes.
fn ground_rollout(
    label: &str,
    s: &Session,
    state: State,
    u: Inputs,
    lever: FlapLever,
    steps: usize,
) -> (Jacobian, Report, Vec<(usize, u32)>) {
    let (veh, env, _, _, _) = parts(s);
    let (dt, p) = (s.dt(), Params::NOMINAL);
    let jac = grad::rollout_jacobian(veh, env, &state, Schedule::Held { inputs: &u, lever, steps }, &p, dt).unwrap();
    let at = |_: usize, ua: &[f64; NU]| Inputs::from_array(*ua, u.magnetos, u.fuel_selector);
    let mut flight = vec![state];
    let mut contacts: Vec<(usize, u32)> = Vec::new();
    for k in 0..=steps {
        let now = &flight[k];
        let cmd = Command { inputs: u, discrete: now.discrete };
        let n = veh.evaluate(Time::at(now.body.tick, dt, 0.0), &now.body.motion, &now.body.stores, &cmd, env).contacts;
        if contacts.last().is_none_or(|(_, last)| *last != n) {
            contacts.push((k, n));
        }
        if k < steps {
            flight.push(c172::step_with(veh, env, now, &u, lever, Some(&p), dt).unwrap());
        }
    }
    assert_eq!(jac.next, flight[steps], "{label}: the rollout's values are the flight's");
    assert_eq!(jac.next.status, simcore::sim::Status::Flying, "{label}: the flight ended");
    let z = join(&state, &u, &p);
    let r =
        compare_at(label, &flat(&jac), &z, &ground_steps(), &|z| rollout_values(veh, env, &state, &at, lever, dt, Some(&flight), steps, z));
    (jac, r, contacts)
}

/// Rollouts on the ground: held by static friction, through a touchdown, and braking.
///
/// None of the three is a smooth function of its start in the neighbourhood a difference samples. Rolling or
/// braking, each tread is on the corner between stick and slide for the whole of its time on the ground (the
/// module's notes). Held on the brakes the mains are stuck and far from their limit, but the nosewheel, which has
/// only its rolling resistance to hold it, stands near its limit, and every standing wheel is on a second corner:
/// its rolling speed is zero and the relaxation's decay takes the speed's magnitude (`grip`: `along.abs()`). A
/// perturbed rollout crosses these at one tick or another, differently at each step size.
///
/// So the comparison here is by what the difference itself resolves. Each entry's difference is taken at three
/// step sizes and its error estimated from their spread (as everywhere in this file). On the ground that estimate
/// is under a thousandth of the entry for an eighth to a quarter of the entries (three quarters in the air). The
/// test prints, for each of three levels (a thousandth, a hundredth, a tenth), how many entries the difference
/// resolves that well and the largest disagreement with the dual number among them, and requires the dual number
/// within twice the level. What that establishes: the rollout's derivative through a touchdown and through
/// braking is right wherever a difference can see it. What it cannot establish is the rest of the entries to
/// better than the difference's own scatter, nor which side of a corner the derivative is on; that is checked on
/// the force model and the single step, off the corner on each side (above), and by the chain rule here (the
/// whole rollout's Jacobian is the product of its two halves' to rounding, across the touchdown).
#[test]
fn rollouts_on_the_ground() {
    const STEPS: usize = 120;
    // Held on the brakes at full throttle.
    let s = held_on_the_brakes();
    let (_, _, state, u, lever) = parts(&s);
    let name = format!("held on the brakes, full throttle, {STEPS} ticks");
    let (_, r, contacts) = ground_rollout(&name, &s, state, u, lever, STEPS);
    print_ground(&name, &r, &contacts);
    assert_eq!(contacts, vec![(0, 3)]);
    let held = r.levels;

    // A touchdown: half a metre above its wheels at 27 m/s with the throttle closed, two seconds.
    let rest = C172::build().unwrap().rest_height;
    let s = open(Spawn::Airborne { height: rest + 0.5, speed: 27.0 }, &[]);
    let (veh, env, state, u, lever) = parts(&s);
    let name = format!("touchdown from 0.5 m at 27 m/s, throttle closed, {} ticks", 2 * STEPS);
    let (whole, r, contacts) = ground_rollout(&name, &s, state, u, lever, 2 * STEPS);
    print_ground(&name, &r, &contacts);
    assert!(contacts.first() == Some(&(0, 0)) && contacts.last().is_some_and(|(_, n)| *n == 3), "{name}: from the air onto three wheels");
    let touchdown = r.levels;
    // The chain rule across the touchdown: the first second's Jacobian, then the second second's from where it ended.
    let (dt, p) = (s.dt(), Params::NOMINAL);
    let first = grad::rollout_jacobian(veh, env, &state, Schedule::Held { inputs: &u, lever, steps: STEPS }, &p, dt).unwrap();
    let second = grad::rollout_jacobian(veh, env, &first.next, Schedule::Held { inputs: &u, lever, steps: STEPS }, &p, dt).unwrap();
    assert_eq!(second.next, whole.next);
    let mut chain: f64 = 0.0;
    for i in 0..NX {
        let scale = flat(&whole)[i].iter().fold(0.0_f64, |m, x| m.max(x.abs()));
        for j in 0..N {
            let through: f64 = (0..NX).map(|k| second.dx[i][k] * flat(&first)[k][j]).sum::<f64>()
                + if j >= NX + NU {
                    second.dp[i][j - NX - NU]
                } else if j >= NX {
                    second.du[i][j - NX]
                } else {
                    0.0
                };
            if scale > 0.0 {
                chain = chain.max((through - flat(&whole)[i][j]).abs() / scale);
            }
        }
    }
    println!("ROLLOUT | {name} | the whole Jacobian against the product of its two halves': {chain:.1e} of a row's largest entry");
    assert!(chain < 1e-9, "{name}: the chain rule across the touchdown, {chain}");

    // Braking: six seconds into the take-off roll, the throttle closed and both brakes at 60 % for a second.
    let s = rolling();
    let (_, env, state, mut u, lever) = parts(&s);
    (u.throttle, u.brake_left, u.brake_right) = (0.0, 0.6, 0.6);
    let name = format!("ground roll with the brakes at 60 %, {STEPS} ticks");
    let (jac, r, contacts) = ground_rollout(&name, &s, state, u, lever, STEPS);
    print_ground(&name, &r, &contacts);
    assert_eq!(contacts, vec![(0, 3)]);
    let braking = r.levels;
    // The brakes slow it: the derivative of the speed along the runway with each brake, against the deceleration
    // the friction coefficient gives.
    let (v0, v1) = (state.body.motion.vel, jac.next.body.motion.vel);
    let along = (v0 - env_velocity(env, &state, dt)).unit().unwrap();
    let slowed: f64 = (0..3).map(|k| [along.x, along.y, along.z][k] * (jac.du[3 + k][5] + jac.du[3 + k][6])).sum();
    println!(
        "ROLLOUT | {name} | {:.2} m/s to {:.2} m/s | d speed / d both brakes {slowed:+.3} m/s per unit of brake",
        (v0 - env_velocity(env, &state, dt)).norm(),
        (v1 - env_velocity(env, &jac.next, dt)).norm()
    );
    assert!(slowed < -2.0 && slowed > -6.0, "{name}: a second of braking, d speed / d brake {slowed}");
    // The bound: wherever a difference resolves an entry to a level, the dual number is within twice that level.
    for (what, levels) in [("held on the brakes", held), ("touchdown", touchdown), ("braking", braking)] {
        for (k, level) in LEVELS.iter().enumerate() {
            assert!(levels[k].1 < 2.0 * level, "{what}: an entry the difference resolves to {level} is off by {:.2e}", levels[k].1);
        }
    }
    let _ = veh;
}

/// The velocity of the ground under a state (the Earth turning), to take a ground speed.
fn env_velocity(env: &Earth, state: &State, dt: Dt) -> simkernel::frames::V<simkernel::frames::Inertial> {
    use simcore::env::Env;
    env.locate(Time::at(state.body.tick, dt, 0.0), state.body.motion.pos).frame_velocity
}

fn print_ground(name: &str, r: &Report, contacts: &[(usize, u32)]) {
    let inside: usize = r.resolved.iter().map(|x| x.1).sum();
    let l = &r.levels;
    println!(
        "ROLLOUT | {name} | wheels on the ground by tick {contacts:?} | entries not zero {} | the difference resolves {} of them to a thousandth, and the dual number is within {:.1e} of those; {} to a hundredth, within {:.1e}; {} to a tenth, within {:.1e} | outside the difference's own error: {}",
        inside + r.misses.len(),
        l[0].0,
        l[0].1,
        l[1].0,
        l[1].1,
        l[2].0,
        l[2].1,
        r.misses.len()
    );
    let mut lines: Vec<&String> = r.kinks.iter().chain(r.failures.iter()).collect();
    lines.truncate(8);
    for l in lines {
        println!("ROLLOUT |   outside: {l}");
    }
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
        // The blade stalled along its whole length (the plateau), and far past it (Viterna's curves, lift reversed).
        ("full throttle at 10 m/s, 2,340 rpm (the blade on its plateau)", [245.0, 10.0, 1.225, 340.0]),
        ("turned slowly by the air, 200 rpm at 33 m/s (stalled from behind the zero-lift line)", [21.0, 33.0, 1.1, 335.0]),
        ("stopped engine turned by the air, 60 rpm at 45 m/s (deep stall)", [6.3, 45.0, 1.1, 335.0]),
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

/// The blade section in each of its ranges and on each side of its switches (`propeller::section`): attached, the
/// plateau past the stall, the deep stall on Viterna's curves, flow from behind, both sides of the zero-lift
/// line, and the Mach number inside and outside the range the maximum lift falls over.
#[test]
fn the_blade_section_matches_differences_through_the_stall() {
    use simcore::c172::propeller::{section, CL_MAX_MACH, CL_MAX_MACH_AT, PLATEAU, SECTION_CL_MAX};
    let a0 = -4.0_f64.to_radians();
    // The stall angle from the zero-lift line at a Mach number, as `section` has it.
    let stall =
        |m: f64| (SECTION_CL_MAX - CL_MAX_MACH * (m.clamp(0.2, 0.65) - CL_MAX_MACH_AT)) / (5.7 / (1.0 - m.min(0.75).powi(2)).sqrt());
    let value = |x: &[f64]| {
        let (cl, cd) = section(x[0], x[1]);
        vec![cl, cd]
    };
    let mut worst: f64 = 0.0;
    let mut bad = 0;
    let mut ranges = [0; 3];
    for m in [0.1, 0.3, 0.5, 0.62, 0.7, 0.8] {
        let s = stall(m);
        // Angles from the zero-lift line: attached, the knee, the plateau, deep stall, broadside, from behind.
        let points = [
            ("attached", 0.4 * s),
            ("at the stall", s),
            ("on the plateau", s + 0.5 * PLATEAU),
            ("near the end of the plateau", s + 0.97 * PLATEAU),
            ("deep stall", s + PLATEAU + 0.2),
            ("broadside", 1.5),
            ("from behind", 2.6),
        ];
        for (what, x) in points {
            for sign in [1.0, -1.0] {
                let rel = sign * x;
                let at = [a0 + rel, m];
                let d = section(Dual::<2>::variable(at[0], 0), Dual::<2>::variable(at[1], 1));
                let plain = section(at[0], at[1]);
                assert_eq!((d.0.v.to_bits(), d.1.v.to_bits()), (plain.0.to_bits(), plain.1.to_bits()), "{what}: values");
                let jac = vec![d.0.d.to_vec(), d.1.d.to_vec()];
                let label = format!("section, Mach {m}, {what}, {:+.1} deg from zero lift", rel.to_degrees());
                let (w, failures) = small(&label, &at, &[1e-6, 1e-6], &[], &value, &jac, &["cl", "cd"], &["angle", "Mach"]);
                worst = worst.max(w);
                bad += failures;
                // The range by the angle; its marks in the derivative.
                let past = x - s;
                let range = if x > 0.5 * core::f64::consts::PI || past > PLATEAU { 2 } else { (past > 0.0) as usize };
                ranges[range] += 1;
                if sign > 0.0 && m == 0.3 {
                    println!(
                        "SECTION | Mach {m} | {what:<27} | {:+6.1} deg | cl {:+.4} cd {:.4} | d cl / d angle {:+.4}, d cd / d angle {:+.4} | d cl / d Mach {:+.4} | worst {w:.1e}",
                        rel.to_degrees(),
                        plain.0,
                        plain.1,
                        jac[0][0],
                        jac[1][0],
                        jac[0][1]
                    );
                }
                match what {
                    // The lift line: its slope, a little under it from the rounding.
                    "attached" => assert!(jac[0][0] > 5.0 && jac[0][0] < 9.0, "{label}"),
                    // The plateau holds its lift (the slope with angle is gone) while the drag climbs.
                    "on the plateau" => assert!(jac[0][0].abs() < 0.05 && sign * jac[1][0] > 0.3, "{label}: {jac:?}"),
                    // Past the plateau the lift falls with the angle.
                    "deep stall" => assert!(jac[0][0] < -0.1, "{label}: {jac:?}"),
                    _ => {}
                }
                // The maximum lift falls with Mach between 0.2 and 0.65 and is held outside.
                if what == "on the plateau" {
                    let falls = (0.2..0.65).contains(&m);
                    assert_eq!(sign * jac[0][1] < -1.0, falls, "{label}: d cl / d Mach {}", jac[0][1]);
                }
            }
        }
        // The join of the plateau and the deep stall: no step in value (the slope has one).
        let join = a0 + s + PLATEAU;
        let (below, above) = (section(join - 1e-9, m), section(join + 1e-9, m));
        assert!((below.0 - above.0).abs() < 1e-7 && (below.1 - above.1).abs() < 1e-7, "Mach {m}: a step at the deep stall");
    }
    // Exactly on the zero-lift line the derivative is the lift line's slope, not `abs`'s zero.
    let on = section(Dual::<1>::variable(a0, 0), Dual::<1>::constant(0.3));
    println!("SECTION | on the zero-lift line: cl {:+.1e}, d cl / d angle {:+.4}, d cd / d angle {:+.1e}", on.0.v, on.0.d[0], on.1.d[0]);
    assert!(on.0.v == 0.0 && on.0.d[0] > 5.0 && on.1.d[0].abs() < 1e-6);
    println!(
        "SECTION | worst relative disagreement {worst:.1e} over {} attached, {} plateau and {} deep-stall or reversed points | failures {bad}",
        ranges[0], ranges[1], ranges[2]
    );
    assert_eq!(bad, 0);
}

/// The whole propeller (`Propeller::evaluate`: every station's induction by the implicit-function theorem, then the
/// blade forces around the disc) with its blade attached, stalled along its length, and in deep stall: thrust,
/// torque, the in-plane force and the hub moment against differences in the speed, the air and the hub's velocity.
#[test]
fn the_propeller_matches_differences_with_its_blade_stalled() {
    use simcore::c172::propeller::{section, PLATEAU};
    use simkernel::frames::v;
    let veh = C172::build().unwrap();
    let prop = &veh.propeller;
    let names = ["speed", "density", "speed of sound", "u", "v", "w"];
    let outputs = ["thrust", "torque", "normal_y", "normal_z", "moment_y", "moment_z"];
    let value = |x: &[f64]| {
        let o = prop.evaluate(x[0], x[1], x[2], v(x[3], x[4], x[5]));
        vec![o.thrust, o.torque, o.normal.y, o.normal.z, o.moment.y, o.moment.z]
    };
    let mut worst: f64 = 0.0;
    let mut bad = 0;
    for (label, x) in [
        ("cruise, 2,400 rpm at 50 m/s with the hub at incidence", [251.0, 1.1, 335.0, 50.0, 1.5, 3.0]),
        ("static, full throttle, 2,336 rpm, a 3 m/s crosswind", [244.6, 1.225, 340.0, 0.0, 3.0, 0.5]),
        ("take-off roll, 2,400 rpm at 15 m/s", [251.0, 1.225, 340.0, 15.0, 0.5, 1.0]),
        ("climb, 2,500 rpm at 39 m/s, nose high", [262.0, 1.15, 338.0, 38.0, 0.8, 6.0]),
        ("turned slowly by the air, 200 rpm at 33 m/s (stalled from behind the zero-lift line)", [21.0, 1.1, 335.0, 33.0, 1.0, 2.0]),
        ("stopped engine turned by the air, 60 rpm at 45 m/s", [6.3, 1.1, 335.0, 45.0, -1.0, 2.5]),
    ] {
        let d: [Dual<6>; 6] = core::array::from_fn(|k| Dual::variable(x[k], k));
        let o = prop.evaluate(d[0], d[1], d[2], v(d[3], d[4], d[5]));
        let out = [o.thrust, o.torque, o.normal.y, o.normal.z, o.moment.y, o.moment.z];
        assert_eq!(out.map(|o| o.v.to_bits()).to_vec(), value(&x).iter().map(|v| v.to_bits()).collect::<Vec<_>>(), "{label}: values");
        let jac: Vec<Vec<f64>> = out.iter().map(|o| o.d.to_vec()).collect();
        // Where each station's blade is at the converged induction: how far past its stall, in units of the plateau.
        let mut stations = [0; 3];
        for i in 0..simcore::c172::propeller::STATIONS {
            let st = prop.station(i);
            let s = st.induction(x[0], x[3], x[1], x[2], [0.0, 0.0]);
            let (va, vt) = (x[3] + s.vi, x[0] * st.r * (1.0 - s.ap));
            let (alpha, mach) = (st.beta - va.atan2(vt), (va * va + vt * vt).sqrt() / x[2]);
            // Stalled when the lift has left the line by more than the rounding's 6 %; deep when past the plateau.
            let (cl, _) = section(alpha, mach);
            let line = 5.7 / (1.0 - mach.min(0.75).powi(2)).sqrt() * (alpha + 4.0_f64.to_radians());
            let from_zero = (alpha + 4.0_f64.to_radians()).abs();
            let deep = from_zero > 1.3 / 5.7 + PLATEAU + 0.1;
            stations[if deep { 2 } else { ((cl - line).abs() > 0.1 * line.abs()) as usize }] += 1;
        }
        // The differences: the induction converges to 1e-12 m/s, so a difference of the forces is good to about
        // 1e-9 of them over the step.
        let h = [1e-3, 1e-6, 1e-2, 1e-3, 1e-3, 1e-3];
        let (w, failures) = small(label, &x, &h, &[], &value, &jac, &outputs, &names);
        println!(
            "PROPELLER | {label} | thrust {:+.1} N, torque {:+.2} N m | stations attached {}, stalled {}, deep {} | d thrust / d speed {:+.4e}, / d u {:+.4e} | d torque / d speed {:+.4e} | worst {w:.1e} | failures {failures}",
            out[0].v, out[1].v, stations[0], stations[1], stations[2], jac[0][0], jac[0][3], jac[1][0]
        );
        if label.starts_with("static") {
            assert!(stations[1] + stations[2] >= 2, "{label}: stations of the blade are stalled");
        }
        if label.starts_with("stopped") {
            assert!(stations[2] >= 4, "{label}: the blade is in deep stall");
        }
        worst = worst.max(w);
        bad += failures;
    }
    println!("PROPELLER | worst relative disagreement {worst:.1e}");
    assert_eq!(bad, 0);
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
        ("level, 56 kt, 2,000 ft (slow flight)", 600.0, Condition::level(29.0)),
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
/// Returns the session's fingerprint (body, stores and discrete state) and the body's alone.
fn bench(scenario: &[&str]) -> (u64, u64) {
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
    let body = simkernel::step::fingerprint_with(&session.c172_state().unwrap().body, core::iter::empty());
    (session.fingerprint(), body)
}

#[test]
fn the_f64_step_is_the_recorded_one() {
    // Main 806b850: 6ce8c75ee466d9f1 and 9b99bb20b128732e in full. The full fingerprints moved when the systems'
    // state (powerplant, panel, electrical, fuel) joined them (bodies 0ceaaf9d195646a5 / d4b839f3dcd804da, main's to
    // the bit). The bodies moved when the engine was re-anchored to Lycoming's full-rich rating (60297-30 fig. 3-5),
    // its air flow given the sqrt(T) volumetric term and its full-rich mixture fitted to the 172P cruise table. The
    // full ones moved again (bodies unchanged) when the flight instruments', the brakes' and the autopilot's state
    // joined them, and the heading indicator started set to magnetic. Both moved at the integration merge of
    // fd-frontier (96d029f: its aerodynamics, bodies fbcdc6443b8dc1b2 / 7be9595122427a27 on its own engine) with this
    // branch's engine refit: neither side's bodies survive the other's model, as expected. The full ones moved again
    // (bodies unchanged) when the radios' state (the DME, the ADF needle, IDENT), the DME's panel items and a heat for
    // every breaker joined them. The convected slipstream and revised high-angle aerodynamics
    // move both the body and full-state fingerprints on the integrated systems model. Both moved again with the elevator's
    // own travel and the stalled airframe's refit (`tests/model_b.rs`), and with the stall, the jet and the inertia of the
    // 172 NASA flew (`tests/flight_172.rs`).
    let (calm, wind) = (bench(&[]), bench(&WIND));
    let got = [calm.1, wind.1, calm.0, wind.0].map(|h| format!("{h:016x}"));
    assert_eq!(got, ["38d5c1243607e1c8", "ecaa9a72b106ec84", "dc998df478dfce8b", "2cbe6f760e7d20af"]);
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
        "COST | one step: {plain:.0} us in f64 | {one:.0} us with one directional derivative (jvp), {:.1}x | {full:.0} us with the whole {NX} x {N} Jacobian in one pass, {:.1}x ({} steps by central differences: {:.0} us)",
        one / plain,
        full / plain,
        2 * N,
        (2 * N) as f64 * plain
    );
}
