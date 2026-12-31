//! The cockpit's items: set between ticks, recorded as a log's `set` lines, replayed to the same bits; and a start
//! from cold and dark worked through the panel as the handbook's checklist works it.
#![allow(clippy::disallowed_methods)] // tests compare, they do not need bit-portability
mod common;
use common::*;
use simcore::c172::scenario::Scenario;
use simcore::c172::{self, panel};
use simcore::controls::{Controls, Magnetos};
use simcore::log::{replay, Log, LogError, Verdict};
use simcore::session::{Session, SetError};
use simcore::snapshot::Provenance;
use simcore::terrain::Terrain;
use simcore::world::Spawn;

const SCENARIO: [&str; 2] = ["engine cold", "cold_and_dark"];

fn session() -> Session {
    let (_, anchor) = kffa();
    let scenario = Scenario::parse(&SCENARIO.join("\n")).unwrap();
    Session::c172(Terrain::Level { elevation: 3.54 }, anchor.at, anchor.heading, Spawn::Parked, &scenario, HZ, Provenance::Integrated)
        .unwrap()
}

fn item(name: &str) -> usize {
    c172::settable(name).unwrap_or_else(|| panic!("no item {name}"))
}

/// One step of the flight: from `tick`, these sets, then these controls.
struct Step {
    tick: u64,
    sets: Vec<(&'static str, i32)>,
    controls: Controls,
}

/// The cold start, as the POH's "Starting engine" checklist (sec. 4): master on, primer two strokes (cold), throttle
/// open an eighth of an inch, mixture rich, key to START, release it when the engine fires.
fn checklist() -> Vec<Step> {
    let idle = || analog(0.0, 0.0, 0.0, 0.08);
    let start = || {
        let mut u = idle();
        u.magnetos = Magnetos::Start;
        u
    };
    let s = |t: f64| (t * HZ as f64) as u64;
    vec![
        Step { tick: 0, sets: vec![("beacon", 1), ("master_battery", 1), ("master_alternator", 1), ("primer", 1)], controls: idle() },
        Step { tick: s(1.5), sets: vec![("primer", 0)], controls: idle() },
        Step { tick: s(2.5), sets: vec![("primer", 1)], controls: idle() },
        Step { tick: s(4.0), sets: vec![("primer", 0)], controls: idle() },
        Step { tick: s(5.0), sets: vec![], controls: start() },
        Step { tick: s(9.0), sets: vec![], controls: idle() },
        Step { tick: s(12.0), sets: vec![("avionics_master", 1), ("com1_standby", 121_900), ("com1_transfer", 1)], controls: idle() },
    ]
}

/// Fly the checklist, writing its log (format 5); returns the session and the text.
fn fly(end: u64) -> (Session, String) {
    let mut s = session();
    let mut text =
        String::from("simlog 5\ncore 0.3.0 test\nhz 120\nvehicle c172\nterrain level 3.54\nspawn parked 36.013615 -75.6728776 15\n");
    for line in SCENARIO {
        text += &format!("scenario {line}\n");
    }
    let steps = checklist();
    let mut sets = String::new();
    for (k, step) in steps.iter().enumerate() {
        for (name, value) in &step.sets {
            s.set(item(name), *value).unwrap();
            sets += &format!("set {} {name} {value}\n", step.tick);
        }
        let until = steps.get(k + 1).map_or(end, |n| n.tick);
        s.advance(&step.controls, until - step.tick).unwrap();
        text += &format!("row {} {}\n", step.tick, step.controls.wire().map(|x| x.to_string()).join(" "));
    }
    text += &sets;
    let end_line = format!("end {end} {:016x}\n", s.fingerprint());
    (s, text + &end_line)
}

#[test]
fn a_cold_start_through_the_panel_catches_and_replays_to_the_same_bits() {
    let end = 30 * HZ as u64;
    let (s, text) = fly(end);
    let snap = s.snapshot();
    let r = snap.c172.unwrap();
    println!(
        "RESULT cold start: {:.0} rpm, bus {:.1} V, ammeter {:+.1} A, oil {:.0} psi, CHT {:.0} C, film {:.2} g",
        r.rpm,
        r.bus_voltage,
        r.ammeter,
        r.oil_pressure / 6894.757,
        r.engine.cht - 273.15,
        r.engine.film * 1000.0
    );
    assert!(r.running && r.rpm > 500.0, "the engine caught and idles: {:.0} rpm", r.rpm);
    let p = s.panel().unwrap();
    assert_eq!(p.get(panel::id::COM1_ACTIVE), 121_900, "the transfer swapped the frequencies");
    assert_eq!(p.get(panel::id::COM1_STANDBY), 121_500);
    assert_eq!(p.get(panel::id::PRIMER), 0, "the primer is pushed in and locked");
    let log = Log::parse(&text).unwrap();
    let (_, verdict) = replay(&log, &[]).unwrap();
    assert_eq!(verdict, Verdict::Match, "the log's sets replay at their ticks");
    // Without the master switch on, the starter has nothing: the same flight never turns over.
    let tampered = text.replace("set 0 master_battery 1\n", "");
    let (_, verdict) = replay(&Log::parse(&tampered).unwrap(), &[]).unwrap();
    assert!(matches!(verdict, Verdict::Diverged { .. }));
}

#[test]
fn a_set_out_of_range_or_unknown_is_refused_and_changes_nothing() {
    let mut s = session();
    let before = s.fingerprint();
    assert_eq!(s.set(item("com1_standby"), 118_010), Err(SetError::Value), "25 kHz spacing");
    assert_eq!(s.set(item("transponder_code"), 1278), Err(SetError::Value), "octal digits");
    assert_eq!(s.set(item("master_battery"), 2), Err(SetError::Value));
    assert_eq!(s.set(10_000, 1), Err(SetError::Unknown));
    assert_eq!(s.fingerprint(), before);
    assert!(c172::settable("fail.vacuum").is_some() && c172::settable("no_such_switch").is_none());
    let row = analog(0.0, 0.0, 0.0, 0.0).wire().map(|x| x.to_string()).join(" ");
    let bad = |line: &str| {
        Log::parse(&format!(
            "simlog 5\ncore x\nhz 120\nvehicle c172\nterrain level 3.54\nspawn parked 36 -75 15\nrow 0 {row}\n{line}\nend 9 0\n"
        ))
    };
    assert_eq!(bad("set 0 no_such_switch 1"), Err(LogError::Set { line: 8 }));
    assert_eq!(bad("set 0 com1_standby 118010"), Err(LogError::Set { line: 8 }));
    assert_eq!(bad("set 0 fail.vacuum 1").err(), None);
}

/// The fuel truck: a tank is filled standing with the propeller stopped, the flight goes on from the same tick, and its
/// log replays with the fuel in it. Running, rolling or in the air nothing is filled, and nothing changes.
#[test]
fn a_tank_is_filled_on_the_ground_with_the_propeller_stopped_and_the_log_has_it() {
    let start = "simlog 5\ncore x\nhz 120\nvehicle c172\nterrain level 3.54\nspawn parked 36 -75 15\nscenario fuel 5 4\n";
    let log = |body: &str, end: u64| Log::parse(&format!("{start}{body}end {end} 0\n")).unwrap();
    let mut on = analog(0.0, 0.0, 0.0, 0.0);
    let running = on.wire().map(|x| x.to_string()).join(" ");
    on.magnetos = simcore::controls::Magnetos::Off;
    let off = on.wire().map(|x| x.to_string()).join(" ");
    let full = format!("row 0 {running}\nrow 600 {off}\nset 3000 fuel.left 215\nset 3000 fuel.right 100\n");
    let gallons = |s: &Session| s.c172_state().unwrap().body.stores;
    let (ended, _) = replay(&log(&full, 3600), &[]).unwrap();
    assert_eq!(ended.tick, 3600, "the flight's clock goes on");
    let (left, right) = (item("fuel.left"), item("fuel.right"));
    let (_, anchor) = kffa();
    let scenario = Scenario::parse("fuel 5 4").unwrap();
    let mut s =
        Session::c172(Terrain::Level { elevation: 3.54 }, anchor.at, anchor.heading, Spawn::Parked, &scenario, HZ, Provenance::Integrated)
            .unwrap();
    let before = s.fingerprint();
    assert_eq!(s.set(left, 215), Err(SetError::NotStanding), "the propeller turns");
    assert_eq!(s.fingerprint(), before);
    for _ in 0..3000 {
        s.advance(&on, 1).unwrap();
    }
    let stores = gallons(&s);
    assert_eq!(s.set(left, 1), Err(SetError::Value), "a truck brings fuel, it takes none away");
    assert_eq!(s.set(left, 216), Err(SetError::Value), "a tank holds 21.5 gallons");
    assert_eq!(gallons(&s), stores);
    s.set(left, 215).unwrap();
    s.set(right, 215).unwrap();
    assert_eq!(gallons(&s)[1], c172::mass::full_tank());
    let replayed = |text: &str, end| {
        let mut l = log(text, end);
        l.end_fingerprint = replay(&l, &[]).unwrap().0.fingerprint;
        replay(&l, &[]).unwrap().1
    };
    assert_eq!(replayed(&full, 3600), Verdict::Match);
    // Filled with the engine running: refused, not flown on without it.
    assert!(replay(&log(&format!("row 0 {running}\nset 300 fuel.left 215\n"), 600), &[]).is_err());
}

/// A breaker pulled stops its load; a breaker pushed in while still hot from a trip pops out again.
#[test]
fn a_shorted_landing_light_trips_its_breaker_and_it_will_not_reset_hot() {
    let (_, anchor) = kffa();
    let scenario = Scenario::parse("fail short_landing_light").unwrap();
    let mut s =
        Session::c172(Terrain::Level { elevation: 3.54 }, anchor.at, anchor.heading, Spawn::Parked, &scenario, HZ, Provenance::Integrated)
            .unwrap();
    let idle = analog(0.0, 0.0, 0.0, 0.1);
    s.set(item("landing_light"), 1).unwrap();
    s.advance(&idle, HZ as u64).unwrap();
    let p = *s.panel().unwrap();
    println!("RESULT short: cb_landing_light {} after 1 s at ten times its rating", p.get(panel::id::CB_LANDING_LIGHT));
    assert_eq!(p.get(panel::id::CB_LANDING_LIGHT), 0, "the breaker tripped");
    s.set(item("cb_landing_light"), 1).unwrap();
    assert_eq!(s.panel().unwrap().get(panel::id::CB_LANDING_LIGHT), 0, "still hot: it will not stay in");
    s.advance(&idle, 30 * HZ as u64).unwrap();
    s.set(item("cb_landing_light"), 1).unwrap();
    assert_eq!(s.panel().unwrap().get(panel::id::CB_LANDING_LIGHT), 1, "cooled: it stays in");
}

/// The engine's own limits (operator's manual: 25 psi at least at an idle, the oil no hotter than 245 F): the pump keeps to them.
#[test]
fn hot_oil_at_an_idle_still_has_its_least_pressure() {
    let hot = c172::powerplant::oil_pressure(600.0 * std::f64::consts::PI / 30.0, 273.15 + (245.0 - 32.0) / 1.8, 6.0);
    println!("RESULT oil at 245 F, 600 rpm: {hot:.1} psi");
    assert!((25.0..35.0).contains(&hot), "{hot}");
}

/// Shut down after flying, for fuel, and started again. Warm oil is thin, and cranking makes no pressure with it, but the
/// bearings still hold theirs: the starter turns the engine at its usual speed and it catches.
#[test]
fn a_warm_engine_starts_again() {
    let row = |throttle, mixture, key| Controls::parse([0, 0, 0, 0, throttle, 1000, 1000, 0, mixture, 0, key, 2, 2992]).unwrap();
    let hz = HZ as u64;
    for (minutes, wait) in [(1, 20), (6, 20), (6, 300), (6, 900), (20, 60)] {
        let (_, anchor) = kffa();
        let (ground, calm) = (Terrain::Level { elevation: 3.54 }, Scenario::default());
        let mut s = Session::c172(ground, anchor.at, anchor.heading, Spawn::Parked, &calm, HZ, Provenance::Integrated).unwrap();
        for (controls, seconds) in [(row(650, 1000, 3), minutes * 60), (row(0, 1000, 3), 5), (row(0, 0, 3), wait)] {
            s.advance(&controls, seconds * hz).unwrap();
        }
        assert!(s.snapshot().c172.unwrap().rpm < 1.0, "it has stopped");
        s.advance(&row(0, 1000, 4), 2 * hz).unwrap();
        s.advance(&row(0, 1000, 3), 5 * hz).unwrap();
        let r = s.snapshot().c172.unwrap();
        println!("RESULT start {wait} s after {minutes} min of running: {:.0} rpm, {:.0} psi", r.rpm, r.oil_pressure / 6894.757);
        assert!(s.snapshot().c172.unwrap().engine.damage < 1e-3, "and is no worse for it");
        assert!(r.running && r.rpm > 500.0, "{minutes} min, {wait} s: {:.0} rpm", r.rpm);
    }
}

/// A winter morning in the mountains: a cold battery sags to 17 volts under the starter, and still turns a stopped engine through its
/// compressions, slower, until it fires.
#[test]
fn a_cold_battery_still_turns_the_engine_over() {
    let row = |mixture, key| Controls::parse([0, 0, 0, 0, 0, 1000, 1000, 0, mixture, 0, key, 2, 2992]).unwrap();
    let hz = HZ as u64;
    let (_, anchor) = kffa();
    let (rawlins, calm) = (Terrain::Level { elevation: 2_078.0 }, Scenario::default());
    let mut s = Session::c172(rawlins, anchor.at, anchor.heading, Spawn::Parked, &calm, HZ, Provenance::Integrated).unwrap();
    s.advance(&row(1000, 3), 20 * hz).unwrap();
    s.advance(&row(0, 3), 16 * hz).unwrap();
    assert!(s.snapshot().c172.unwrap().rpm < 1.0);
    s.advance(&row(1000, 4), hz / 4).unwrap();
    let sagged = s.snapshot().c172.unwrap().bus_voltage;
    s.advance(&row(1000, 4), 2 * hz).unwrap();
    s.advance(&row(1000, 3), 3 * hz).unwrap();
    let r = s.snapshot().c172.unwrap();
    println!("RESULT start at 6,800 ft, 1.5 C: the battery at {sagged:.1} V, then {:.0} rpm", r.rpm);
    assert!(r.running && r.rpm > 500.0, "{:.0} rpm", r.rpm);
}
