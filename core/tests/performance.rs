//! Whole-flight performance at 2400 lb, sea level, against the Cessna 172P handbook figures:
//! maximum speed 123 kt, climb 700 ft/min, takeoff ground roll 890 ft.
//! These are predictions. The parameters calibrated elsewhere are stall (wing cl_max) and
//! glide (fuselage and windmilling-propeller drag); the thrust curve was set before these ran.
#![allow(clippy::disallowed_methods)] // tests compare, they do not need bit-portability
mod common;
use common::*;
use simcore::snapshot::Snapshot;
use simcore::world::Spawn;

fn within(name: &str, got: f64, handbook: f64, tolerance: f64, unit: &str) {
    let off = (got - handbook) / handbook;
    println!("{name}: {got:.0} {unit}, handbook {handbook:.0} {unit} ({:+.0}%)", off * 100.0);
    assert!(off.abs() <= tolerance, "{name}: {got} is not within {:.0}% of {handbook}", tolerance * 100.0);
}

/// A figure the model is known to miss: printed, and asserted to stay missed, so a change that fixes it is noticed.
fn miss(name: &str, got: f64, handbook: f64, tolerance: f64, unit: &str) {
    let off = (got - handbook) / handbook;
    println!("{name}: {got:.0} {unit}, handbook {handbook:.0} {unit} ({:+.0}%) MISS", off * 100.0);
    assert!(off.abs() > tolerance, "{name}: {got} is now within {:.0}% of {handbook}: declare it a pass", tolerance * 100.0);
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
        let (roll, yaw) = level(s);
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
    within("Takeoff ground roll", liftoff.expect("never left the ground") / FT, 890.0, 0.20, "ft");
    within("Rate of climb", (b.altitude - a.altitude) / 30.0 / FT * 60.0, 700.0, 0.15, "ft/min");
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
    // The handbook figure is true airspeed (KTAS), sea level standard. A known miss: the model is about 6 % fast
    // (thrust or drag at high speed; the drag is calibrated to the glide at 65-75 kt only). README, validation table.
    miss("Maximum level speed", look(&veh, &env, &anchor, &s).true_airspeed / KT, 123.0, 0.05, "kt");
}

#[test]
fn calibrated_glide_ratio() {
    // Calibrated, and the reference itself (about 9:1) is recalled rather than sourced.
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
    println!("Best glide: {best:.1}:1 at {at:.0} kt (propeller windmilling)");
    assert!((8.5..10.8).contains(&best));
}
