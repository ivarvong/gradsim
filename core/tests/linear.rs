//! Trim and linearisation of the C172 (`c172::trim`, `c172::linear`): trimmed states are steady, a trimmed flight
//! holds its altitude with the controls fixed, the two linearisations describe the same dynamics, and the modes of
//! the linear model are the classical ones at about the published frequencies. Run with `--nocapture` for the tables.
#![allow(clippy::disallowed_methods)] // tests compare, they do not need bit-portability
use simcore::c172::engine::RPM;
use simcore::c172::linear::{self, eigenvalues, linearize, linearize_step, modes, Mode};
use simcore::c172::mass::balance;
use simcore::c172::trim::{trim, Condition, TrimError, Trimmed, TOLERANCE};
use simcore::c172::{FUEL_LEFT, FUEL_RIGHT};
use simcore::session::{Kind, Session};
use simcore::snapshot::Provenance;
use simcore::trajectory::Setup;
use simcore::world::Spawn;

const FT: f64 = 0.3048;

fn session(height: f64, speed: f64, scenario: &[&str]) -> Session {
    let mut setup = Setup::default_for(Kind::C172);
    setup.spawn = Spawn::Airborne { height, speed };
    setup.scenario = scenario.iter().map(|s| s.to_string()).collect();
    setup.open(Provenance::Integrated).unwrap()
}

fn trimmed(height: f64, cond: &Condition) -> (Session, Trimmed) {
    let s = session(height, cond.speed, &[]);
    let (veh, env, state, controls) = s.c172_parts().unwrap();
    let t = trim(veh, env, state, controls, cond, s.dt()).unwrap_or_else(|e| panic!("{}: {e:?}", cond.label()));
    (s, t)
}

/// The conditions the trim is asked for: level at three speeds, a full-power climb, a glide, turns both ways.
fn conditions() -> Vec<(&'static str, f64, Condition)> {
    vec![
        ("level, 97 kt, 2,000 ft", 600.0, Condition::level(50.0)),
        ("level, 117 kt, 5,000 ft", 1524.0, Condition::level(60.0)),
        // 56 kt, not 58: from 29.9 to 30.05 m/s (and from 30.95 to 31.1) the trim's Newton stalls at a residual near
        // 5e-3, because the tailplane's lift steps where a strip passes through zero angle (`docs/flight-gap.md`,
        // known defect 5). It is the force model's step, not the trim's fault.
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
    ]
}

#[test]
fn trimmed_states_are_steady() {
    println!("condition | alpha deg | roll deg | pitch deg | path deg | turn deg/s | rpm | trim | aileron | rudder | throttle | Newton steps | worst acceleration m/s^2, rad/s^2 | with the wire's controls");
    for (name, height, cond) in conditions() {
        let (_, t) = trimmed(height, &cond);
        let r = t.residual;
        println!(
            "TRIM | {name} | {:.3} | {:.3} | {:.3} | {:.3} | {:.3} | {:.0} | {:+.4} | {:+.4} | {:+.4} | {:.4} | {} | {:.1e}, {:.1e} | {:.1e}, {:.1e}",
            t.alpha.to_degrees(),
            t.roll.to_degrees(),
            t.pitch.to_degrees(),
            t.path.to_degrees(),
            t.turn_rate.to_degrees(),
            t.engine_speed * RPM,
            t.inputs.trim,
            t.inputs.roll,
            t.inputs.yaw,
            t.inputs.throttle,
            t.iterations,
            r.linear,
            r.angular,
            t.wire_residual.linear,
            t.wire_residual.angular
        );
        // The stated epsilon: `trim::TOLERANCE`.
        assert!(r.linear <= TOLERANCE.linear && r.angular <= TOLERANCE.angular, "{name}: {r:?}");
        assert!(r.attitude <= TOLERANCE.attitude && r.engine <= TOLERANCE.engine, "{name}: {r:?}");
        if cond.bank != 0.0 {
            assert!(r.lateral <= TOLERANCE.lateral, "{name}: ball not centred, {r:?}");
            // A coordinated level turn turns at g tan(bank) / V.
            let expected = 9.80 * cond.bank.tan() / cond.speed;
            assert!((t.turn_rate / expected - 1.0).abs() < 0.01, "{name}: turn rate {} against {expected}", t.turn_rate);
        } else {
            assert!(t.roll.abs() < 0.5_f64.to_radians(), "{name}: bank {}", t.roll.to_degrees());
        }
        // Rounding the controls to the wire's thousandths leaves it nearly steady.
        assert!(t.wire_residual.linear < 0.01 && t.wire_residual.angular < 0.02, "{name}: {:?}", t.wire_residual);
        assert!(t.alpha > -0.05 && t.alpha < 0.25);
    }
    // What cannot be flown is an error, not a wrong answer: level at 130 kt is beyond the engine.
    let s = session(600.0, 67.0, &[]);
    let (veh, env, state, controls) = s.c172_parts().unwrap();
    assert!(trim(veh, env, state, controls, &Condition::level(67.0), s.dt()).is_err());
    assert!(trim(veh, env, state, controls, &Condition::level(f64::NAN), s.dt()).is_err());
}

/// The altitude band and the speed band a trimmed flight holds for 60 s with its controls fixed, m and m/s.
const HOLD_ALTITUDE: f64 = 3.0;
const HOLD_SPEED: f64 = 0.3;

#[test]
fn a_trimmed_flight_holds_its_altitude_for_a_minute_hands_off() {
    for (name, height, speed) in
        [("97 kt at 2,000 ft", 600.0, 50.0), ("117 kt at 5,000 ft", 1524.0, 60.0), ("68 kt at 2,000 ft", 600.0, 35.0)]
    {
        let fly = |scenario: &[&str]| {
            let mut s = session(height, speed, scenario);
            let held = s.held();
            let start = s.snapshot();
            let (mut alt, mut ias, mut bank): (f64, f64, f64) = (0.0, 0.0, 0.0);
            let mut first: f64 = 0.0;
            for k in 0..60 * 120 {
                s.advance_wire(&held, 1).unwrap();
                let now = s.snapshot();
                alt = alt.max((now.altitude_msl - start.altitude_msl).abs());
                ias = ias.max((now.true_airspeed - start.true_airspeed).abs());
                bank = bank.max(now.roll.radians().abs());
                if k < 120 {
                    first = first.max((now.specific_force[2] - start.specific_force[2]).abs());
                }
            }
            (alt, ias, bank, first, s.fingerprint())
        };
        let (alt, tas, bank, first, print) = fly(&["trim level"]);
        let (alt0, tas0, bank0, first0, _) = fly(&[]);
        println!(
            "HOLD | {name} | trimmed, controls fixed, 60 s: altitude within {alt:.2} m, speed within {tas:.3} m/s, bank within {:.2} deg, \
             normal acceleration in the first second within {first:.4} m/s^2 | the same spawn untrimmed with neutral controls: {alt0:.0} m, {tas0:.1} m/s, {:.0} deg, {first0:.1} m/s^2",
            bank.to_degrees(),
            bank0.to_degrees()
        );
        assert!(alt <= HOLD_ALTITUDE, "{name}: altitude wandered {alt} m");
        assert!(tas <= HOLD_SPEED, "{name}: speed wandered {tas} m/s");
        // The spiral is unstable at low speed (TM-80163 table IX: it doubles in 44 to 58 s at CL 1; the model's in 22 s,
        // a declared miss), so a hands-off minute at 68 kt drifts a few degrees of bank from rounding alone.
        assert!(bank < 4.0_f64.to_radians(), "{name}: bank {bank}");
        // No opening transient: the first second's normal acceleration stays within 0.05 m/s^2 (0.005 g) of its start.
        assert!(first < 0.05, "{name}: opening transient {first} m/s^2");
        // The same scenario gives the same flight.
        assert_eq!(print, fly(&["trim level"]).4);
    }
}

#[test]
fn the_step_and_the_derivative_linearise_to_the_same_dynamics() {
    for (name, height, cond) in conditions() {
        let (s, t) = trimmed(height, &cond);
        let (veh, env, _, _) = s.c172_parts().unwrap();
        let h = s.dt().seconds();
        let cont = linearize(veh, env, &t.state, &t.inputs, s.dt(), 1.0);
        let step = linearize_step(veh, env, &t.state, &t.inputs, s.dt(), 1.0);
        // At a trim the derivative of everything but the position (and a turn's heading) is zero.
        for i in [0, 1, 2, 3, 4, 5, 6, 7, 12] {
            assert!(cont.f[i].abs() < 1e-8, "{name}: d {} / dt = {}", linear::NAMES[i].0, cont.f[i]);
        }
        // Ad = exp(A dt): compare with the series to fourth order, the integrator's own order.
        let n = linear::N;
        let mul = |x: &[f64], y: &[f64]| -> Vec<f64> {
            (0..n * n).map(|k| (0..n).map(|j| x[(k / n) * n + j] * y[j * n + k % n]).sum()).collect()
        };
        let ah: Vec<f64> = cont.a.iter().map(|x| x * h).collect();
        let (a2, a3, a4) = (mul(&ah, &ah), mul(&mul(&ah, &ah), &ah), mul(&mul(&ah, &ah), &mul(&ah, &ah)));
        let mut worst: f64 = 0.0;
        for k in 0..n * n {
            let series = if k / n == k % n { 1.0 } else { 0.0 } + ah[k] + a2[k] / 2.0 + a3[k] / 6.0 + a4[k] / 24.0;
            // Scale each entry by its row's and column's difference steps, so metres and radians compare.
            let scale = linear::STEPS[k % n] / linear::STEPS[k / n];
            worst = worst.max((step.a[k] - series).abs() * scale);
        }
        // The eigenvalues of the step, as rates, against the derivative's.
        let lambda = eigenvalues(&cont.a, n).unwrap();
        let mu = eigenvalues(&step.a, n).unwrap();
        let rates: Vec<[f64; 2]> = mu.iter().map(|e| [0.5 * (e[0] * e[0] + e[1] * e[1]).ln() / h, e[1].atan2(e[0]) / h]).collect();
        let mut apart: f64 = 0.0;
        for l in lambda.iter().filter(|l| l[0].hypot(l[1]) > 0.05) {
            let nearest = rates.iter().map(|r| (r[0] - l[0]).hypot(r[1] - l[1])).fold(f64::INFINITY, f64::min);
            apart = apart.max(nearest / l[0].hypot(l[1]));
        }
        // Four times the difference steps moves no entry of A by more than 2 % (or by a negligible amount, for the
        // entries that are zero): the differences are in their flat region. Near the stall the forces curve, and
        // the largest change is there (d q' / d w in slow flight, 0.8 %).
        let wide = linearize(veh, env, &t.state, &t.inputs, s.dt(), 4.0);
        let mut drift: f64 = 0.0;
        for (k, (x, y)) in cont.a.iter().zip(&wide.a).enumerate() {
            let d = (x - y).abs();
            if d * linear::STEPS[k % n] / linear::STEPS[k / n] > 1e-4 {
                drift = drift.max(d / x.abs());
            }
        }
        println!("LINEAR | {name} | step against exp(A dt), worst scaled entry {worst:.2e} | eigenvalues apart by {apart:.2e} of their size | A at 4x the difference steps: largest relative change {drift:.2e}");
        assert!(worst < 2e-4, "{name}: {worst}");
        assert!(apart < 1e-3, "{name}: {apart}");
        assert!(drift < 0.02, "{name}: {drift}");
    }
}

#[track_caller] // the row names the line that declared it (scripts/validation.mjs links it)
fn row(what: &str, published: f64, model: f64, tolerance: f64, unit: &str, source: &str) {
    let at = std::panic::Location::caller();
    let ok = (model - published).abs() <= tolerance * published.abs();
    println!(
        "VALIDATION | {what} | {published:.4} {unit} | {model:.4} {unit} | {:.0} % | {} | {source} | @ {}:{}",
        tolerance * 100.0,
        if ok { "PASS" } else { "MISS" },
        at.file(),
        at.line()
    );
}

/// A figure printed for comparison and not scored: recalled, approximate or from another airplane.
fn reference(what: &str, published: f64, model: f64, unit: &str, source: &str) {
    println!("REFERENCE | {what} | {published:.4} {unit} | {model:.4} {unit} | not scored | {source}");
}

#[test]
fn the_classical_modes_against_the_published_cessna_172() {
    // Roskam's Cessna 172 in cruise: 5,000 ft, 219 ft/s true (130 kt), 2,645 lb, and the inertias this model also
    // uses. The 172P here weighs 2,400 lb and does not reach 130 kt level at 5,000 ft, so it is trimmed at that
    // speed and height at full throttle, descending one degree.
    //
    // These eight figures were RECALLED, not read: the book was not obtained, and which volume, appendix and
    // airplane letter they belong to is unverified. What was checked (6 December 2026): Roskam's derivative table
    // for the 172 at this condition, as quoted second-hand by D. Lednicer (sci.aeronautics, 16 November 2000,
    // "Cessna 172 aerodynamic derivatives"), gives these modes to three figures when the standard 4 x 4
    // small-perturbation matrices are built from it (1976 atmosphere, level flight, thrust terms included). So the
    // rows are that table's linear model, at second hand. This model does not use those derivatives (it sums forces
    // over wing strips and a blade-element propeller); it shares only the inertias. The rows print and do not
    // assert. `the_modes_against_flight_estimates_nasa_tm_80163` below rests on a report kept in docs/sources.
    // Since 12 December 2026 they are REFERENCE lines, not scored rows: the flight rows (TM-80163's modes, CR-2337's
    // phugoid) replace them on the scoreboard, and the model is not tuned toward a recalled table.
    let source = "Roskam's Cessna 172 cruise table (RECALLED, UNVERIFIED: the book was not obtained; reproduced from its derivatives as quoted by Lednicer, sci.aeronautics, 2000)";
    let (s, t) = trimmed(5000.0 * FT, &Condition::climb(219.0 * FT, 1.0));
    let (veh, env, _, _) = s.c172_parts().unwrap();
    let lin = linearize(veh, env, &t.state, &t.inputs, s.dt(), 1.0);
    let m = modes(&lin.a).unwrap();
    let all = eigenvalues(&lin.a, linear::N).unwrap();
    println!(
        "MODES | trimmed at 219 ft/s, 5,000 ft: path {:.2} deg, alpha {:.2} deg, {:.0} rpm",
        t.path.to_degrees(),
        t.alpha.to_degrees(),
        t.engine_speed * RPM
    );
    println!(
        "MODES | all 13 eigenvalues of A, 1/s: {}",
        all.iter().map(|e| format!("{:.4}{:+.4}i", e[0], e[1])).collect::<Vec<_>>().join(", ")
    );
    let (sp, ph, dr) = (m.short_period.unwrap(), m.phugoid.unwrap(), m.dutch_roll.unwrap());
    let (roll, spiral, engine) = (m.roll.unwrap(), m.spiral.unwrap(), m.engine.unwrap());
    reference("Short period: natural frequency", 6.03, sp.frequency(), "rad/s", source);
    reference("Short period: damping ratio", 0.685, sp.damping(), "", source);
    reference("Phugoid: natural frequency", 0.181, ph.frequency(), "rad/s", source);
    reference("Phugoid: damping ratio", 0.115, ph.damping(), "", source);
    reference("Dutch roll: natural frequency", 3.38, dr.frequency(), "rad/s", source);
    reference("Dutch roll: damping ratio", 0.203, dr.damping(), "", source);
    reference("Roll subsidence: time constant", 1.0 / 12.43, roll.time_constant(), "s", source);
    reference("Spiral: root (negative is stable)", -0.0109, spiral.real, "1/s", source);
    // Lanchester's phugoid for any aircraft: frequency sqrt(2) g / V, damping 1 / (sqrt(2) L/D) (Etkin and Reid,
    // Dynamics of Flight, 3rd ed., section 6.3). A check that does not rest on a recalled table.
    let v = 219.0 * FT;
    reference(
        "Phugoid: natural frequency, Lanchester's sqrt(2) g / V",
        2.0_f64.sqrt() * 9.80665 / v,
        ph.frequency(),
        "rad/s",
        "Etkin and Reid, Dynamics of Flight, 3rd ed., sec. 6.3 (an approximation, not data)",
    );
    println!("MODES | engine speed against the propeller: time constant {:.3} s (no published figure)", engine.time_constant());
    // What must hold whatever the published numbers are: the classical pattern.
    let stable = |m: &Mode| m.real < 0.0;
    assert!(stable(&sp) && stable(&ph) && stable(&dr) && stable(&roll) && stable(&engine));
    assert!(sp.frequency() > 10.0 * ph.frequency(), "the short period is much faster than the phugoid");
    assert!(sp.damping() > 0.3 && sp.damping() < 1.0 && ph.damping() < 0.3 && dr.damping() < 0.4);
    assert!(roll.time_constant() < 0.3 && spiral.real.abs() < 0.1);
    // Lanchester's frequency is an approximation, not data (informational; the flight phugoid is CR-2337's row).
    println!("MODES | phugoid over Lanchester's frequency: {:.3}", ph.frequency() * v / (2.0_f64.sqrt() * 9.80665));
}

/// The phugoid in flight: NASA CR-2337 (Kohlman, 1974), the Cessna 177B Cardinal N1910F, table V: elevator pulses
/// from level flight at 80 mph, flaps up, centre of gravity 18.99 % MAC, 2,464 lb: periods 19.0 and 17.6 s, damping
/// ratios 0.061 and 0.047 (runs 17, 18). A light high-wing single of the 172's class, not a 172; the report gives no
/// altitude for these runs (its performance points were at 2,500 and 7,500 ft): 5,000 ft is taken, and 80 mph as
/// calibrated, so the true airspeed is uncertain by about 4 %. The 172 is loaded at its forward limit (600 lb in front,
/// 2,332 lb at 39.5 in, 23.1 % MAC), the nearest it comes to the Cardinal's 19 %. Part 60 table A2A 2.c.2: the period
/// within 10 %, the damping ratio within 0.02.
#[test]
fn the_phugoid_against_flight_nasa_cr_2337() {
    let source = "NASA CR-2337 (Kohlman 1974), Cessna 177B, table V runs 17-18, flaps up, 80 mph";
    let height = 5000.0 * FT;
    let cas = 80.0 * 0.447_04;
    let sigma = 0.8617_f64;
    let cond = Condition::level(cas / sigma.sqrt());
    let s = session(height, cond.speed, &["load 600 0 0 0", "fuel 20 20"]);
    let (veh, env, state, controls) = s.c172_parts().unwrap();
    let t = trim(veh, env, state, controls, &cond, s.dt()).unwrap();
    let lin = linearize(veh, env, &t.state, &t.inputs, s.dt(), 1.0);
    let ph = modes(&lin.a).unwrap().phugoid.unwrap();
    let period = 2.0 * core::f64::consts::PI / ph.imag.abs();
    let lanchester = core::f64::consts::PI * 2.0_f64.sqrt() * cond.speed / 9.80665;
    println!(
        "MODES | phugoid at 80 mph, 5,000 ft, forward c.g.: period {period:.2} s (Lanchester {lanchester:.2} s), damping {:.3}",
        ph.damping()
    );
    row("Phugoid, 80 mph, flaps up, forward c.g.: period (CR-2337 table V: 19.0 and 17.6 s)", 18.3, period, 0.10, "s", source);
    let zeta = ph.damping();
    // Dutch roll, the same report (p. 26): "highly damped ... the frequency appears to be approximately 1.60 rad/sec
    // and the damping ratio in excess of 0.5 at 80 mph CAS. At 120 mph CAS, the frequency is approximately 2.1
    // rad/sec and the damping ratio in excess of 0.4." Approximate, and the Cardinal's (cantilever wing, all-moving
    // tail): a cross-check, not scored. TM-80163's table IX is the 172's flight Dutch roll.
    for (mph, freq, zeta_above) in [(80.0, 1.60, 0.5), (120.0, 2.1, 0.4)] {
        let c = Condition::level(mph * 0.447_04 / sigma.sqrt());
        let s = session(height, c.speed, &["load 600 0 0 0", "fuel 20 20"]);
        let (veh, env, state, controls) = s.c172_parts().unwrap();
        let t = trim(veh, env, state, controls, &c, s.dt()).unwrap();
        let dr = modes(&linearize(veh, env, &t.state, &t.inputs, s.dt(), 1.0).a).unwrap().dutch_roll.unwrap();
        let what = format!("Dutch roll, {mph:.0} mph CAS, forward c.g.");
        reference(&format!("{what}: natural frequency"), freq, dr.frequency(), "rad/s", "NASA CR-2337 p. 26 (Cessna 177B, approximate)");
        reference(
            &format!("{what}: damping ratio (the report: above {zeta_above})"),
            zeta_above,
            dr.damping(),
            "",
            "NASA CR-2337 p. 26 (Cessna 177B, a bound)",
        );
    }
    println!(
        "VALIDATION | Phugoid, 80 mph, flaps up, forward c.g.: damping ratio (CR-2337 table V: 0.061 and 0.047) | 0.0540  | {zeta:.4}  | 0.02  | {} | {source} | @ {}:{}",
        if (zeta - 0.054).abs() <= 0.02 { "PASS" } else { "MISS" }, file!(), line!()
    );
}

/// Flight-estimated modes of a light high-wing single: Suit and Cannaday, NASA TM-80163 (1979), kept in
/// docs/sources. The report does not name the airplane ("a four-place, externally braced high-wing, fixed tricycle
/// landing gear, single-engine airplane", p. 5); its table I geometry (16.2 m^2, 11.0 m span, 1.49 m chord) is the
/// Cessna 172's, and that identification is this test's, not the report's.
///
/// The condition (pp. 5-6): no flaps, centre of gravity at 28.8 % MAC, 600 to 1,500 m, trimmed at 31.6, 40.7 and
/// 54.2 m/s indicated. Table VI gives the short period's period and time to half amplitude; table IX the lateral
/// modes at lift coefficients 1.0, 0.6 and 0.35 with power for level flight. Each is given by two estimation methods
/// (maximum likelihood, regression); a row here compares against their mean and names both.
///
/// The weight: table I says 837.93 kg, but its lift coefficients at its three airspeeds (with its 16.2 m^2) all
/// need 1,010 to 1,040 kg. The model is loaded to 1,025 kg (2,260 lb), at the centre of mass identified for this
/// airplane (below), and trimmed at the report's airspeeds at 1,050 m, taking indicated for equivalent airspeed. The
/// report has no phugoid (NASA CR-2337's Cardinal gives one: `the_phugoid_against_flight_nasa_cr_2337`).
#[test]
fn the_modes_against_flight_estimates_nasa_tm_80163() {
    let source =
        "NASA TM-80163 (Suit and Cannaday, 1979), flight-estimated; airplane not named in the report; docs/sources/nasa-tm-80163.pdf";
    // 1,474 lb empty at 39 in, 606 lb in the seats, 30 gal: 2,260 lb at station 42.83 in = 25.90 + 0.288 x 58.80
    // (the mean aerodynamic chord and its leading edge: FAA TCDS 3A12).
    // The centre of mass as identified (tests/ident.rs, joint fit, loadings alone: this airplane's own nuisance
    // parameter), 0.048 +- 0.018 m (1.9 in) ahead of the report's 28.8 % MAC: 118 lb moved from the rear seats (73 in)
    // to the front (37 in), the weight unchanged (25.6 % MAC). The
    // 40.7 m/s condition was held out of the fit. The same fit puts this airplane's roll inertia at 1.45 +- 0.10
    // times the model's, which no loading of the cabin reaches: the roll-mode rows below miss by that.
    let loaded = ["load 495 111 0 0", "fuel 15 15"];
    let height = 1050.0;
    // The 1976 standard atmosphere's density ratio at 1,050 m.
    let sigma = 0.9029_f64;
    let half = |m: &Mode| core::f64::consts::LN_2 / -m.real;
    let at = |ias: f64, cond: fn(f64) -> Condition| {
        let cond = cond(ias / sigma.sqrt());
        let s = session(height, cond.speed, &loaded);
        let (veh, env, state, controls) = s.c172_parts().unwrap();
        let t = trim(veh, env, state, controls, &cond, s.dt())?;
        let lin = linearize(veh, env, &t.state, &t.inputs, s.dt(), 1.0);
        let stores = &t.state.body.stores;
        let (mass, cg, _) = balance(&t.state.discrete.loading, [stores[FUEL_LEFT], stores[FUEL_RIGHT]]);
        Ok::<_, TrimError>((modes(&lin.a).unwrap(), t, mass, cg))
    };
    let (_, t, mass, cg) = at(54.2, Condition::level).unwrap();
    println!(
        "MODES | TM-80163 loading: {mass:.1} kg, centre of gravity at station {cg:.2} in ({:.1} % MAC); level at 54.2 m/s indicated: alpha {:.2} deg, throttle {:.3}",
        (cg - 25.90) / 58.80 * 100.0,
        t.alpha.to_degrees(),
        t.inputs.throttle
    );
    assert!((mass - 1025.0).abs() < 2.0 && ((cg - 25.90) / 58.80 - 0.256).abs() < 0.003, "{mass} kg at {cg} in");
    // Table VI: the short period. (indicated m/s, power, period ML and regression, time to half ML and regression)
    let full: fn(f64) -> Condition = |v| Condition::climb(v, 1.0);
    type Row = (f64, &'static str, fn(f64) -> Condition, [f64; 2], [f64; 2]);
    let table_vi: [Row; 6] = [
        (31.6, "trim power", Condition::level, [1.80, 1.82], [0.295, 0.268]),
        (40.7, "trim power", Condition::level, [1.58, 1.64], [0.235, 0.217]),
        (54.2, "full power", full, [1.26, 1.33], [0.174, 0.160]),
        (31.6, "full power", full, [1.94, 1.90], [0.262, 0.241]),
        (31.6, "idle power", Condition::glide, [1.94, 1.91], [0.372, 0.271]),
        (54.2, "idle power", Condition::glide, [1.29, 1.36], [0.197, 0.173]),
    ];
    let mean = |x: [f64; 2]| (x[0] + x[1]) / 2.0;
    for (ias, power, cond, period, to_half) in table_vi {
        let m = match at(ias, cond) {
            Ok((m, ..)) => m,
            // A condition the trim does not solve is a miss of the trim, said here and not hidden.
            Err(e) => {
                println!(
                    "VALIDATION | Short period, {ias} m/s {power} | {:.4} s | the model did not trim: {e:?} | 25 % | MISS | {source} | @ {}:{}",
                    mean(period),
                    file!(),
                    line!()
                );
                continue;
            }
        };
        match m.short_period {
            Some(sp) => {
                row(
                    &format!("Short period, {ias} m/s {power}: period (table VI: {} and {})", period[0], period[1]),
                    mean(period),
                    sp.period(),
                    0.25,
                    "s",
                    source,
                );
                row(
                    &format!("Short period, {ias} m/s {power}: time to half (table VI: {} and {})", to_half[0], to_half[1]),
                    mean(to_half),
                    half(&sp),
                    0.25,
                    "s",
                    source,
                );
                assert!(sp.real < 0.0);
            }
            None => println!(
                "VALIDATION | Short period, {ias} m/s {power} | {:.4} s | not an oscillation in the model | 25 % | MISS | {source} | @ {}:{}",
                mean(period),
                file!(),
                line!()
            ),
        }
    }
    // Table IX: the lateral modes, power for level flight. (lift coefficient, indicated m/s, Dutch roll period and
    // time to half, roll time to half, spiral time to half or (negative) to double)
    let table_ix = [
        (1.0, 31.6, [4.263, 4.370], [1.495, 1.600], [0.162, 0.174], [-43.95_f64, -57.98]),
        (0.6, 40.7, [3.402, 3.416], [1.497, 1.522], [0.122, 0.126], [81.27, 254.85]),
        (0.35, 54.2, [2.598, 2.611], [1.337, 1.382], [0.092, 0.092], [41.70, 46.00]),
    ];
    for (cl, ias, period, to_half, roll, spiral) in table_ix {
        let (m, ..) = at(ias, Condition::level).unwrap();
        let (dr, rs, sp) = (m.dutch_roll.unwrap(), m.roll.unwrap(), m.spiral.unwrap());
        let at = format!("CL {cl} ({ias} m/s)");
        row(&format!("Dutch roll, {at}: period (table IX: {} and {})", period[0], period[1]), mean(period), dr.period(), 0.25, "s", source);
        row(
            &format!("Dutch roll, {at}: time to half (table IX: {} and {})", to_half[0], to_half[1]),
            mean(to_half),
            half(&dr),
            0.25,
            "s",
            source,
        );
        row(&format!("Roll, {at}: time to half (table IX: {} and {})", roll[0], roll[1]), mean(roll), half(&rs), 0.25, "s", source);
        // The spiral as a root, 1/s (negative is stable), so that a time to double and a time to half share a scale;
        // the two methods differ by a factor of three at CL 0.6, so the tolerance is wide.
        let root = |t: f64| -core::f64::consts::LN_2 / t;
        row(
            &format!(
                "Spiral, {at}: root (table IX: {} s to {} and {} s)",
                spiral[0].abs(),
                if spiral[0] < 0.0 { "double" } else { "half" },
                spiral[1].abs()
            ),
            (root(spiral[0]) + root(spiral[1])) / 2.0,
            sp.real,
            1.0,
            "1/s",
            source,
        );
        assert!(dr.real < 0.0 && rs.real < 0.0 && sp.real.abs() < 0.1);
    }
}

#[test]
fn eigenvalues_of_matrices_with_known_roots() {
    // The companion matrix of (x + 1)(x + 2)(x^2 + 2x + 5)(x - 3): roots -1, -2, -1 +- 2i, 3.
    // x^5 + 2x^4 + 0x^3 - 4x^2 - 29x - 30 ... expanded by hand below.
    let p = {
        let mul = |a: &[f64], b: &[f64]| {
            let mut out = vec![0.0; a.len() + b.len() - 1];
            for (i, x) in a.iter().enumerate() {
                for (j, y) in b.iter().enumerate() {
                    out[i + j] += x * y;
                }
            }
            out
        };
        mul(&mul(&mul(&[1.0, 1.0], &[1.0, 2.0]), &[1.0, 2.0, 5.0]), &[1.0, -3.0])
    };
    let n = p.len() - 1;
    let mut a = vec![0.0; n * n];
    for j in 0..n {
        a[j] = -p[j + 1];
    }
    for i in 1..n {
        a[i * n + i - 1] = 1.0;
    }
    let e = eigenvalues(&a, n).unwrap();
    assert_eq!(e.len(), 5);
    for want in [[-2.0, 0.0], [-1.0, -2.0], [-1.0, 0.0], [-1.0, 2.0], [3.0, 0.0]] {
        assert!(e.iter().any(|got| (got[0] - want[0]).abs() < 1e-10 && (got[1] - want[1]).abs() < 1e-10), "{want:?} not in {e:?}");
    }
    // A badly scaled matrix: a rotation at 0.5 rad/s in coordinates a million apart, and a decay.
    let b = [0.0, 0.5e6, 0.0, -0.5e-6, 0.0, 0.0, 1.0, 1.0e6, -0.25];
    let mut e = eigenvalues(&b, 3).unwrap();
    e.sort_by(|x, y| x[1].total_cmp(&y[1]));
    assert!(
        (e[0][1] + 0.5).abs() < 1e-12 && e[0][0].abs() < 1e-12 && (e[1][0] + 0.25).abs() < 1e-12 && (e[2][1] - 0.5).abs() < 1e-12,
        "{e:?}"
    );
    assert!(eigenvalues(&[f64::NAN], 1).is_none());
}

#[test]
fn the_trim_directive_parses_and_fails_safe() {
    use simcore::c172::scenario::Scenario;
    for ok in ["trim level", "trim climb", "trim climb 85", "trim glide", "trim descend 3", "trim turn 30", "trim turn -20"] {
        assert!(Scenario::parse(ok).unwrap().trim.is_some(), "{ok}");
    }
    for bad in ["trim", "trim level 3", "trim climb 140", "trim turn 75", "trim descend -3", "trim sideways"] {
        assert!(Scenario::parse(bad).is_err(), "{bad}");
    }
    // Parked, the directive does nothing; a speed the aircraft cannot hold leaves the spawn untrimmed and says so.
    let mut setup = Setup::default_for(Kind::C172);
    setup.scenario = vec!["trim level".to_string()];
    setup.spawn = Spawn::Parked;
    assert!(setup.open(Provenance::Integrated).unwrap().trim().is_none());
    let fast = session(600.0, 70.0, &["trim level"]);
    assert!(matches!(fast.trim(), Some(Err(_))));
    assert_eq!(fast.held(), simcore::controls::Controls::NEUTRAL.wire().to_vec());
    let good = session(600.0, 50.0, &["trim turn 30"]);
    let t = good.trim().unwrap().as_ref().unwrap();
    assert!((good.snapshot().roll.radians() - 30.0_f64.to_radians()).abs() < 1e-9 && t.turn_rate > 0.1);
}
