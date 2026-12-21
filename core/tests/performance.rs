//! Whole-flight performance at 2400 lb, sea level, against the Cessna 172P handbook figures:
//! maximum speed 123 kt, climb 700 ft/min, takeoff ground roll 890 ft.
//! These are predictions. The parameters calibrated elsewhere are stall (wing cl_max), the fuselage drag (the
//! handbook's cruise speed at 66 % power) and the propeller (`tests/propeller.rs`).
#![allow(clippy::disallowed_methods)] // tests compare, they do not need bit-portability
mod common;
use common::*;
use simcore::snapshot::Snapshot;
use simcore::world::Spawn;

#[track_caller] // the row names the line that declared it (scripts/validation.mjs links it)
fn within(name: &str, got: f64, handbook: f64, tolerance: f64, unit: &str, item: &str, source: &str) {
    let off = (got - handbook) / handbook;
    println!("{name}: {got:.0} {unit}, handbook {handbook:.0} {unit} ({:+.0}%)", off * 100.0);
    let at = std::panic::Location::caller();
    println!(
        "VALIDATION | {item} | {handbook:.2} {unit} | {got:.2} {unit} | {:.0} % | {} | {source} | @ {}:{}",
        tolerance * 100.0,
        if off.abs() <= tolerance { "PASS" } else { "MISS" },
        at.file(),
        at.line()
    );
    assert!(off.abs() <= tolerance, "{name}: {got} is not within {:.0}% of {handbook}", tolerance * 100.0);
}

#[test]
fn takeoff_roll_and_climb() {
    let veh = vehicle();
    let (env, anchor) = kffa();
    // Handbook technique: full throttle, raise the nose at 55 kt to about 8 degrees, climb at 76 kt.
    let law = |s: &Snapshot| {
        // Rotation flown to an attitude, as a pilot does: about 8 degrees nose up, with whatever elevator it takes.
        let pitch = if s.contacts > 0 {
            if s.indicated_airspeed > 55.0 * KT {
                ((0.14 - s.pitch.radians()) * 4.0 + 0.35).clamp(-0.5, 1.0)
            } else {
                0.0
            }
        } else {
            let target = (0.14 + (s.indicated_airspeed - 76.0 * KT) * 0.02).clamp(0.03, 0.22);
            ((target - s.pitch.radians()) * 4.0 + 0.1).clamp(-0.5, 0.6)
        };
        let (roll, yaw_air) = level(s);
        let yaw = if s.contacts > 0 {
            let err = ((15.0_f64.to_radians() - s.heading.radians()) + core::f64::consts::PI).rem_euclid(2.0 * core::f64::consts::PI)
                - core::f64::consts::PI;
            (err * 2.5 - s.body_rate[2] * 1.5).clamp(-1.0, 1.0)
        } else {
            yaw_air
        };
        analog(pitch, roll, yaw, 1.0)
    };
    let mut s = spawn(&veh, &env, &anchor, Spawn::Parked);
    let mut liftoff = None;
    for _ in 0..40 * HZ {
        let snap = look(&veh, &env, &anchor, &s);
        if liftoff.is_none() && snap.contacts == 0 {
            liftoff = Some(snap.north.hypot(snap.east));
        }
        s = step(&veh, &env, &s, &law(&snap));
    }
    let a = look(&veh, &env, &anchor, &s);
    let b = look(&veh, &env, &anchor, &fly(&veh, &env, &anchor, s, 30.0, law));
    within(
        "Takeoff ground roll",
        liftoff.expect("never left the ground") / FT,
        890.0,
        0.20,
        "ft",
        "Take-off ground roll, flaps up, rotate at 55 KIAS, sea level, 2,400 lb",
        "1981 Model 172P Information Manual p. ii, Performance - Specifications: take-off ground roll 890 ft (NTSB docket item 40175286)",
    );
    within(
        "Rate of climb",
        (b.altitude - a.altitude) / 30.0 / FT * 60.0,
        700.0,
        0.15,
        "ft/min",
        "Rate of climb at Vy, sea level, flaps up, 2,400 lb",
        "POH fig. 5-7, p. 5-17: 700 FPM at S.L., 15 C, 2,400 lb, 76 KIAS (NTSB docket item 40478291); 1981 Model 172P Information Manual p. ii, Performance - Specifications: 700 FPM (item 40175286)",
    );
}

#[test]
fn maximum_level_speed() {
    let veh = vehicle();
    let (env, anchor) = kffa();
    let hold = |s: &Snapshot| {
        let (roll, yaw) = level(s);
        analog(((60.0 - s.agl) * 0.004 - s.vertical_speed * 0.03).clamp(-0.5, 0.5), roll, yaw, 1.0)
    };
    let s = fly(&veh, &env, &anchor, spawn(&veh, &env, &anchor, Spawn::Airborne { height: 60.0, speed: 55.0 }), 240.0, hold);
    // True airspeed at sea level standard. The measured blade's thrust at high advance ratio brings it inside 5 %.
    within(
        "Maximum level speed",
        look(&veh, &env, &anchor, &s).true_airspeed / KT,
        123.0,
        0.05,
        "kt",
        "Maximum level speed, sea level, full throttle (KTAS)",
        "1981 Model 172P Information Manual p. ii, Performance - Specifications: maximum at sea level 123 knots (NTSB docket item 40175286)",
    );
}

#[test]
fn calibrated_glide_ratio() {
    // The reference is the handbook's maximum-glide chart (fig. 3-1, p. 3-11 of the 30 May 1980 POH): 1.5 nm per
    // 1,000 ft, about 9.1:1, at 65 KIAS with the propeller windmilling.
    let veh = vehicle();
    let (env, anchor) = kffa();
    let glide = |kt: f64| {
        let law = move |s: &Snapshot| {
            let (roll, yaw) = level(s);
            analog(((kt * KT - s.indicated_airspeed) * -0.08 + 0.1).clamp(-1.0, 1.0), roll, yaw, 0.0)
        };
        let s0 = fly(&veh, &env, &anchor, spawn(&veh, &env, &anchor, Spawn::Airborne { height: 2000.0, speed: kt * KT }), 90.0, law);
        let a = look(&veh, &env, &anchor, &s0);
        let b = look(&veh, &env, &anchor, &fly(&veh, &env, &anchor, s0, 60.0, law));
        ((b.north - a.north).hypot(b.east - a.east) / (a.altitude - b.altitude), b.indicated_airspeed / KT)
    };
    let (best, at) = [60.0, 65.0, 70.0, 75.0].iter().map(|&k| glide(k)).fold((0.0, 0.0), |b, x| if x.0 > b.0 { x } else { b });
    // The honest band is the handbook's about 9:1 (engine dead, propeller windmilling), within 1. This
    // glide is flown with the engine idling, whose residual thrust flattens it, so it is a declared MISS here; the
    // engine-out glide is the validation table's row (`c172_validation.rs`, "Glide ratio at 65 KIAS").
    let miss = (best - 9.0).abs() > 1.0;
    println!(
        "VALIDATION | Best glide, throttle closed and engine idling | 9.00 :1 | {best:.2} :1 | 1 :1 | {} | C172P POH (30 May 1980) fig. 3-1, p. 3-11: 1.5 nm per 1,000 ft, windmilling (ManualsLib 2382555 page images); at {at:.0} kt | @ {}:{}",
        if miss { "MISS" } else { "PASS" },
        file!(),
        line!()
    );
    assert!(miss, "the idle glide now passes the 9:1 band: declare it a pass");
}
