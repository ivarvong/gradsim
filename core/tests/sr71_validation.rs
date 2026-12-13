//! The SR-71A model against published figures. Each check prints one line
//! `VALIDATION | <item> | published | modelled | tolerance | PASS or MISS | source`, and asserts the outcome
//! recorded here: a known miss is declared as a miss, so a model change that turns a pass into a miss (or the
//! reverse) fails the test until README's table is brought up to date. Items marked CALIBRATION are numbers the
//! model was fitted to; they are listed so the fit stays visible, not as evidence.
#![allow(clippy::disallowed_methods)] // tests compare, they do not need bit-portability
mod sr71;
use simcore::air;
use simcore::env::Env;
use simcore::sr71::controls::{GearLever, UnstartTest};
use simcore::sr71::fuel::{self, LB};
use simcore::sr71::propulsion::InletCondition;
use simcore::sr71::{calibrated_airspeed, spawn, InletState, FT, G0, KT};
use simcore::world::Spawn;
use sr71::*;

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

fn lbh(kg_s: f64) -> f64 {
    kg_s / LB * 3600.0
}

#[test]
fn engine_sea_level_static_thrust() {
    let veh = vehicle();
    let sl = air::standard(0.0).unwrap();
    let max = veh.propulsion.side(0.0, sl.temperature, sl.pressure, 1.0, 1.0, &InletCondition::STARTED);
    check(
        "J58 sea-level static thrust, maximum afterburner",
        32_000.0,
        max.thrust / 4.448_22,
        0.03,
        true,
        Expect::Calibration,
        "lbf",
        "NTRS 20110013567 sec. II.B",
    );
}

#[test]
fn compressor_inlet_temperature_limit_line() {
    // Figure 5-4: Mach for 427 C CIT against ambient temperature. The recovery factor was fitted to these points.
    let worst = [(3.0, -20.0), (3.2, -39.5), (3.3, -49.0)]
        .iter()
        .map(|(mach, ambient)| {
            let t = ambient + 273.15;
            (t * (1.0 + 0.2 * simcore::sr71::propulsion::CIT_RECOVERY * mach * mach) - 273.15 - 427.0f64).abs()
        })
        .fold(0.0, f64::max);
    check(
        "CIT at the 427 C line of figure 5-4, worst of 3 points",
        0.0,
        worst,
        2.0,
        false,
        Expect::Calibration,
        "C",
        "T.O. SR-71A-1 fig 5-4",
    );
}

/// Best (lowest) cruise fuel flow over altitude for a weight, Mach and day; and that altitude in feet.
fn best_cruise<E: simcore::env::Env>(env: &E, weight_lb: f64, mach: f64) -> (f64, f64, f64) {
    let veh = vehicle();
    let mut best = (f64::INFINITY, 0.0, 0.0);
    for kft in (66..=88).map(|k| k as f64) {
        let s0 = cruising(kft * 1000.0 * FT, mach, weight_lb, 0.75);
        // Keep within the minimum airspeed of the manual (310 KEAS supersonic).
        if air(env, &s0).keas() / KT < 310.0 {
            continue;
        }
        if let Some((s, u, _)) = trim(&veh, env, &s0, GearLever::Up) {
            let e = evaluate(&veh, env, &s, &u);
            let ff = lbh(e.sides[0].fuel + e.sides[1].fuel);
            if ff < best.0 {
                best = (ff, kft * 1000.0, air(env, &s).keas() / KT);
            }
        }
    }
    best
}

#[test]
fn cruise_fuel_flow_and_specific_range() {
    let (env, _) = edwards();
    let (ff30, h30, _) = best_cruise(&env, 100_000.0, 3.0);
    let (ff315, h315, _) = best_cruise(&env, 100_000.0, 3.15);
    println!("best cruise at 100 000 lb: Mach 3.0 at {h30:.0} ft, Mach 3.15 at {h315:.0} ft");
    let src = "Merlin AIAA 2009-1522 (NTRS 20090007797), from the manual's range charts";
    check("cruise fuel flow, Mach 3.0, 100 000 lb, standard day", 38_000.0, ff30, 0.03, true, Expect::Calibration, "lb/h", src);
    check("cruise fuel flow, Mach 3.15, 100 000 lb, standard day", 36_000.0, ff315, 0.05, true, Expect::Pass, "lb/h", src);
    // Maximum specific range at Mach 3.2, standard day. The weight is not stated: the model's best specific range is
    // given at 120 000, 100 000 and 75 000 lb, and the check is that the published value lies within that span.
    let sr = |w: f64| {
        let (ff, h, _) = best_cruise(&env, w, 3.2);
        3.2 * air::standard(h * FT).unwrap().speed_of_sound() / KT / ff * 1000.0
    };
    let (heavy, mid, light) = (sr(120_000.0), sr(100_000.0), sr(75_000.0));
    println!("best specific range at Mach 3.2: {heavy:.1} (120 000 lb), {mid:.1} (100 000 lb), {light:.1} (75 000 lb) nmi/1000 lb");
    let inside = if (heavy..=light).contains(&54.1) { 54.1 } else { mid };
    check(
        "maximum specific range, Mach 3.2 (inside the model's 120 000-75 000 lb span)",
        54.1,
        inside,
        0.0,
        false,
        Expect::Pass,
        "nmi/1000 lb",
        src,
    );
}

#[test]
fn cruise_fuel_flow_on_warm_and_cold_days() {
    let (earth, _) = edwards();
    let src = "Merlin AIAA 2009-1522, from the manual's range charts";
    let hot = OffStandard { earth: earth.clone(), delta_t: 10.0 };
    let cold = OffStandard { earth, delta_t: -10.0 };
    let (ffh, ..) = best_cruise(&hot, 100_000.0, 3.0);
    let (ffc, ..) = best_cruise(&cold, 100_000.0, 3.0);
    check("cruise fuel flow at 100 000 lb, standard +10 C (Mach 3.0)", 44_000.0, ffh, 0.10, true, Expect::Miss, "lb/h", src);
    check("cruise fuel flow at 100 000 lb, standard -10 C (Mach 3.0)", 35_000.0, ffc, 0.10, true, Expect::Pass, "lb/h", src);
}

/// Level acceleration at constant altitude from `mach0` to `keas_end`, holding altitude with a pitch loop.
fn level_acceleration(weight_lb: f64, height_ft: f64, mach0: f64, keas_end: f64) -> (f64, f64, f64) {
    let veh = vehicle();
    let (env, _) = edwards();
    let s0 = airborne(height_ft * FT, mach0, weight_lb, 0.8);
    let (mut s, u0, _) = trim(&veh, &env, &s0, GearLever::Up).expect("trims at the start");
    let (w0, p0) = (weight_lb, s.body.motion.pos);
    let mut seconds: f64 = 0.0;
    let h0 = height_ft * FT;
    while air(&env, &s).keas() / KT < keas_end && seconds < 900.0 {
        // T.O. SR-71A-1 fig 2-7 uses minimum afterburner below Mach 0.9 and maximum above. At 140 000 lb and
        // 25 000 ft the model cannot accelerate on minimum afterburner (thrust 21 400 lbf against 22 800 lbf of drag at
        // Mach 0.75: see README), so maximum afterburner is used throughout.
        let power = 1.0;
        let (_, pitch, _) = level_pitch(&env, &s);
        let climb = (s.body.motion.vel - env.locate(simcore::time::Time::at(s.body.tick, dt(), 0.0), s.body.motion.pos).frame_velocity)
            .dot(s.body.motion.pos.unit().unwrap());
        let target = 0.04 + (h0 - height(&env, &s)) * 0.0004 - climb * 0.01;
        let stick = u0.pitch.get() + (target - pitch) * 2.0 - s.body.motion.omega.y * 1.5;
        let u = controls(stick, -level_roll(&env, &s) * 2.0, 0.0, power);
        s = fly(&veh, &env, s, 0.25, |_| u);
        seconds += 0.25;
    }
    let distance = (s.body.motion.pos - p0).norm() / 1852.0;
    (w0 - weight_lb_of(&s), seconds / 60.0, distance)
}

fn weight_lb_of(s: &simcore::sr71::State) -> f64 {
    s.body.mass.mass / LB
}

/// Roll, pitch, heading of the body relative to local level.
fn level_pitch<E: simcore::env::Env>(env: &E, s: &simcore::sr71::State) -> (f64, f64, f64) {
    let local = env.locate(simcore::time::Time::at(s.body.tick, dt(), 0.0), s.body.motion.pos);
    s.body.motion.att.then(local.ned.inverse()).euler()
}
fn level_roll<E: simcore::env::Env>(env: &E, s: &simcore::sr71::State) -> f64 {
    level_pitch(env, s).0
}

#[test]
fn transonic_level_acceleration_at_25000_ft() {
    let (fuel_used, minutes, nmi) = level_acceleration(140_000.0, 25_000.0, 0.75, 450.0);
    let src = "T.O. SR-71A-1 fig 2-7 (140 000 lb, Mach 0.75 to 450 KEAS, standard day)";
    check("transonic level acceleration at 25 000 ft: fuel", 5_500.0, fuel_used, 0.15, true, Expect::Miss, "lb", src);
    check("transonic level acceleration at 25 000 ft: time", 3.6, minutes, 0.15, true, Expect::Miss, "min", src);
    check("transonic level acceleration at 25 000 ft: distance", 36.0, nmi, 0.15, true, Expect::Pass, "nmi", src);
}

#[test]
fn transonic_excess_thrust_at_30000_ft() {
    // Flight-measured excess thrust in level accelerations at 30 000 ft (NASA/TM-1998-206565 fig 11), about
    // 6 500 to 8 500 lbf between Mach 1.05 and 1.15. Weight not given: 115 000 lb assumed.
    let veh = vehicle();
    let (env, _) = edwards();
    let s0 = airborne(30_000.0 * FT, 1.1, 115_000.0, 1.0);
    let (s, mut u, _) = trim(&veh, &env, &s0, GearLever::Up).expect("trims");
    let mut full = s;
    full.body.stores[fuel::TANKS] = 1.0;
    full.body.stores[fuel::TANKS + 1] = 1.0;
    u.power = [lever(1.0), lever(1.0)];
    let e = evaluate(&veh, &env, &full, &u);
    let v = air(&env, &full).velocity.unit().unwrap();
    let along = e.wrench.force.dot(v) / 4.448_22;
    check(
        "excess thrust, level, 30 000 ft, Mach 1.1",
        7_000.0,
        along,
        0.25,
        true,
        Expect::Calibration,
        "lbf",
        "NASA/TM-1998-206565 fig 11",
    );
}

#[test]
fn climb_on_the_450_keas_schedule() {
    // Mach 1.25 at 30 000 ft to Mach 3.0 at 70 000 ft at 135 000 lb: 16 000 lb (10 C cold) to 28 000 lb (10 C warm)
    // (Merlin, from the manual). Standard day lies between; flown here with the autopilot's climb schedule.
    let veh = vehicle();
    let (env, _) = edwards();
    let s0 = airborne(30_000.0 * FT, 1.25, 135_000.0, 1.0);
    let (s, u, _) = trim(&veh, &env, &s0, GearLever::Up).expect("trims");
    let w0 = weight_lb_of(&s);
    let mut reached = None;
    let (end, _) = fly_law(&veh, &env, s, 1500.0, |st, t| {
        let a = air(&env, st);
        if reached.is_none() && a.mach() >= 2.995 && height(&env, st) > 68_000.0 * FT {
            reached = Some((t, w0 - weight_lb_of(st), height(&env, st) / FT));
        }
        let mut c = u;
        c.power = [lever(1.0), lever(1.0)];
        // Heading hold keeps the wings level (the spiral mode is slowly divergent without it).
        Pilot {
            controls: c,
            sas: true,
            mode: law::Mode::Climb,
            heading_hold: true,
            target_heading: 0.0,
            target_pitch: 0.0,
            target_mach: 3.0,
        }
    });
    let (minutes, fuel_used, ft) = reached.map(|(t, f, h)| (t / 60.0, f, h)).unwrap_or((f64::NAN, f64::NAN, f64::NAN));
    println!(
        "climb ended {:?} at Mach {:.2}, {:.0} ft; reached Mach 3 above 68 000 ft after {minutes:.1} min at {ft:.0} ft",
        end.status,
        air(&env, &end).mach(),
        height(&env, &end) / FT
    );
    // Conners (NASA TM-104330 fig 10 and text): on the 450 KEAS schedule, Mach 0.75 at 25 000 ft to Mach 3 at
    // 70 000 ft takes about 18.6 min (the 500 KEAS schedule's 4.1 min saving is 22 %), the transonic part by the
    // climb-and-dive. Here: the measured level acceleration's time plus this climb.
    let (_, transonic, _) = level_acceleration(140_000.0, 25_000.0, 0.75, 450.0);
    check(
        "time, Mach 0.75 / 25 000 ft to Mach 3 / 70 000 ft on the 450 KEAS schedule",
        18.6,
        transonic + minutes,
        0.20,
        true,
        Expect::Pass,
        "min",
        "Conners, NASA TM-104330 fig 10",
    );
    check(
        "fuel to climb, Mach 1.25 / 30 000 ft to Mach 3.0 / 70 000 ft, 135 000 lb",
        22_000.0,
        fuel_used,
        0.30,
        true,
        Expect::Calibration,
        "lb",
        "Merlin AIAA 2009-1522 (16 000 to 28 000 lb for -10 to +10 C)",
    );
}

#[test]
fn take_off_speed_and_attitude() {
    // Normal take-off: rotate to 8-10 deg and lift off at the computed take-off speed, 210 KIAS on the manual's
    // normal-events chart (fig 2-6; weight not stated, the appendix with the speed schedule is not in the scan).
    let veh = vehicle();
    let (env, anchor) = edwards();
    let s0 = spawn(&env, &anchor, Spawn::Parked, &fuel_for_weight(100_000.0), 0.0);
    let mut lift = None;
    let mut t = 0usize;
    let mut ground_run = 0.0;
    let end = fly(&veh, &env, s0, 60.0, |s| {
        t += 1;
        let frame = env.locate(simcore::time::Time::at(s.body.tick, dt(), 0.0), s.body.motion.pos).frame_velocity;
        ground_run += (s.body.motion.vel - frame).norm() / HZ as f64;
        let a = air(&env, s);
        let kias = calibrated_airspeed(a.pressure, a.mach()) / KT;
        let (_, pitch, _) = level_pitch(&env, s);
        let e = evaluate(&veh, &env, s, &simcore::sr71::controls::Controls::PARKED);
        if lift.is_none() && e.contacts == 0 && t > 240 {
            lift = Some((kias, ground_run / FT, pitch.to_degrees()));
        }
        // Rotate from 190 KIAS toward 9 deg pitch.
        let target = if kias > 190.0 { 9.0f64.to_radians() } else { 0.0 };
        let stick = if kias > 190.0 { ((target - pitch) * 4.0 - s.body.motion.omega.y * 2.0).clamp(-1.0, 1.0) } else { 0.0 };
        let mut u = controls(stick, 0.0, 0.0, 1.0);
        u.gear = GearLever::Down;
        u
    });
    let (kias, feet, pitch) = lift.unwrap_or((f64::NAN, f64::NAN, f64::NAN));
    println!("take-off at 100 000 lb: lift-off {kias:.0} KIAS after {feet:.0} ft at {pitch:.1} deg pitch; status {:?}", end.status);
    check("lift-off speed at 100 000 lb, 9 deg pitch", 210.0, kias, 0.10, true, Expect::Pass, "KIAS", "T.O. SR-71A-1 fig 2-6");
}

#[test]
fn final_approach_angle_of_attack() {
    // Final approach at 175 KIAS with 10 000 lb of fuel or less, "angle of attack will be approximately 10 degrees"
    // (T.O. SR-71A-1 section II, fig 2-17). Trimmed out of ground effect, gear down.
    let veh = vehicle();
    let (env, _) = edwards();
    let w = fuel::ZERO_FUEL_LB + 10_000.0;
    let h = 2_000.0 * FT;
    let kias = 175.0 * KT;
    // At this height calibrated and true airspeed differ by the density ratio.
    let a = air::standard(h).unwrap();
    let tas = kias * (air::RHO0 / a.density).sqrt();
    let s0 = airborne(h, tas / a.speed_of_sound(), w, 0.5);
    let (s, _, _) = trim(&veh, &env, &s0, GearLever::Down).expect("trims on approach");
    let alpha = air(&env, &s).alpha().to_degrees();
    check(
        "final approach angle of attack, 175 KIAS, 10 000 lb fuel",
        10.0,
        alpha,
        1.5,
        false,
        Expect::Miss,
        "deg",
        "T.O. SR-71A-1 sec. II, fig 2-17",
    );
}

#[test]
fn turn_at_the_cruise_bank_limit() {
    // 45 deg bank is the manual's limit above FL700 with automatic inlets (section V); the load factor of a level 45 deg
    // turn, 1.41 g, is inside the 1.5 g limit at Mach 2.6-3.2. Radius is V^2 / (g tan 45).
    let veh = vehicle();
    let (env, _) = edwards();
    let s0 = cruising(74_000.0 * FT, 3.0, 100_000.0, 0.8);
    let (s, u, _) = trim(&veh, &env, &s0, GearLever::Up).expect("trims");
    let v = air(&env, &s).speed();
    let radius = v * v / (G0 * 1.0) / 1852.0;
    // Can it hold altitude in the turn? Load factor and angle of attack needed, at maximum afterburner.
    let n = 2.0f64.sqrt();
    let alpha_level = air(&env, &s).alpha().to_degrees();
    let e = evaluate(&veh, &env, &s, &u);
    let cn_needed = e.coefficients.cn * n;
    let alpha_turn = alpha_level + (cn_needed - e.coefficients.cn) / veh.aero.cn_alpha(3.0);
    println!("45 deg turn at Mach 3.0, 74 000 ft: radius {radius:.1} nmi, angle of attack {alpha_turn:.1} deg (level {alpha_level:.1})");
    check(
        "angle of attack in a level 45 deg turn at Mach 3.0 within the 8 deg limit",
        8.0,
        alpha_turn.max(8.0),
        0.0,
        false,
        Expect::Pass,
        "deg",
        "T.O. SR-71A-1 sec. V",
    );
}

#[test]
fn static_margin_against_mach() {
    let veh = vehicle();
    // Neutral point aft of 25 % MAC by -Cm_alpha / CN_alpha.
    let margin = |m: f64| -veh.aero.cm_alpha(m) / veh.aero.cn_alpha(m) * 100.0;
    for m in [0.6, 0.9, 1.2, 1.5, 2.0, 2.5, 3.0, 3.2] {
        println!("static margin at 25 % MAC, Mach {m}: {:.1} % MAC (neutral point {:.1} % MAC)", margin(m), 25.0 + margin(m));
    }
    // TP-2002 p. 6: "slightly positive at Mach 3.2 with the c.g. at 0.25 c"; manual: subsonic c.g. forward of 22 %.
    check(
        "static margin at Mach 3.2, c.g. 25 % (slightly positive)",
        2.0,
        margin(3.2),
        2.0,
        false,
        Expect::Pass,
        "% MAC",
        "NASA/TP-2002-210718 p. 6",
    );
    check(
        "subsonic neutral point (Mach 0.6) forward of 25 %, aft of the 22 % c.g. limit",
        23.0,
        25.0 + margin(0.6),
        1.5,
        false,
        Expect::Pass,
        "% MAC",
        "TP-2002 fig 16b; T.O. sec. V",
    );
}

#[test]
fn centre_of_gravity_path_off_the_tanker() {
    let (_, path) = sequenced(62_000.0, 3.0);
    let at = |w: f64| path.iter().min_by(|a, b| (a.0 - w).abs().total_cmp(&(b.0 - w).abs())).map(|p| p.1).unwrap_or(f64::NAN);
    let src = "T.O. SR-71A-1 fig 1-33 (supersonic cruise, automatic sequencing)";
    check("c.g. with full fuel off the tanker (141 000 lb)", 19.5, at(141_000.0), 0.3, false, Expect::Calibration, "% MAC", src);
    check("c.g. at 118 000 lb (tank 1 at its shutoff level)", 24.4, at(118_000.0), 0.6, false, Expect::Pass, "% MAC", src);
    check("c.g. at 90 000 lb (held near 25 %)", 24.6, at(90_000.0), 0.6, false, Expect::Pass, "% MAC", src);
    check(
        "c.g. moves aft about 1 % per 5 000 lb after refuelling",
        1.0,
        (at(131_000.0) - at(141_000.0)) / 2.0,
        0.3,
        false,
        Expect::Miss,
        "% per 5000 lb",
        "T.O. SR-71A-1 sec. II",
    );
}

#[test]
fn inertia_against_weight() {
    let slug_ft2 = 14.593_903 * FT * FT;
    let at = |w_lb: f64| {
        let load = sequenced(w_lb, 0.9).0;
        match fuel::mass(&load.tanks()).1.inertia {
            simkernel::body::Inertia::Symmetric { moments, .. } => (moments.x / slug_ft2, moments.y / slug_ft2, moments.z / slug_ft2),
            simkernel::body::Inertia::Principal(m) => (m.x / slug_ft2, m.y / slug_ft2, m.z / slug_ft2),
        }
    };
    let src = "NASA/TP-2002-210718 fig 7";
    let (_, iy140, iz140) = at(140_000.0);
    check("Iy at 140 000 lb", 1.83e6, iy140, 0.03, true, Expect::Calibration, "slug ft2", src);
    check("Iz at 140 000 lb", 2.07e6, iz140, 0.03, true, Expect::Calibration, "slug ft2", src);
    let (ix100, iy100, iz100) = at(100_000.0);
    check("Iy at 100 000 lb", 1.33e6, iy100, 0.08, true, Expect::Pass, "slug ft2", src);
    check("Iz at 100 000 lb", 1.55e6, iz100, 0.08, true, Expect::Pass, "slug ft2", src);
    check("Ix at 100 000 lb", 0.235e6, ix100, 0.10, true, Expect::Pass, "slug ft2", src);
}

/// Damped natural frequency and damping from successive peaks of a response.
fn modal(xs: &[f64], dt: f64) -> (f64, f64) {
    // Successive extrema of either sign: half a period apart, amplitude ratio the half-cycle decrement.
    let top = xs.iter().fold(0.0f64, |a, b| a.max(b.abs()));
    let extrema: Vec<(usize, f64)> = (1..xs.len() - 1)
        .filter(|&i| (xs[i] - xs[i - 1]) * (xs[i + 1] - xs[i]) <= 0.0 && xs[i].abs() > 0.02 * top && xs[i] != xs[i - 1])
        .map(|i| (i, xs[i]))
        .collect();
    if extrema.len() < 2 {
        return (f64::NAN, f64::NAN);
    }
    let period = 2.0 * (extrema[1].0 - extrema[0].0) as f64 * dt;
    let dec = 2.0 * (extrema[0].1.abs() / extrema[1].1.abs()).ln();
    let zeta = dec / (4.0 * std::f64::consts::PI.powi(2) + dec * dec).sqrt();
    (2.0 * std::f64::consts::PI / period / (1.0 - zeta * zeta).sqrt(), zeta)
}

#[test]
fn dutch_roll_and_short_period_at_mach_3() {
    // The YF-12 (the SR-71's interceptor sibling: same wing, inlets and engines, different nose) is the only published
    // source: cruise, SAS off, inlets fixed: Dutch roll 1.00 rad/s and damping 0.06; SAS on 1.36 rad/s, 0.43
    // (NASA CP-001 pt 1, NTRS 19770011063, table II). Short period SAS off at Mach 2.9 and 72 000 ft: roots
    // -0.17 +- 1.16j, i.e. 1.17 rad/s and damping 0.145 (NASA TP-1107, NTRS 19780004157).
    let veh = vehicle();
    let (env, _) = edwards();
    let s0 = cruising(74_000.0 * FT, 3.0, 100_000.0, 0.75);
    let (s, u, _) = trim(&veh, &env, &s0, GearLever::Up).expect("trims");
    let dt = 1.0 / HZ as f64;
    let mut beta = Vec::new();
    let mut t = 0;
    fly(&veh, &env, s, 40.0, |st| {
        t += 1;
        beta.push(air(&env, st).beta());
        let mut c = u;
        if t < 60 {
            c.yaw = axis(0.3);
        }
        c
    });
    let (w_off, z_off) = modal(&beta[200..], dt);
    let mut alpha = Vec::new();
    let base = air(&env, &s).alpha();
    let mut t = 0;
    fly(&veh, &env, s, 15.0, |st| {
        t += 1;
        alpha.push(air(&env, st).alpha() - base);
        let mut c = u;
        if t < 30 {
            c.pitch = axis(u.pitch.get() + 0.2);
        }
        c
    });
    let (w_sp, z_sp) = modal(&alpha[40..], dt);
    let mut beta_on = Vec::new();
    fly_law(&veh, &env, s, 30.0, |st, tt| {
        beta_on.push(air(&env, st).beta());
        let mut c = u;
        if tt < 0.5 {
            c.yaw = axis(0.3);
        }
        Pilot {
            controls: c,
            sas: true,
            mode: law::Mode::Off,
            heading_hold: false,
            target_heading: 0.0,
            target_pitch: 0.0,
            target_mach: 0.0,
        }
    });
    let (w_on, z_on) = modal(&beta_on[10..], CALL_TICKS as f64 * dt);
    let yf12 = "YF-12 flight, NASA CP-001 pt 1 table II (YF-12, not SR-71)";
    check("Dutch roll frequency, Mach 3.0 cruise, SAS off", 1.00, w_off, 0.15, true, Expect::Pass, "rad/s", yf12);
    check("Dutch roll damping, Mach 3.0 cruise, SAS off", 0.06, z_off, 0.06, false, Expect::Pass, "", yf12);
    check("short-period frequency, Mach 2.9-3.0, SAS off", 1.17, w_sp, 0.15, true, Expect::Pass, "rad/s", "YF-12 flight, NASA TP-1107");
    check("short-period damping, Mach 2.9-3.0, SAS off", 0.145, z_sp, 0.05, false, Expect::Pass, "", "YF-12 flight, NASA TP-1107");
    check("Dutch roll frequency, Mach 3.0 cruise, SAS on (gains tuned to it)", 1.36, w_on, 0.25, true, Expect::Calibration, "rad/s", yf12);
    check("Dutch roll damping, Mach 3.0 cruise, SAS on (gains tuned to it)", 0.43, z_on, 0.15, false, Expect::Calibration, "", yf12);
}

#[test]
fn sas_call_rate() {
    // The call-rate decision for the extension. The law is written for a call every 1/30 s (its filters' time step);
    // a host that cannot keep up drops calls and holds the last answer longer. Measured here: the SAS-on Dutch roll at
    // Mach 3 with the law asked every 4 ticks (30 Hz, the design rate), every 8 (15 Hz) and every 12 (10 Hz).
    let veh = vehicle();
    let (env, _) = edwards();
    let s0 = cruising(74_000.0 * FT, 3.0, 100_000.0, 0.75);
    let (s, u, _) = trim(&veh, &env, &s0, GearLever::Up).expect("trims");
    let mut rows = Vec::new();
    for every in [4u64, 8, 12] {
        let mut beta = Vec::new();
        fly_law_every(&veh, &env, s, 30.0, every, |st, tt| {
            beta.push(air(&env, st).beta());
            let mut c = u;
            if tt < 0.5 {
                c.yaw = axis(0.3);
            }
            Pilot {
                controls: c,
                sas: true,
                mode: law::Mode::Off,
                heading_hold: false,
                target_heading: 0.0,
                target_pitch: 0.0,
                target_mach: 0.0,
            }
        });
        let skip = (40 / every) as usize;
        let (w, z) = modal(&beta[skip..], every as f64 / HZ as f64);
        println!("SAS on, law asked every {every} ticks ({:.0} Hz): Dutch roll {w:.3} rad/s, damping {z:.3}", HZ as f64 / every as f64);
        rows.push((every, w, z));
    }
    // At the design rate the SAS damps as tabulated above; halving the rate must not undo it.
    assert!(rows[0].2 > 0.3 && rows[1].2 > 0.2, "{rows:?}");
}

#[test]
fn phugoid_at_mach_2_9() {
    // YF-12 at Mach 2.9 and 72 000 ft, inlets fixed, pitch SAS off: phugoid period 151 s, neutrally damped
    // (NASA TP-1107, NTRS 19780004157).
    let veh = vehicle();
    let (env, _) = edwards();
    let s0 = cruising(72_000.0 * FT, 2.9, 100_000.0, 0.75);
    let (s, mut u, _) = trim(&veh, &env, &s0, GearLever::Up).expect("trims");
    let h0 = height(&env, &s);
    let mut heights = Vec::new();
    let mut t = 0;
    let pitch = u.pitch;
    fly(&veh, &env, s, 400.0, |st| {
        t += 1;
        if t % 120 == 0 {
            heights.push(height(&env, st) - h0);
        }
        u.pitch = if t < 240 { axis(pitch.get() - 0.05) } else { pitch };
        u
    });
    // Period from successive maxima of the height change (sampled each second); the speed drifts slowly as the
    // trim is not exact, the height oscillation is clean.
    let maxima: Vec<usize> =
        (5..heights.len() - 5).filter(|&i| (i - 5..=i + 5).all(|j| heights[j] <= heights[i]) && heights[i] > 0.0).collect();
    let period = if maxima.len() >= 2 { (maxima[1] - maxima[0]) as f64 } else { f64::NAN };
    println!("phugoid at Mach 2.9: period {period:.0} s (height maxima at {maxima:?} s)");
    check("phugoid period, Mach 2.9, 72 000 ft", 151.0, period, 0.20, true, Expect::Pass, "s", "YF-12 flight, NASA TP-1107");
}

#[test]
fn inlet_unstart_at_mach_2_7_with_sas_on() {
    // YF-12 at about Mach 2.7, SAS on, automatic inlets (NASA CP-001 pt 1, NTRS 19770011063, fig 4 and text):
    // longitudinal acceleration falls by about 0.2 g in the first second; roll rate peaks above 10 deg/s, yaw rate about
    // 3.5 deg/s, sideslip about 1.3 deg; the inlet restarts in 0.5 s. The flight manual: compressor inlet pressure falls
    // "toward 4 psi". The spill drag was calibrated to the 0.2 g; the lateral response is a check.
    let veh = vehicle();
    let (env, _) = edwards();
    let s0 = cruising(71_000.0 * FT, 2.7, 105_000.0, 0.8);
    let (s, u, _) = trim(&veh, &env, &s0, GearLever::Up).expect("trims");
    let base_ax = evaluate(&veh, &env, &s, &u).wrench.force.x / s.body.mass.mass / G0;
    let (mut min_ax, mut peak_p, mut peak_r, mut peak_beta, mut min_cip) = (f64::INFINITY, 0.0f64, 0.0f64, 0.0f64, f64::INFINITY);
    let mut restarted = None;
    let mut t_last = 0.0;
    fly_law(&veh, &env, s, 12.0, |st, t| {
        let mut c = u;
        c.unstart = if t >= 1.0 { UnstartTest::Left } else { UnstartTest::None };
        if t > 1.0 {
            let e = evaluate(&veh, &env, st, &c);
            let ax = e.wrench.force.x / e.mass.mass / G0;
            if t < 2.0 {
                min_ax = min_ax.min(ax);
                min_cip = min_cip.min(e.sides[0].cip);
            }
            peak_p = peak_p.max(st.body.motion.omega.x.abs().to_degrees());
            peak_r = peak_r.max(st.body.motion.omega.z.abs().to_degrees());
            peak_beta = peak_beta.max(air(&env, st).beta().abs().to_degrees());
            if restarted.is_none() && matches!(st.discrete.inlets[0], InletState::Recovering { .. }) {
                restarted = Some(t - 1.0);
            }
        }
        t_last = t;
        Pilot {
            controls: c,
            sas: true,
            mode: law::Mode::Off,
            heading_hold: false,
            target_heading: 0.0,
            target_pitch: 0.0,
            target_mach: 0.0,
        }
    });
    let src = "YF-12 flight, NASA CP-001 pt 1 fig 4 (YF-12, not SR-71)";
    check(
        "unstart: drop in longitudinal acceleration in the first second",
        0.2,
        base_ax - min_ax,
        0.05,
        false,
        Expect::Calibration,
        "g",
        src,
    );
    check("unstart: peak roll rate, SAS on", 12.0, peak_p, 0.5, true, Expect::Miss, "deg/s", src);
    check("unstart: peak yaw rate, SAS on", 3.5, peak_r, 0.5, true, Expect::Miss, "deg/s", src);
    check("unstart: peak sideslip, SAS on", 1.3, peak_beta, 0.5, true, Expect::Miss, "deg", src);
    check("unstart: restart captured after", 0.5, restarted.unwrap_or(f64::NAN), 0.05, false, Expect::Calibration, "s", "NTRS 19770011073");
    let _ = min_cip;
    // The manual's "toward 4 psi" is for an unstart at cruise: Mach 3.2 and 78 000 ft.
    let a = air::standard(78_000.0 * FT).unwrap();
    let unstarted = InletCondition { unstarted: 1.0, spike_forward: 0.381, bypass: 1.0 };
    let side = veh.propulsion.side(3.2, a.temperature, a.pressure, 0.75, 1.0, &unstarted);
    check(
        "unstart at Mach 3.2: compressor inlet pressure falls toward 4 psi",
        4.0,
        side.cip / 6894.76,
        0.25,
        true,
        Expect::Miss,
        "psi",
        "T.O. SR-71A-1 sec. III",
    );
}

#[test]
fn thrust_split_at_mach_3_2() {
    // Commonly quoted for the SR-71 at Mach 3.2: inlet 54 %, engine 17 %, ejector 29 % of the thrust. FROM MEMORY,
    // UNVERIFIED (no source obtained here); Conners (NASA TM-104330 p. 4) says only that at design cruise "most of the
    // net propulsive force derives from flow compression pressure on the forward facing surfaces of the spike".
    let veh = vehicle();
    let a = air::standard(78_000.0 * FT).unwrap();
    let side = veh.propulsion.side(3.2, a.temperature, a.pressure, 0.75, 1.0, &InletCondition::STARTED);
    let (i, e, n) = (side.inlet_force / side.thrust, side.engine_force / side.thrust, side.nozzle_force / side.thrust);
    println!("model's control-volume split at Mach 3.2: inlet {:.0} %, engine {:.0} %, nozzle {:.0} %", i * 100.0, e * 100.0, n * 100.0);
    // Not a validation: the split depends on where the stations are put (duct Mach 0.4 assumed), and the reference
    // figure is unverified. The inlet's share is positive at cruise and negative (lip suction) at take-off.
    let sl = air::standard(0.0).unwrap();
    let static_side = veh.propulsion.side(0.0, sl.temperature, sl.pressure, 1.0, 1.0, &InletCondition::STARTED);
    println!("same split at sea-level static: inlet {:.0} %", static_side.inlet_force / static_side.thrust * 100.0);
    assert!(i > 0.0 && i > static_side.inlet_force / static_side.thrust);
}
