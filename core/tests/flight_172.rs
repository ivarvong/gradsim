//! The model against NASA's own flights of a Cessna 172, a 172K with a 150 hp engine and wing-tip booms: TP-1636 (NTRS
//! 19800016850, its "high-wing airplane") for the stalls, sideslips, trim and modes, and TP-1927 (NTRS 19820008195) for the
//! stalls with power and the spins. None of the rows marked PASS or MISS were fitted. Two more come from the full-scale tunnel (NASA
//! TN D-7149, NTRS 19730016341): what the propeller's jet does to a high-wing single's lift and directional stability.
//!
//! The figures were read by eye. NASA's rudder and elevator angles carry that airplane's own rigging, so what power or flaps
//! add is compared, not the angles themselves. Its flaps went to 40 deg; the 172P's stop at 30, and the comparison says so.
//! Run with `--nocapture` for the numbers.
#![allow(clippy::disallowed_methods)] // tests compare, they do not need bit-portability
mod common;
use common::*;
use simcore::c172::aero::{Flow, Slipstream};
use simcore::c172::linear::{self, linearize, modes, N};
use simcore::c172::scenario::Scenario;
use simcore::c172::trim::{solve, trim, Condition, Path};
use simcore::c172::{propeller, Command, ENGINE};
use simcore::controls::{Controls, FlapLever, Inputs};
use simcore::frames::{v, V};
use simcore::num::Angle;
use simcore::session::Session;
use simcore::snapshot::Provenance;
use simcore::terrain::Terrain;
use simcore::time::Time;
use simcore::world::Spawn;

const TP1636: &str = "NASA TP-1636 (NTRS 19800016850)";
const TP1927: &str = "NASA TP-1927 (NTRS 19820008195)";
const TND7149: &str = "NASA TN D-7149 (NTRS 19730016341)";
/// 950 kg with the centre of gravity at 32.5 % of the mean chord, TP-1636's stalls.
const AFT: &str = "load 170 130 120 0\nfuel 16.7 16.7";
/// 894 kg at 22.7 %, TP-1927's.
const FORWARD: &str = "load 360 0 0 0\nfuel 11.4 11.4";
/// About 29 % at a middling weight: TP-1636's trim and sideslips.
const MIDDLE: &str = "load 300 130 10 0\nfuel 11 11";
const TICK: f64 = 4.0 / 120.0;

#[derive(Clone, Copy, PartialEq, Debug)]
enum Expect {
    Pass,
    Miss,
    Calibration,
}

/// Print the line and check the outcome is the one declared.
#[allow(clippy::too_many_arguments)] // one row of the table, every column named
#[track_caller] // the row names the line that declared it (scripts/validation.mjs links it)
fn check(item: &str, published: f64, modelled: f64, tolerance: f64, relative: bool, expect: Expect, unit: &str, source: &str) {
    let error = if relative { (modelled - published).abs() / published.abs() } else { (modelled - published).abs() };
    let pass = error <= tolerance;
    let tol = if relative { format!("{:.0} %", tolerance * 100.0) } else { format!("{tolerance} {unit}") };
    let word = match (expect, pass) {
        (Expect::Calibration, true) => "CALIBRATION",
        (Expect::Calibration, false) => "CALIBRATION (off)",
        (_, true) => "PASS",
        (_, false) => "MISS",
    };
    let at = std::panic::Location::caller();
    println!(
        "VALIDATION | {item} | {published:.4} {unit} | {modelled:.4} {unit} | {tol} | {word} | {source} | @ {}:{}",
        at.file(),
        at.line()
    );
    match expect {
        Expect::Pass | Expect::Calibration => assert!(pass, "{item}: modelled {modelled} against {published} beyond {tol}"),
        Expect::Miss => assert!(!pass, "{item} now passes: update the README table and declare it a pass"),
    }
}

/// Airborne over First Flight Airport, standard day, `height_ft` above the ground.
fn session(loading: &str, height_ft: f64, knots: f64) -> Session {
    let how = Spawn::airborne(height_ft * FT, knots * KT).unwrap();
    let (scenario, north) = (Scenario::parse(loading).unwrap(), Angle::from_degrees(0.0));
    Session::c172(Terrain::Level { elevation: 3.54 }, kffa().1.at, north, how, &scenario, HZ, Provenance::Integrated).unwrap()
}

fn with_flaps(mut u: Controls, lever: usize) -> Controls {
    u.flaps = FlapLever::ALL[lever];
    u
}

/// The wheel that puts the elevator `up` degrees trailing edge up (28 up at full back, 23 down at full forward).
fn wheel(up: f64) -> f64 {
    (-25.5 + (25.5_f64 * 25.5 + 10.0 * up).sqrt()) / 5.0
}

// ---- Stalls held ------------------------------------------------------------------------------------------------------------

struct Held {
    tape: Tape,
    /// The ticks of the least speed, the greatest angle of attack and the greatest bank.
    ticks: [u64; 3],
    least_kcas: f64,
    alpha: (f64, f64),
    bank: f64,
    roll_rate: f64,
}

/// A stall flown as NASA's pilots flew it: wings level and the ball centred while the speed bleeds off at a knot a second, then,
/// from 18 deg of angle of attack, ailerons and rudder left where they are and the elevator eased up to `up` deg and held there
/// for `seconds`. `pulled` puts the elevator there at once at 15 deg.
fn held_stall(name: &str, loading: &str, height_ft: f64, throttle: f64, up: f64, pulled: bool, seconds: f64) -> Held {
    let mut s = session(loading, height_ft, 66.0);
    let limit = wheel(up);
    let (mut lift, mut roll_sum, mut yaw_sum) = (0.1_f64, 0.0_f64, 0.0_f64);
    let mut last = s.snapshot().c172.unwrap().calibrated_airspeed / KT;
    let (mut stalling, mut free, mut held) = (false, false, None::<f64>);
    let (mut pitch, mut roll, mut yaw) = (0.0_f64, 0.0_f64, 0.0_f64);
    let scenario = Scenario::parse(loading).unwrap();
    let start = Some((height_ft * FT, 66.0 * KT));
    let tape = Tape::c172_level(&format!("c172-held-stall-{name}"), 3.54, KFFA, 0.0, start, &scenario);
    let mut out = Held { tape, ticks: [0; 3], least_kcas: f64::MAX, alpha: (f64::MAX, 0.0), bank: 0.0, roll_rate: 0.0 };
    let mut t = 0.0;
    while t < 100.0 {
        let x = s.snapshot();
        let (kcas, alpha) = (x.c172.unwrap().calibrated_airspeed / KT, x.alpha.degrees());
        let (bank, p) = (x.roll.degrees(), x.body_rate[0].to_degrees());
        let ball = -x.specific_force[1] / G;
        free |= t > 12.0 && alpha > 18.0;
        if !free {
            roll_sum = (roll_sum - bank * TICK * 0.01).clamp(-0.4, 0.4);
            roll = (roll_sum - bank * 0.03 - p * 0.01).clamp(-1.0, 1.0);
            yaw_sum = (yaw_sum + ball * TICK * 2.0).clamp(-1.0, 1.0);
            yaw = (yaw_sum + ball * 3.0).clamp(-1.0, 1.0);
        }
        if let Some(from) = held {
            pitch = limit;
            if t - from > seconds {
                break;
            }
            if alpha > out.alpha.1 {
                (out.alpha.1, out.ticks[1]) = (alpha, Tape::tick(&s));
            }
            if t - from > 1.0 {
                out.alpha.0 = out.alpha.0.min(alpha);
            }
            if bank.abs() > out.bank.abs() {
                (out.bank, out.ticks[2]) = (bank, Tape::tick(&s));
            }
            out.roll_rate = out.roll_rate.max(p.abs());
        } else {
            let error = kcas - (62.0 - (t - 8.0).max(0.0));
            lift = (lift + error * TICK * 0.012).clamp(-1.0, 1.0);
            stalling |= t > 12.0 && alpha > 14.0;
            pitch = if stalling {
                (pitch + 0.05 * TICK).min(limit)
            } else {
                let trend = (kcas - last) / TICK;
                (error * 0.04 + lift + trend * 0.3 - x.body_rate[1].to_degrees() * 0.01).clamp(-1.0, limit)
            };
            if t > 12.0 && (pitch >= limit - 1e-9 || (pulled && alpha > 15.0)) {
                held = Some(t);
            }
        }
        last = kcas;
        if kcas < out.least_kcas {
            (out.least_kcas, out.ticks[0]) = (kcas, Tape::tick(&s));
        }
        out.tape.advance(&mut s, &analog(pitch, roll, yaw, if t < 6.0 { 0.35 } else { throttle }), 4);
        t += TICK;
    }
    out.tape.finish(&s);
    out
}

/// Note, for the validation page, where in the flight the rows named read the least speed, angle of attack and bank ("" for none).
fn keep(h: &mut Held, rows: [&str; 3]) {
    let (values, deg) = ([h.least_kcas, h.alpha.1, h.bank.abs()], 1.0_f64.to_radians());
    for (k, (field, div)) in [("calibrated_airspeed", KT), ("alpha", deg), ("roll", deg * h.bank.signum())].into_iter().enumerate() {
        if !rows[k].is_empty() {
            h.tape.reading(rows[k], values[k], "sum", &[Term { field, tick: h.ticks[k], mul: 1.0, div }]);
        }
    }
    h.tape.save();
}

#[test]
fn a_stall_held_with_the_elevator_up() {
    let mut idle = held_stall("idle-aft", AFT, 5000.0, 0.0, 25.0, false, 8.0);
    let mut power = held_stall("power-aft", AFT, 5000.0, 1.0, 19.0, false, 8.0);
    let mut forward = held_stall("idle-forward", FORWARD, 7700.0, 0.0, 24.0, false, 15.0);
    let mut pulled = held_stall("power-forward", FORWARD, 7700.0, 1.0, 25.0, true, 9.0);
    for (name, h) in
        [("idle, aft", &idle), ("full power, aft", &power), ("idle, forward", &forward), ("full power, pulled, forward", &pulled)]
    {
        println!(
            "RESULT held stall, {name}: least {:.1} KCAS, alpha {:.0} to {:.0}, bank to {:+.0}, roll rate to {:.0} deg/s",
            h.least_kcas, h.alpha.0, h.alpha.1, h.bank, h.roll_rate
        );
    }
    let row = |what: &str, rest: &str| format!("{what}: {rest}");
    let (i8, p8, f15, e25) = (
        "Stall held 8 s, idle",
        "Stall held 8 s, full power",
        "Idle, c.g. forward, 24 deg of up elevator held 15 s",
        "Full power, elevator pulled up 25 deg and held",
    );
    let (alpha, bank) = ("greatest angle of attack", "bank reached, controls still");
    keep(&mut idle, ["Stall held 8 s, idle, 950 kg: least speed", &row(i8, alpha), &row(i8, bank)]);
    keep(&mut power, ["Stall held 8 s, full power, 950 kg: least speed", &row(p8, alpha), &row(p8, bank)]);
    keep(&mut forward, ["", &row(f15, "greatest angle of attack (it does not stall)"), &row(f15, "bank")]);
    keep(&mut pulled, ["", &row(e25, alpha), &row(e25, "bank reached")]);
    let b = format!("{TP1636} fig. 23(b), p. 74");
    check("Stall held 8 s, idle, 950 kg: least speed", 47.5, idle.least_kcas, 2.0, false, Expect::Calibration, "KCAS", &b);
    check("Stall held 8 s, idle: greatest angle of attack", 18.0, idle.alpha.1, 3.0, false, Expect::Pass, "deg", &b);
    check("Stall held 8 s, idle: bank reached, controls still", 48.0, idle.bank.abs(), 20.0, false, Expect::Pass, "deg", &b);
    check("Stall held 8 s, idle: greatest roll rate", 10.0, idle.roll_rate, 6.0, false, Expect::Pass, "deg/s", &b);
    let c = format!("{TP1636} fig. 23(c), p. 75");
    check("Stall held 8 s, full power, 950 kg: least speed", 41.5, power.least_kcas, 2.0, false, Expect::Pass, "KCAS", &c);
    check("Stall held 8 s, full power: greatest angle of attack", 20.0, power.alpha.1, 3.0, false, Expect::Pass, "deg", &c);
    check("Stall held 8 s, full power: bank reached, controls still", 38.0, power.bank.abs(), 20.0, false, Expect::Miss, "deg", &c);
    check("Stall held 8 s, full power: greatest roll rate", 19.0, power.roll_rate, 10.0, false, Expect::Miss, "deg/s", &c);
    let d = format!("{TP1927} fig. 6, p. 7-8");
    check(
        "Idle, c.g. forward, 24 deg of up elevator held 15 s: greatest angle of attack (it does not stall)",
        17.0,
        forward.alpha.1,
        2.0,
        false,
        Expect::Pass,
        "deg",
        &d,
    );
    check("Idle, c.g. forward, 24 deg of up elevator held 15 s: bank", 0.0, forward.bank.abs(), 5.0, false, Expect::Pass, "deg", &d);
    let e = format!("{TP1927} fig. 7, p. 7-8");
    check(
        "Full power, elevator pulled up 25 deg and held: greatest angle of attack",
        21.0,
        pulled.alpha.1,
        3.0,
        false,
        Expect::Pass,
        "deg",
        &e,
    );
    check(
        "Full power, elevator pulled up 25 deg and held: greatest roll rate",
        31.0,
        pulled.roll_rate,
        15.0,
        false,
        Expect::Pass,
        "deg/s",
        &e,
    );
    check("Full power, elevator pulled up 25 deg and held: bank reached", 40.0, pulled.bank.abs(), 20.0, false, Expect::Miss, "deg", &e);
}

// ---- Trim, rudder, sideslips, modes ------------------------------------------------------------------------------------------

/// A session settled with the flaps at `lever`, to trim from.
fn settled(loading: &str, lever: usize) -> Session {
    let mut s = session(loading, 3000.0, 70.0);
    let mut sum = 0.0_f64;
    for _ in 0..420 {
        let x = s.snapshot();
        let error = x.c172.unwrap().calibrated_airspeed / KT - 65.0;
        sum += error * TICK * 0.02;
        let (roll, yaw) = level(&x);
        let pitch = (error * 0.05 + sum - x.body_rate[1].to_degrees() * 0.01).clamp(-1.0, 1.0);
        s.advance(&with_flaps(analog(pitch, roll, yaw, 0.7), lever), 4).unwrap();
    }
    s
}

/// True airspeed, m/s, for `kcas` where the session is.
fn true_speed(s: &Session, kcas: f64) -> f64 {
    let x = s.snapshot();
    kcas * KT * x.true_airspeed / x.c172.unwrap().calibrated_airspeed
}

fn elevator_down(wheel: f64) -> f64 {
    -wheel * (25.5 + 2.5 * wheel)
}

/// Rudder (deg, trailing edge left positive as NASA's) and elevator (deg, down positive) of a trimmed flight, ball centred.
fn trimmed(s: &Session, kcas: f64, path: Path) -> (f64, f64) {
    let (veh, env, state, controls) = s.c172_parts().unwrap();
    let t = trim(veh, env, state, controls, &Condition { speed: true_speed(s, kcas), path, bank: 0.0 }, s.dt()).unwrap();
    (-t.inputs.yaw * 16.0, elevator_down(t.inputs.trim))
}

#[test]
fn rudder_for_power_and_elevator_for_flaps() {
    let up = settled(MIDDLE, 0);
    let source = format!("{TP1636} fig. 21(b), p. 67 (150 hp)");
    for (kcas, idle, full, tolerance) in [(52.0_f64, -1.7, -6.0, 1.0), (74.0, -1.0, -4.3, 1.0), (90.0, -1.3, -3.2, 1.0)] {
        let added = trimmed(&up, kcas.max(54.0), Path::Throttle(1.0)).0 - trimmed(&up, kcas.max(54.0), Path::Throttle(0.0)).0;
        check(
            &format!("Right rudder that full power asks for, flaps up, {kcas:.0} kt"),
            idle - full,
            -added,
            tolerance,
            false,
            Expect::Pass,
            "deg",
            &source,
        );
    }
    // At one lift coefficient, 0.8, as the figure is drawn: 65 KCAS here.
    let down = settled(MIDDLE, 3);
    let level = |s: &Session| trimmed(s, 65.0, Path::Angle(0.0)).1;
    let added = level(&down) - level(&up);
    println!("RESULT elevator for level flight at 65 KCAS: flaps up {:+.1}, flaps 30 {:+.1} deg", level(&up), level(&down));
    // 40 deg of flap in the report; Report 664's flap shifts zero lift 0.82 as far at 30.
    check(
        "Down elevator that full flap asks for at the same lift, level flight",
        13.3 * 0.82,
        added,
        4.0,
        false,
        Expect::Pass,
        "deg",
        &format!(
            "{TP1636} fig. 11, p. 41-42, c.g. at 28.8 %: 13.3 deg for 40 deg of flap, scaled by NACA Report 664's shift of zero lift to 30"
        ),
    );
}

/// Steady straight flight at `kcas` with the rudder held at `rudder` and whatever sideslip that brings: Newton's method on the
/// model's own rates from `x` (alpha, beta, roll, pitch, wheel, aileron, throttle, crankshaft). True if it settled.
fn steady(s: &Session, kcas: f64, rudder: f64, x: &mut [f64; 8]) -> bool {
    let (veh, env, state, _) = s.c172_parts().unwrap();
    let speed = true_speed(s, kcas);
    let t = Time::at(state.body.tick, s.dt(), 0.0);
    let origin = linear::Origin::here(env, t, state.body.motion.pos);
    let here = linear::to_flight(env, t, &origin, &state.body.motion, &state.body.stores);
    let equations = |x: &[f64; 8]| {
        let ((sa, ca), (sb, cb)) = (x[0].sin_cos(), x[1].sin_cos());
        let mut z = [0.0; N];
        (z[linear::U], z[linear::V_], z[linear::W]) = (speed * ca * cb, speed * sb, speed * sa * cb);
        (z[linear::ROLL], z[linear::PITCH], z[linear::HEADING]) = (x[2], x[3], here[linear::HEADING]);
        (z[linear::ALTITUDE], z[linear::SPEED]) = (here[linear::ALTITUDE], x[7]);
        let inputs = Inputs { pitch: x[4], roll: x[5], yaw: rudder, throttle: x[6], ..Inputs::from(&Controls::NEUTRAL) };
        let (motion, crank) = linear::from_flight(env, t, &origin, &z);
        let mut stores = state.body.stores;
        stores[ENGINE] = crank;
        let r = linear::rates(veh, env, state.body.tick, s.dt(), &motion, &stores, &Command { inputs, discrete: state.discrete }).z;
        [r[0], r[1], r[2], r[3], r[4], r[5], r[linear::ALTITUDE] / speed, r[linear::SPEED] * 0.01]
    };
    let step = [1e-6, 1e-6, 1e-6, 1e-6, 1e-6, 1e-6, 1e-6, 1e-4];
    let limit = [0.03, 0.05, 0.1, 0.05, 0.1, 0.1, 0.1, 10.0];
    for _ in 0..80 {
        let f = equations(x);
        if f.iter().all(|e| e.abs() < 1e-6) {
            return true;
        }
        let mut a = vec![vec![0.0; 8]; 8];
        for j in 0..8 {
            let (mut hi, mut lo) = (*x, *x);
            hi[j] += step[j];
            lo[j] -= step[j];
            let (hi, lo) = (equations(&hi), equations(&lo));
            for i in 0..8 {
                a[i][j] = (hi[i] - lo[i]) / (2.0 * step[j]);
            }
        }
        let Some(d) = solve(&mut a, &mut f.map(|e| -e)) else { return false };
        let k = (0..8).fold(1.0_f64, |k, j| k.min(limit[j] / d[j].abs().max(1e-12)));
        for j in 0..8 {
            x[j] += d[j] * k;
        }
    }
    false
}

#[test]
fn steady_heading_sideslips() {
    let s = settled(AFT, 0);
    let source = format!("{TP1636} fig. 18(a), p. 53");
    for (kcas, bank, aileron, rudder) in [(99.0, 1.35, 0.78, 1.0), (63.0, 0.60, 0.70, 0.75)] {
        // Sideslip, bank and aileron with the rudder a little more than a third over each way.
        let side = |to: f64| {
            let mut x = [0.05, 0.0, 0.0, 0.05, 0.0, 0.0, 0.5, 230.0];
            for i in 0..=8 {
                assert!(steady(&s, kcas, to * i as f64 / 8.0, &mut x), "no steady sideslip at {kcas} kt");
            }
            [x[1].to_degrees(), x[2].to_degrees(), x[5] * 35.0, to * 16.0]
        };
        let (hi, lo) = (side(0.4), side(-0.4));
        let per = |k: usize| ((hi[k] - lo[k]) / (hi[0] - lo[0])).abs();
        check(&format!("Sideslip at {kcas:.0} kt: bank per degree"), bank, per(1), 0.25, true, Expect::Pass, "deg/deg", &source);
        check(
            &format!("Sideslip at {kcas:.0} kt: aileron per degree, both sides together"),
            aileron,
            per(2),
            0.25,
            true,
            Expect::Pass,
            "deg/deg",
            &source,
        );
        check(&format!("Sideslip at {kcas:.0} kt: rudder per degree"), rudder, per(3), 0.30, true, Expect::Pass, "deg/deg", &source);
    }
}

#[test]
fn the_slow_modes() {
    let s = settled(MIDDLE, 0);
    let (veh, env, state, controls) = s.c172_parts().unwrap();
    let source = format!("{TP1636} table VI, p. 26");
    for (kcas, period, damping) in [(105.0, 2.75, 0.345), (70.0, 4.0, 0.30)] {
        let t = trim(veh, env, state, controls, &Condition::level(true_speed(&s, kcas)), s.dt()).unwrap();
        let m = modes(&linearize(veh, env, &t.state, &t.inputs, s.dt(), 1.0).a).unwrap();
        let (dutch, spiral) = (m.dutch_roll.unwrap(), m.spiral.unwrap());
        println!("RESULT {kcas:.0} kt: Dutch roll {:.2} s, {:.2}; spiral {:+.4} 1/s", dutch.period(), dutch.damping(), spiral.real);
        check(&format!("Dutch roll period, {kcas:.0} kt, controls fixed"), period, dutch.period(), 0.15, true, Expect::Pass, "s", &source);
        check(
            &format!("Dutch roll damping ratio, {kcas:.0} kt, controls fixed"),
            damping,
            dutch.damping(),
            0.08,
            false,
            Expect::Pass,
            "",
            &source,
        );
        // Fig. 20: at 104 kt a bank of 10 deg went to 4 in 30 s; at 69 kt 8 deg grew to 28 in 33 s.
        let (want, figure) = if kcas > 90.0 { (-0.031, "20(a), p. 62") } else { (0.038, "20(c), p. 64") };
        check(
            &format!("Spiral, {kcas:.0} kt: growth of a bank left alone (nearly neutral: half or double in 20 s or more)"),
            want,
            spiral.real,
            0.04,
            false,
            Expect::Pass,
            "1/s",
            &format!("{TP1636} fig. {figure}"),
        );
    }
}

// ---- What the propeller's jet does to the airframe ----------------------------------------------------------------------------

#[test]
fn power_on_the_wing_and_the_fin() {
    let veh = vehicle();
    let (speed, q) = (30.0, 0.5 * RHO * 900.0);
    // Lift and yawing moment coefficients (body axes) with a thrust of `tc` q S, the thrust itself left out.
    let at = |tc: f64, alpha: f64, beta: f64| {
        let ((sa, ca), (sb, cb)) = (alpha.to_radians().sin_cos(), beta.to_radians().sin_cos());
        let velocity = v(speed * ca * cb, speed * sb, speed * sa * cb);
        let jet = propeller::slipstream(tc * q * S, 0.0, RHO, velocity.x);
        let slipstream = (tc > 0.0).then(|| Slipstream::behind(veh.propeller.hub, jet, velocity));
        let up = v(0.0, 0.0, -1.0);
        let flow = Flow { density: RHO, velocity, omega: V::ZERO, up, shear: V::ZERO, gust_gradient: [0.0; 3], height: 1.0e6, slipstream };
        let w = veh.airframe_wrench(&flow, &Controls::NEUTRAL, [0.0; 2]).0;
        ((-w.force.z * ca + w.force.x * sa) / (q * S), w.moment.z / (q * S * B))
    };
    let most = |tc: f64| (0..100).map(|i| at(tc, 8.0 + i as f64 * 0.15, 0.0).0).fold(0.0, f64::max);
    for (tc, total, tolerance) in [(0.14, 1.67 - 1.53, 0.05), (0.30, 1.75 - 1.53, 0.05)] {
        let own = tc * 17.0_f64.to_radians().sin();
        check(
            &format!("Maximum lift that the jet adds, flaps up, thrust {tc} q S"),
            total - own,
            most(tc) - most(0.0),
            tolerance,
            false,
            Expect::Calibration,
            "",
            &format!("{TND7149} fig. 45, p. 138, less the thrust's own lift"),
        );
    }
    let stiffness = |tc: f64, alpha: f64| (at(tc, alpha, 8.0).1 - at(tc, alpha, -8.0).1) / 16.0;
    for alpha in [0.0, 8.0, 16.0] {
        println!(
            "RESULT Cn_beta per deg at {alpha} deg: {:.5} idle, {:.5} with thrust 0.30 q S",
            stiffness(0.0, alpha),
            stiffness(0.30, alpha)
        );
    }
    // 0.0011 idle and 0.0003 with power at 8 deg. The tail's gain from the jet should not make the airplane much stiffer.
    check(
        "Directional stability that power adds, 8 deg, thrust 0.3 q S",
        0.0,
        stiffness(0.30, 8.0) - stiffness(0.0, 8.0),
        0.0005,
        false,
        Expect::Pass,
        "1/deg",
        &format!("{TND7149} figs. 54 and 55, p. 148-149: power did not raise it"),
    );
}
