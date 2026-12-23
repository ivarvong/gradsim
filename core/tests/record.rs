//! The boundary types: controls, the flight log, replay. Bad input is a value, never a panic.
#![allow(clippy::disallowed_methods)] // tests compare, they do not need bit-portability
mod common;
use common::*;
use simcore::controls::{ControlError, Controls};
use simcore::env::{Geodetic, SEA_LEVEL_DENSITY};
use simcore::log::{replay, Log, LogError, Verdict};
use simcore::num;
use simcore::session::Session;
use simcore::snapshot::{schema_json, to_wire, Provenance, WIRE};
use simcore::terrain::Terrain;
use simcore::time::{Dt, TimeError};
use simcore::world::{Spawn, SpawnError};

const HEADER: &str = "simlog 2
core 0.3.0 test
hz 120
vehicle c172
terrain level 3.54
spawn parked 36.013615 -75.6728776 15
";

/// Fly a short scripted takeoff through a `Session` and write its log.
fn recorded() -> String {
    let (_, anchor) = kffa();
    let level = Terrain::Level { elevation: 3.54 };
    let rows = [
        (0u64, [0, 0, 0, 0, 1000, 0]),
        (2400, [350, 0, 0, 0, 1000, 0]),
        (2700, [120, 150, 60, 20, 1000, 0]),
        (3300, [80, -200, -80, 20, 700, 0]),
    ];
    let end = 4200u64;
    let mut session = Session::new(level, anchor.at, anchor.heading, Spawn::Parked, HZ, Provenance::Integrated).unwrap();
    let mut text = String::from(HEADER);
    for (i, (tick, raw)) in rows.iter().enumerate() {
        let until = rows.get(i + 1).map_or(end, |r| r.0);
        session.advance(&Controls::parse_legacy(*raw).unwrap(), until - tick).unwrap();
        text += &format!("row {tick} {}\n", raw.map(|x| x.to_string()).join(" "));
    }
    text + &format!("end {end} {:016x}\n", session.fingerprint())
}

#[test]
fn a_recorded_flight_replays_to_the_same_bits() {
    let text = recorded();
    let log = Log::parse(&text).unwrap();
    let (state, verdict) = replay(&log, &[]).unwrap();
    println!("Replay of {} rows to tick {}: {verdict:?}", log.flight.row_count(), state.tick);
    assert_eq!(verdict, Verdict::Match);
}

#[test]
fn a_tampered_log_is_caught() {
    let text = recorded().replace("row 2700 120 150", "row 2700 121 150");
    let (_, verdict) = replay(&Log::parse(&text).unwrap(), &[]).unwrap();
    assert!(matches!(verdict, Verdict::Diverged { .. }));
}

#[test]
fn malformed_logs_are_errors_with_a_line_number() {
    let with = |extra: &str| Log::parse(&format!("{HEADER}{extra}"));
    assert_eq!(Log::parse(""), Err(LogError::Empty));
    assert_eq!(Log::parse("hello"), Err(LogError::NotALog));
    assert_eq!(Log::parse("simlog 1"), Err(LogError::UnsupportedFormat(1)));
    assert_eq!(with("row 0 0 0 0 0 0 0\n"), Err(LogError::Missing("end")));
    assert_eq!(with("row 5 0 0 0 0 0 0\nend 9 0\n"), Err(LogError::FirstRowNotAtTickZero));
    assert_eq!(with("row 0 0 0 0 0 0 0\nrow 0 0 0 0 0 0 0\nend 9 0\n"), Err(LogError::RowsNotAscending { line: 8 }));
    assert_eq!(with("row 0 0 0 0 0 0 0\nend 9 xyz\n"), Err(LogError::Malformed { line: 8, expected: "hex fingerprint" }));
    assert_eq!(with("hz 60\n"), Err(LogError::Duplicate { line: 7, keyword: "hz" }));
    assert_eq!(with("bogus\n"), Err(LogError::UnknownKeyword { line: 7 }));
    assert_eq!(with("epoch yesterday\n"), Err(LogError::Malformed { line: 7, expected: "UTC time like 2026-11-25T17:00:00Z" }));
    assert_eq!(with("epoch 2026-11-25T17:00:00Z\nrow 0 0 0 0 0 0 0\nend 9 0\n").unwrap().epoch.as_deref(), Some("2026-11-25T17:00:00Z"));
    assert!(matches!(with("row 0 0 0 0 0 2000 0\nend 9 0\n"), Err(LogError::Controls { line: 7, .. })));
    assert!(matches!(Log::parse("simlog 2\ncore x\nhz 120\nvehicle c172\nspawn parked 95 0 0\n"), Err(LogError::Place { line: 5, .. })));
}

#[test]
fn bad_inputs_are_values() {
    assert_eq!(Controls::parse_legacy([0, 0, 0, 0, -1, 0]), Err(ControlError::OutOfRange { control: "throttle", value: -1 }));
    assert_eq!(Controls::parse_legacy([1001, 0, 0, 0, 0, 0]), Err(ControlError::OutOfRange { control: "pitch", value: 1001 }));
    assert_eq!(Controls::from_analog([f64::NAN, 0.0, 0.0, 0.0, 0.0, 0.0]), Err(ControlError::NotFinite { control: "pitch" }));
    assert_eq!(Controls::from_analog([9.0, 0.0, 0.0, 0.0, 0.5, 0.0]).unwrap().wire(), [1000, 0, 0, 0, 500, 0, 0, 0, 1000, 0, 3, 2, 2992]);
    assert_eq!(Dt::parse(0.0), Err(TimeError::BadTimestep));
    assert!(Geodetic::parse(95.0, 0.0).is_err() && Geodetic::parse(f64::NAN, 0.0).is_err());
}

#[test]
fn schema_and_wire_come_from_one_table() {
    let (_, anchor) = kffa();
    let session =
        Session::new(Terrain::Level { elevation: 3.54 }, anchor.at, anchor.heading, Spawn::Parked, HZ, Provenance::Integrated).unwrap();
    let wire = to_wire(&session.snapshot());
    let schema = schema_json(HZ, &["ok"]);
    assert_eq!(wire.len(), WIRE.len());
    for (name, _) in WIRE {
        assert!(schema.contains(&format!("\"{name}\"")));
    }
    assert!(wire.iter().all(|x| x.is_finite()));
}

/// Start on a three-mile final at 70 kt, fly a minute with a power change, and replay the log.
#[test]
fn an_approach_that_starts_in_the_air_replays_to_the_same_bits() {
    let (_, anchor) = kffa();
    let level = Terrain::Level { elevation: 3.54 };
    let (height, speed) = (290.0, 70.0 * KT);
    let how = Spawn::airborne(height, speed).unwrap();
    let mut session = Session::new(level, anchor.at, anchor.heading, how, HZ, Provenance::Integrated).unwrap();
    let start = session.snapshot();
    println!(
        "airborne spawn: {:.1} m above the ground, {:.1} kt indicated, {} wheels touching",
        start.agl,
        start.indicated_airspeed / KT,
        start.contacts
    );
    assert!((start.agl - height).abs() < 2.0 && start.contacts == 0);
    let rows = [(0u64, [0, 0, 0, 100, 350, 0]), (3600, [-50, 30, 10, 100, 250, 0])];
    let end = 7200u64;
    let mut text =
        HEADER.replace("spawn parked 36.013615 -75.6728776 15", &format!("spawn airborne 36.013615 -75.6728776 15 {height} {speed}"));
    for (i, (tick, raw)) in rows.iter().enumerate() {
        let until = rows.get(i + 1).map_or(end, |r| r.0);
        session.advance(&Controls::parse_legacy(*raw).unwrap(), until - tick).unwrap();
        text += &format!("row {tick} {}\n", raw.map(|x| x.to_string()).join(" "));
    }
    text += &format!("end {end} {:016x}\n", session.fingerprint());
    let log = Log::parse(&text).unwrap();
    assert_eq!(log.spawn, Spawn::Airborne { height, speed });
    let (state, verdict) = replay(&log, &[]).unwrap();
    println!("replay of an airborne start to tick {}: {verdict:?}", state.tick);
    assert_eq!(verdict, Verdict::Match);
}

#[test]
fn an_airborne_spawn_must_be_above_the_ground_and_moving_forward() {
    assert_eq!(Spawn::airborne(-1.0, 30.0), Err(SpawnError::Airborne));
    assert_eq!(Spawn::airborne(100.0, f64::NAN), Err(SpawnError::Airborne));
    assert_eq!(Spawn::airborne(0.0, 30.0), Err(SpawnError::Airborne));
    let with = |spawn: &str| {
        Log::parse(&format!("{}row 0 0 0 0 0 0 0\nend 9 0\n", HEADER.replace("spawn parked 36.013615 -75.6728776 15", spawn)))
    };
    assert!(with("spawn airborne 36 -75 15 150 33").is_ok());
    assert_eq!(with("spawn airborne 36 -75 15 -5 33"), Err(LogError::Malformed { line: 6, expected: "positive height and speed" }));
}

/// The WebAssembly boundary reports a bad airborne spawn with a code the schema names.
#[test]
fn the_boundary_starts_a_flight_in_the_air_or_says_why_not() {
    use simcore::ffi::{schema, sim_init_airborne, sim_terrain_level};
    let text = schema();
    let errors: Vec<&str> = text.split("\"errors\":[\"").nth(1).unwrap().trim_end_matches("\"]}").split("\",\"").collect();
    let label = |code: u32| errors[code as usize];
    assert_eq!(label(sim_terrain_level(3.54)), "ok");
    assert_eq!(label(sim_init_airborne(36.0, -75.0, 15.0, 150.0, 33.0, 0)), "ok");
    assert_eq!(label(sim_init_airborne(36.0, -75.0, 15.0, f64::NAN, 33.0, 0)), "airborne spawn height or speed rejected");
    assert_eq!(label(sim_init_airborne(95.0, -75.0, 15.0, 150.0, 33.0, 0)), "spawn coordinates rejected");
}

/// The quantities the instruments read: static and impact pressure, body rates and specific force.
/// Parked on level ground the struts carry the weight, so the accelerometer reads one g up (minus z in body axes)
/// and the gyros read only the Earth's rotation; the static pressure is the standard atmosphere's at that height.
#[test]
fn the_snapshot_carries_what_the_instruments_sense() {
    let (_, anchor) = kffa();
    let stopped = simcore::c172::scenario::Scenario::parse("engine stopped").unwrap();
    let mut parked =
        Session::c172(Terrain::Level { elevation: 3.54 }, anchor.at, anchor.heading, Spawn::Parked, &stopped, HZ, Provenance::Integrated)
            .unwrap();
    // Fifteen seconds: with real rolling friction (no viscous creep term) the spawn takes about seven to settle on its tyres.
    parked.advance(&Controls::NEUTRAL, 1800).unwrap();
    let s = parked.snapshot();
    let g = 9.80665;
    println!("parked: specific force {:?} m/s^2, body rates {:?} rad/s, static {:.1} Pa", s.specific_force, s.body_rate, s.static_pressure);
    // It stands about 5 degrees nose up: gravity along the body's axes at that attitude.
    let (sin, cos) = s.pitch.radians().sin_cos();
    assert!(
        (s.specific_force[2] + g * cos).abs() < 0.05 && (s.specific_force[0] - g * sin).abs() < 0.05 && s.specific_force[1].abs() < 0.05
    );
    assert!(s.body_rate.iter().all(|w| w.abs() < 1e-4), "only the Earth's rotation, 7.3e-5 rad/s");
    // ISA (ICAO Doc 7488): p = 101325 (1 - 0.0065 h / 288.15)^5.25588; the core's constants give 101323.7 Pa at h = 0.
    let isa = 101_325.0 * num::pow(1.0 - 0.0065 * s.altitude / 288.15, 5.255_88);
    assert!((s.static_pressure - isa).abs() < 3.0, "{} against {isa}", s.static_pressure);
    assert_eq!(s.impact_pressure, s.impact_pressure.max(0.0));

    // In flight at 70 kt the impact pressure is a little above the incompressible 1/2 rho V^2 (Mach 0.1: by M^2/4, 0.3 %).
    let how = Spawn::airborne(300.0, 70.0 * KT).unwrap();
    let mut flying = Session::new(Terrain::Level { elevation: 3.54 }, anchor.at, anchor.heading, how, HZ, Provenance::Integrated).unwrap();
    flying.advance(&Controls::parse_legacy([0, 0, 0, 0, 500, 0]).unwrap(), 12).unwrap();
    let f = flying.snapshot();
    // Calibrated airspeed (impact pressure through the sea-level calibration): the indicated airspeed adds the
    // C172's position error from its calibration table.
    let cas = f.c172.unwrap().calibrated_airspeed;
    let q = 0.5 * SEA_LEVEL_DENSITY * cas * cas;
    let ratio = f.impact_pressure / q;
    println!(
        "airborne: impact {:.1} Pa, 1/2 rho0 EAS^2 {q:.1} Pa, ratio {ratio:.5}; throttle {} trim {}",
        f.impact_pressure, f.throttle, f.trim
    );
    assert!(ratio > 1.0 && ratio < 1.005, "{ratio}");
    assert_eq!((f.throttle, f.trim), (0.5, 0.0));
}

/// A flight in wind, gusts and turbulence: the scenario rides in the log and the replay flies the same air.
#[test]
fn a_scenario_flight_replays_to_the_same_bits() {
    use simcore::c172::scenario::Scenario;
    let (_, anchor) = kffa();
    let text = "wind surface 250 15\nwind 3000 270 25\ngusts 25 11\nturbulence 42 moderate\nday 1003 12";
    let scenario = Scenario::parse(text).unwrap();
    let how = Spawn::airborne(300.0, 70.0 * KT).unwrap();
    let mut session =
        Session::c172(Terrain::Level { elevation: 3.54 }, anchor.at, anchor.heading, how, &scenario, HZ, Provenance::Integrated).unwrap();
    let wire = [0, 0, 0, 100, 600, 0, 0, 0, 1000, 0, 3, 2, 2992];
    session.advance(&Controls::parse(wire).unwrap(), 3600).unwrap();
    let mut log = String::from("simlog 4\ncore 0.4.0 test\nhz 120\nvehicle c172\nterrain level 3.54\n");
    log += "spawn airborne 36.013615 -75.6728776 15 300 36.0110800\n";
    log = log.replace("36.0110800", &format!("{}", 70.0 * KT));
    for l in text.lines() {
        log += &format!("scenario {l}\n");
    }
    log += &format!("row 0 {}\nend 3600 {:016x}\n", wire.map(|x| x.to_string()).join(" "), session.fingerprint());
    let parsed = Log::parse(&log).unwrap();
    let (_, verdict) = replay(&parsed, &[]).unwrap();
    println!("scenario flight replay: {verdict:?}; in calm air it would end at a different state");
    assert_eq!(verdict, Verdict::Match);
    let calm = Log::parse(&log.lines().filter(|l| !l.starts_with("scenario")).collect::<Vec<_>>().join("\n")).unwrap();
    assert!(matches!(replay(&calm, &[]).unwrap().1, Verdict::Diverged { .. }));
    let bad = Log::parse(&log.replace("scenario day 1003 12", "scenario day 1003 99"));
    assert!(matches!(bad, Err(LogError::Scenario { line: 11, .. })), "{bad:?}");
}

/// A saved state restored into a fresh session flies on bit for bit: the same inputs give the same fingerprint as
/// the session it was saved from. Weather, a failure on its way and a touchdown record all ride in the blob.
#[test]
fn a_forked_session_flies_the_same_bits() {
    use simcore::c172::scenario::Scenario;
    use simcore::fork::ForkError;
    let (_, anchor) = kffa();
    let text =
        "wind surface 250 12\nwind 3000 270 20\ngusts 20 3\nturbulence 7 moderate\nfail vacuum at 3\nfail engine at 20\nrunway grass";
    let scenario = Scenario::parse(text).unwrap();
    let make = || {
        Session::c172(
            Terrain::Level { elevation: 3.54 },
            anchor.at,
            anchor.heading,
            Spawn::airborne(150.0, 60.0).unwrap(),
            &scenario,
            HZ,
            Provenance::Integrated,
        )
        .unwrap()
    };
    let law = |i: u64| Controls::parse_legacy([((i % 7) as i32 - 3) * 40, ((i % 5) as i32 - 2) * 60, 0, 0, 700, 0]).unwrap();
    let mut original = make();
    for i in 0..60 {
        original.advance(&law(i), 12).unwrap();
    }
    let blob = original.save();
    let mut fork = make();
    fork.restore(&blob).unwrap();
    assert_eq!(fork.fingerprint(), original.fingerprint(), "the restored state is the saved one");
    assert_eq!(fork.snapshot().c172, original.snapshot().c172);
    for i in 60..300 {
        original.advance(&law(i), 12).unwrap();
        fork.advance(&law(i), 12).unwrap();
    }
    println!("fork: tick {} fingerprint {:016x}, blob {} bytes", fork.tick().0, fork.fingerprint(), blob.len());
    assert_eq!(fork.fingerprint(), original.fingerprint());
    // A blob refuses a session with another scenario, and damaged blobs are errors, not states.
    let mut other = Session::c172(
        Terrain::Level { elevation: 3.54 },
        anchor.at,
        anchor.heading,
        Spawn::Parked,
        &Scenario::default(),
        HZ,
        Provenance::Integrated,
    )
    .unwrap();
    assert_eq!(other.restore(&blob), Err(ForkError::Context));
    assert_eq!(fork.restore(&blob[..blob.len() - 8]), Err(ForkError::Length));
    assert_eq!(fork.restore(&blob[8..]), Err(ForkError::Magic));
}
