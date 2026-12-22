//! Failures as an instructor gives them (`fail.<name>`) or as a scenario draws them (`random_failures`), and the
//! checklists (`c172::checklist`) that cure or contain them. Each prints a VALIDATION row.
#![allow(clippy::disallowed_methods)] // tests compare, they do not need bit-portability
mod common;
use common::*;
use simcore::c172::scenario::{random_failures, Scenario};
use simcore::c172::systems::{System, Trigger};
use simcore::c172::{self, checklist, panel::id, State, C172};
use simcore::earth::Earth;
use simcore::snapshot::Snapshot;
use simcore::world::{Anchor, Spawn};

fn row(name: &str, source: &str, expected: &str, got: String, pass: bool) {
    println!("VALIDATION | failures | {name} | {source} | {expected} | {got} | {}", if pass { "PASS" } else { "FAIL" });
}

fn wire(s: &Snapshot, name: &str) -> f64 {
    simcore::snapshot::WIRE.iter().find(|(n, _)| *n == name).map(|(_, get)| get(s)).unwrap()
}

fn fail(s: &mut State, name: &str) {
    let i = c172::settable(&format!("fail.{name}")).unwrap();
    c172::set(s, i, 1, true).unwrap();
}

/// Run a checklist's panel steps in order.
fn run(s: &mut State, name: &str) {
    for step in checklist::named(name).unwrap().steps {
        if let Some((item, value)) = step.set {
            c172::set(s, item, value, true).unwrap();
        }
    }
}

fn cruise(scenario: &str) -> (C172, Earth, Anchor, State) {
    let veh = vehicle();
    let (_, anchor) = kffa();
    let sc = Scenario::parse(scenario).unwrap();
    let env = Earth::level(3.54).on_day(sc.day);
    let s = c172::spawn(&veh, &env, &anchor, Spawn::Airborne { height: 1500.0, speed: 100.0 * KT }, &sc);
    (veh, env, anchor, s)
}

fn hold(s: &Snapshot) -> simcore::controls::Controls {
    let (roll, yaw) = level(s);
    analog(0.0, roll, yaw, 0.75)
}

#[test]
fn random_failures_are_a_function_of_the_seed_and_fall_in_the_window() {
    let a = random_failures(3, 1800.0, 7, &c172::scenario::RANDOM_POOL);
    let b = random_failures(3, 1800.0, 7, &c172::scenario::RANDOM_POOL);
    let c = random_failures(3, 1800.0, 8, &c172::scenario::RANDOM_POOL);
    let times: Vec<f64> = a.iter().map(|f| if let Trigger::At(t) = f.trigger { t } else { -1.0 }).collect();
    let distinct = a.iter().map(|f| f.system.code()).collect::<std::collections::BTreeSet<_>>().len() == 3;
    let pass = a == b && a != c && distinct && times.iter().all(|t| (60.0..=1800.0).contains(t));
    row(
        "random_failures 3 within 30 seed 7",
        "the design (replayable from the scenario text)",
        "same seed same draw; three distinct; between 1 and 30 min",
        format!("{:?}", a.iter().map(|f| f.system.name()).zip(times.iter().map(|t| format!("{t:.0} s"))).collect::<Vec<_>>()),
        pass,
    );
    assert!(pass);
    let sc = Scenario::parse("random_failures 2 within 10 seed 3 from vacuum nav1 static").unwrap();
    assert_eq!(sc.failures.len(), 2);
    assert!(sc.failures.iter().all(|f| [System::Vacuum, System::Nav1, System::Static].contains(&f.system)));
    assert!(Scenario::parse("random_failures 9 within 10 seed 3").is_err());
}

#[test]
fn a_trim_runaway_pitches_the_nose_down_until_the_checklist_pulls_its_breaker() {
    let (veh, env, anchor, mut s) = cruise("");
    let s0 = fly(&veh, &env, &anchor, s, 5.0, hold);
    s = s0;
    fail(&mut s, "trim_runaway");
    let s = fly(&veh, &env, &anchor, s, 6.0, hold);
    let ran = s.discrete.systems.autopilot.trim;
    let pitch_rate = look(&veh, &env, &anchor, &s).body_rate[1];
    let mut s = s;
    run(&mut s, "trim_runaway");
    let s = fly(&veh, &env, &anchor, s, 6.0, hold);
    let after = s.discrete.systems.autopilot.trim;
    let pass = ran < -0.25 && pitch_rate < 0.0 && after == ran;
    row(
        "trim runaway in cruise, then the checklist",
        "POH sec. 3 (electric trim / autopilot malfunction: AP off, breaker pulled)",
        "trim runs nose down; stops when the breaker is pulled",
        format!("trim {ran:.2} after 6 s, pitching {:.1} deg/s; {after:.2} 6 s after the checklist", pitch_rate.to_degrees()),
        pass,
    );
    assert!(pass);
}

#[test]
fn a_blocked_static_port_freezes_the_altimeter_and_the_alternate_source_frees_it() {
    let (veh, env, anchor, mut s) = cruise("");
    let s1 = fly(&veh, &env, &anchor, s, 2.0, hold);
    s = s1;
    let offset = {
        let x = look(&veh, &env, &anchor, &s);
        (wire(&x, "altimeter_altitude") - wire(&x, "altitude_msl")) / FT
    };
    fail(&mut s, "static");
    let descend = |x: &Snapshot| {
        let (roll, yaw) = level(x);
        analog(0.05, roll, yaw, 0.1)
    };
    let s = fly(&veh, &env, &anchor, s, 20.0, descend);
    // The altimeter less the true height change, against its offset before the failure.
    let error = |x: &Snapshot| (wire(x, "altimeter_altitude") - wire(x, "altitude_msl")) / FT;
    let frozen = error(&look(&veh, &env, &anchor, &s)) - offset;
    let mut s = s;
    run(&mut s, "static_blocked");
    let s = fly(&veh, &env, &anchor, s, 3.0, descend);
    let freed = error(&look(&veh, &env, &anchor, &s)) - offset;
    let pass = frozen > 100.0 && freed.abs() < 60.0;
    row(
        "static port blocked in a descent, then ALT STATIC AIR",
        "PHAK ch. 8; POH sec. 3 (alternate static source)",
        "frozen high while descending; then within a few tens of feet (cabin error)",
        format!(
            "{frozen:.0} ft high frozen; {freed:+.0} ft on the alternate source at {:.0} KIAS",
            look(&veh, &env, &anchor, &s).indicated_airspeed / KT
        ),
        pass,
    );
    assert!(pass);
}

#[test]
fn pitot_ice_in_cloud_takes_the_airspeed_and_the_heat_gives_it_back() {
    // Stay just above the saturation level by climbing gently in subfreezing air.
    let (veh, env, anchor, s) = cruise("day 1013 -15\nhumidity 100");
    let (s, controls) = cruise_trim(&veh, &env, &s);
    let hold = |x: &Snapshot| {
        let (roll, yaw) = level(x);
        let mut u = controls;
        let cmd = analog(0.03 * (0.75 - x.vertical_speed) - 0.5 * x.body_rate[1], roll, yaw, 0.0);
        (u.pitch, u.roll, u.yaw) = (cmd.pitch, cmd.roll, cmd.yaw);
        u
    };
    let s = fly(&veh, &env, &anchor, s, 180.0, hold);
    let iced = look(&veh, &env, &anchor, &s).indicated_airspeed / KT;
    let mut s = s;
    run(&mut s, "pitot_icing");
    let s = fly(&veh, &env, &anchor, s, 60.0, hold);
    let snap = look(&veh, &env, &anchor, &s);
    let back = snap.indicated_airspeed / KT;
    let pass = iced < 5.0 && back > 70.0;
    row(
        "unheated pitot in cloud below freezing, 3 min; then PITOT HT ON, 1 min",
        "PHAK p. 8-6; POH sec. 3 (inadvertent icing: pitot heat on)",
        "airspeed to zero; back after the heat",
        format!("{iced:.0} kt iced; {back:.0} kt with the heat (OAT {:.1} C)", snap.outside_air_temperature - 273.15),
        pass,
    );
    assert!(pass);
}

#[test]
fn a_failed_turn_coordinator_disconnects_the_autopilot_as_its_rotor_runs_down() {
    let (veh, env, anchor, mut s) = cruise("");
    c172::set(&mut s, id::AUTOPILOT, 1, true).unwrap();
    c172::set(&mut s, id::AP_VERTICAL, 1, true).unwrap();
    let s1 = fly(&veh, &env, &anchor, s, 10.0, |_| analog(0.0, 0.0, 0.0, 0.75));
    s = s1;
    assert_eq!(s.discrete.systems.autopilot.engaged, 1.0);
    fail(&mut s, "turn_coordinator");
    let mut t = 0.0;
    while s.discrete.systems.autopilot.engaged == 1.0 && t < 300.0 {
        s = step(&veh, &env, &s, &analog(0.0, 0.0, 0.0, 0.75));
        t += 1.0 / HZ as f64;
    }
    let flag = wire(&look(&veh, &env, &anchor, &s), "turn_flag");
    let expected = simcore::c172::instruments::TC_RUN_DOWN * std::f64::consts::LN_2;
    let pass = (t - expected).abs() < 3.0 && flag == 1.0;
    row(
        "turn coordinator motor fails under the autopilot",
        "the design (rate-based autopilot reads the turn gyro)",
        &format!("flag and disconnect when the rotor is at half speed ({expected:.0} s)"),
        format!("disconnected at {t:.0} s, flag {flag}"),
        pass,
    );
    assert!(pass);
}

#[test]
fn a_lost_brake_pulls_the_aircraft_toward_the_good_one() {
    let veh = vehicle();
    let (env, anchor) = kffa();
    let roll_out = |failed: bool| {
        let mut s = spawn(&veh, &env, &anchor, Spawn::Parked);
        // Accelerate to 30 kt, then idle and both brakes with the rudder neutral.
        loop {
            let snap = look(&veh, &env, &anchor, &s);
            if snap.ground_speed > 30.0 * KT {
                break;
            }
            let (_, yaw) = level(&snap);
            s = step(&veh, &env, &s, &analog(0.0, 0.0, yaw, 1.0));
        }
        if failed {
            fail(&mut s, "brake_left");
        }
        let h0 = look(&veh, &env, &anchor, &s).heading.radians();
        let brakes = simcore::controls::Controls::from_analog([0.0, 0.0, 0.0, 0.0, 0.0, 1.0]).unwrap();
        for _ in 0..(4 * HZ) {
            s = step(&veh, &env, &s, &brakes);
        }
        let h1 = look(&veh, &env, &anchor, &s).heading.radians();
        ((h1 - h0 + 3.0 * std::f64::consts::PI).rem_euclid(2.0 * std::f64::consts::PI) - std::f64::consts::PI).to_degrees()
    };
    let (both, left_lost) = (roll_out(false), roll_out(true));
    let pass = left_lost > both + 5.0;
    row(
        "left brake lost, both pedals pressed from 30 kt",
        "the design (no fluid, no friction that side)",
        "the aircraft turns right, toward the working brake",
        format!("heading change {both:+.1} deg with both, {left_lost:+.1} deg with the left lost"),
        pass,
    );
    assert!(pass);
}

#[test]
fn every_checklist_step_names_a_valid_panel_position() {
    for c in checklist::CHECKLISTS {
        for s in c.steps {
            if let Some((item, value)) = s.set {
                assert!(simcore::c172::panel::Panel::valid(item, value).is_ok(), "{} {}", c.name, s.action);
            }
        }
    }
}
