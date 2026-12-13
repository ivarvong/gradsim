//! How the aircraft moves, checked against first principles and sign conventions.
#![allow(clippy::disallowed_methods)] // tests compare, they do not need bit-portability
mod common;
use common::*;
use simcore::snapshot::Snapshot;
use simcore::world::Spawn;

/// Fly open-loop and record a snapshot every tick.
fn trace(seconds: f64, start: Spawn, law: impl Fn(f64) -> simcore::controls::Controls) -> Vec<Snapshot> {
    trace_with(seconds, start, |t, _| law(t))
}

/// Fly with a law that also sees the snapshot, and record a snapshot every tick.
fn trace_with(seconds: f64, start: Spawn, law: impl Fn(f64, &Snapshot) -> simcore::controls::Controls) -> Vec<Snapshot> {
    let veh = vehicle();
    let (env, anchor) = kffa();
    let mut s = spawn(&veh, &env, &anchor, start);
    (0..(seconds * HZ as f64) as u64)
        .map(|i| {
            let snap = look(&veh, &env, &anchor, &s);
            s = step(&veh, &env, &s, &law(i as f64 / HZ as f64, &snap));
            snap
        })
        .collect()
}

fn cruise(speed: f64) -> (Spawn, f64) {
    let veh = vehicle();
    (
        Spawn::Airborne { height: 1500.0, speed },
        level_trim(
            &veh,
            speed,
            simcore::c172::mass::mass_props(&simcore::c172::mass::Loading::REFERENCE, [simcore::c172::mass::full_tank(); 2]).0.mass,
        )
        .1,
    )
}

#[test]
fn phugoid_period_matches_lanchester() {
    // Lanchester (1908): the long-period pitch oscillation has period pi * sqrt(2) * V / g,
    // whatever the aircraft. Controls fixed, power off, started 6 m/s fast.
    let v0 = 70.0 * KT;
    let (_, pitch) = cruise(v0);
    // Elevator fixed; the wings held level and the ball centred (the propeller's torque would otherwise turn it).
    let run = trace_with(150.0, Spawn::Airborne { height: 2500.0, speed: v0 + 6.0 }, |_, s| {
        let (roll, yaw) = level(s);
        analog(pitch, roll, yaw, 0.0)
    });
    let speeds: Vec<f64> = run.iter().skip(10 * HZ as usize).map(|s| s.true_airspeed).collect();
    let mean = speeds.iter().sum::<f64>() / speeds.len() as f64;
    let crossings: Vec<usize> = (1..speeds.len()).filter(|&i| speeds[i - 1] < mean && speeds[i] >= mean).collect();
    assert!(crossings.len() >= 3, "no oscillation found");
    let period = (crossings[crossings.len() - 1] - crossings[0]) as f64 / (crossings.len() - 1) as f64 / HZ as f64;
    let theory = core::f64::consts::PI * 2f64.sqrt() * mean / G;
    let swing = |part: &[f64]| part.iter().fold(0.0_f64, |m, x| m.max((x - mean).abs()));
    let (early, late) = (swing(&speeds[..speeds.len() / 3]), swing(&speeds[2 * speeds.len() / 3..]));
    println!("Phugoid at {:.0} kt: period {period:.1} s, Lanchester {theory:.1} s; amplitude {early:.1} -> {late:.1} m/s", mean / KT);
    // Lanchester's period assumes a pitch-stiff airplane. With the pitch stiffness identified from flight (NASA
    // CR-168912 and TM-80163, `tests/ident.rs`; Cm_alpha -0.74 at the reference centre of mass where the recalled set
    // had -1.35) the phugoid couples to the pitch and lengthens: 21.4 s against 18.0 (+19 %; +14 % before). Bound
    // widened from 15 % to 20 % for that reason (2026-12-12).
    assert!(((period - theory) / theory).abs() < 0.20);
    assert!(late < early, "phugoid should be damped");
}

#[test]
fn controls_move_the_aircraft_the_way_the_pilot_expects() {
    let (start, pitch) = cruise(90.0 * KT);
    let level = trace(2.0, start, |_| analog(pitch, 0.0, 0.0, 0.6));
    let right_stick = trace(2.0, start, |t| analog(pitch, if t < 1.0 { 0.5 } else { 0.0 }, 0.0, 0.6));
    let right_rudder = trace(2.0, start, |t| analog(pitch, 0.0, if t < 1.5 { 0.5 } else { 0.0 }, 0.6));
    let pull = trace(2.0, start, |_| analog(pitch + 0.2, 0.0, 0.0, 0.6));
    let last = |run: &[Snapshot]| *run.last().unwrap();
    let turned = |run: &[Snapshot]| (last(run).heading.degrees() - run[0].heading.degrees() + 540.0) % 360.0 - 180.0;
    println!(
        "After 2 s: right stick rolls {:+.1} deg; right rudder yaws {:+.1} deg with sideslip {:+.1} deg at 1.5 s; pull pitches {:+.1} deg",
        last(&right_stick).roll.degrees(),
        turned(&right_rudder),
        right_rudder[HZ as usize * 3 / 2].beta.degrees(),
        last(&pull).pitch.degrees() - last(&level).pitch.degrees()
    );
    // Hands off, the torque reaction and the slipstream roll the aircraft slowly left: the model has no aileron or
    // rudder trim and no rigging offsets (a real 172 is rigged to fly about hands-off in cruise).
    println!("hands off for 2 s at 60 % throttle: roll {:+.2} deg", last(&level).roll.degrees());
    assert!(last(&level).roll.degrees().abs() < 3.0, "should stay nearly wings level hands off for 2 s");
    assert!(last(&right_stick).roll.degrees() > 10.0);
    assert!(turned(&right_rudder) > 1.0);
    assert!(right_rudder[HZ as usize * 3 / 2].beta.degrees() < -1.0, "nose right means the air arrives from the left");
    assert!(last(&pull).pitch.degrees() - last(&level).pitch.degrees() > 3.0);
}

#[test]
fn dutch_roll_is_damped() {
    let (start, pitch) = cruise(90.0 * KT);
    let run = trace(14.0, start, |t| analog(pitch, 0.0, if t < 1.0 { 0.6 } else { 0.0 }, 0.6));
    let peak = |from: f64, to: f64| {
        run[(from * HZ as f64) as usize..(to * HZ as f64) as usize].iter().fold(0.0_f64, |m, s| m.max(s.beta.degrees().abs()))
    };
    let (early, late) = (peak(1.0, 3.0), peak(10.0, 14.0));
    println!("Sideslip after a rudder kick: {early:.1} deg peak, {late:.2} deg ten seconds later");
    assert!(early > 2.0 && late < 0.25 * early);
}

#[test]
fn roll_damping_collapses_past_the_stall() {
    // The autorotation criterion: below the stall a down-going wing gains lift and resists the roll.
    // Past it, the down-going wing's higher angle of attack loses lift instead, and damping is lost.
    // That is how spins begin, and it only appears when each strip has its own angle of attack.
    let veh = vehicle();
    let (_, stall) = cl_max(&veh);
    let damping = |alpha: f64| derivatives(&veh, 30.0, alpha).roll_p;
    let cruise = damping(0.05);
    let (worst, at) =
        (0..12).map(|i| stall + i as f64 * 0.01).map(|a| (damping(a), a)).fold((f64::MIN, 0.0), |b, x| if x.0 > b.0 { x } else { b });
    println!("Roll damping: {cruise:.2} in cruise, {worst:+.2} at {:.1} deg (stall is {:.1} deg)", at.to_degrees(), stall.to_degrees());
    assert!(cruise < -0.4);
    assert!(worst > 0.0, "roll damping should change sign somewhere just past the stall");
}
