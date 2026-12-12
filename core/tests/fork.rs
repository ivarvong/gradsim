//! Saved states (`fork`), the core half of a state URL: any instant of a flight restores into a fresh session and
//! flies on bit for bit, for both vehicles; a state from another core build, other ground, another vehicle or another
//! start is refused, and a refused state leaves the session as it was.
#![allow(clippy::disallowed_methods)] // tests compare, they do not need bit-portability
mod common;
mod sr71;
use simcore::c172::scenario::Scenario;
use simcore::controls::Controls;
use simcore::env::Geodetic;
use simcore::fork::{self, ForkError};
use simcore::num::Angle;
use simcore::session::{Session, Sr71Start};
use simcore::sim::Status;
use simcore::snapshot::Provenance;
use simcore::sr71::{GearState, InletState};
use simcore::terrain::Terrain;
use simcore::world::Spawn;

const HZ: u32 = 120;
/// Ticks one set of controls is held for.
const HOLD: u64 = 12;

fn c172_session(terrain: Terrain) -> Session {
    let text = "wind surface 250 12\nwind 3000 270 20\ngusts 20 3\nturbulence 7 moderate\nfail vacuum at 3";
    let at = Geodetic::parse(41.067, -73.7076).unwrap();
    let how = Spawn::airborne(300.0, 55.0).unwrap();
    Session::c172(terrain, at, Angle::from_degrees(160.0), how, &Scenario::parse(text).unwrap(), HZ, Provenance::Integrated).unwrap()
}

fn c172_law(i: u64) -> Controls {
    Controls::parse_legacy([((i % 7) as i32 - 3) * 40, ((i % 5) as i32 - 2) * 60, 0, 0, 700, 0]).unwrap()
}

fn sr71_session(terrain: Terrain, how: Spawn, power: f64) -> Session {
    let (_, anchor) = sr71::edwards();
    let start = Sr71Start { fuel: sr71::fuel_for_weight(100_000.0), power };
    Session::sr71(terrain, anchor.at, anchor.heading, how, start, HZ, Provenance::Integrated).unwrap()
}

/// Fly `whole` to `at` holds, save, restore into `fresh`, fly both to `end` holds with the same controls, and return
/// the saved blob. The restored session must be the saved one at the save, and the uninterrupted one at the end.
fn forks_the_same(name: &str, mut whole: Session, mut fresh: Session, at: u64, end: u64, law: impl Fn(u64) -> Vec<i32>) -> Vec<u8> {
    for i in 0..at {
        whole.advance_wire(&law(i), HOLD).unwrap();
    }
    let blob = whole.save();
    assert_ne!(fresh.fingerprint(), whole.fingerprint(), "the fresh session starts somewhere else");
    fresh.restore(&blob).unwrap();
    assert_eq!(fresh.tick(), whole.tick());
    assert_eq!(fresh.fingerprint(), whole.fingerprint(), "the restored state is the saved one");
    assert_eq!(fresh.snapshot(), whole.snapshot(), "and reads the same on every instrument");
    assert_eq!(fresh.save(), blob, "and saves to the same bytes");
    let saved = whole.fingerprint();
    for i in at..end {
        whole.advance_wire(&law(i), HOLD).unwrap();
        fresh.advance_wire(&law(i), HOLD).unwrap();
    }
    assert_ne!(whole.fingerprint(), saved, "the flight went on");
    assert_eq!(whole.snapshot().status, Status::Flying, "and is still a flight at the end");
    println!(
        "{name}: saved at tick {} ({} bytes), restored and flown to tick {}: fingerprint {:016x}, uninterrupted {:016x}",
        at * HOLD,
        blob.len(),
        fresh.tick().0,
        fresh.fingerprint(),
        whole.fingerprint()
    );
    assert_eq!(fresh.fingerprint(), whole.fingerprint(), "restored and uninterrupted flights end on the same bits");
    blob
}

#[test]
fn a_c172_instant_restores_and_flies_the_same_bits() {
    // Over the baked Westchester tile, with weather, a failure that has already happened and the engine's own state.
    let tile = || Terrain::Tile(common::hpn_tile());
    let law = |i: u64| c172_law(i).wire().to_vec();
    forks_the_same("c172 over the HPN tile", c172_session(tile()), c172_session(tile()), 75, 300, law);
}

#[test]
fn an_sr71_instant_restores_and_flies_the_same_bits() {
    // Cruise at Mach 3 with a commanded unstart: the save falls inside the restart sequence, so the inlets' timers
    // and the held test command are in the state.
    let ground = || Terrain::Level { elevation: 0.0 };
    let height = 75_000.0 * 0.3048;
    let cruise = || sr71_session(ground(), Spawn::airborne(height, 3.0 * sr71::sound(height)).unwrap(), 0.71);
    // The session trimmed the start; the pilot holds that trim.
    let trim = (cruise().snapshot().trim * 1000.0).round() as i32;
    let law = |i: u64| {
        vec![((i % 7) as i32 - 3) * 10, ((i % 5) as i32 - 2) * 20, 0, trim, 710, 710, 0, 0, 0, i32::from((20..22).contains(&i)), 0, 0]
    };
    let mut probe = cruise();
    for i in 0..25 {
        probe.advance_wire(&law(i), HOLD).unwrap();
    }
    let inlets = probe.sr71_state().unwrap().discrete.inlets;
    assert!(inlets.iter().all(|s| !matches!(s, InletState::Started)), "the save is inside the restart sequence: {inlets:?}");
    let blob = forks_the_same("sr71 at Mach 3, unstart in progress", cruise(), cruise(), 25, 150, law);
    assert_eq!(blob.len(), (fork::HEAD + 13 + simcore::sr71::STORES + 5 + 1 + simcore::sr71::controls::COUNT) * 8);

    // Low and slow on the layered chain, the gear lever put down at tick zero: the save is in the gear's travel.
    let layered = || Terrain::Layered { tiles: Vec::new(), outside: 0.0 };
    let low = || sr71_session(layered(), Spawn::airborne(3000.0, 180.0).unwrap(), 0.5);
    let trim = (low().snapshot().trim * 1000.0).round() as i32;
    let law = |i: u64| vec![((i % 7) as i32 - 3) * 10, ((i % 5) as i32 - 2) * 20, 0, trim, 500, 500, 0, 1, 0, 0, 0, 1];
    let mut probe = low();
    for i in 0..50 {
        probe.advance_wire(&law(i), HOLD).unwrap();
    }
    let gear = probe.sr71_state().unwrap().discrete.gear;
    assert!(matches!(gear, GearState::Moving { .. }), "the save is in the gear's travel: {gear:?}");
    forks_the_same("sr71 at 180 m/s, gear in travel", low(), low(), 50, 200, law);
}

#[test]
fn a_state_from_another_build_terrain_vehicle_or_start_is_refused() {
    let level = |elevation: f64| Terrain::Level { elevation };
    let mut flown = c172_session(level(100.0));
    for i in 0..40 {
        flown.advance(&c172_law(i), HOLD).unwrap();
    }
    let blob = flown.save();
    let refused = |mut session: Session, blob: &[u8], why: ForkError| {
        let (before, state) = (session.fingerprint(), session.save());
        assert_eq!(session.restore(blob), Err(why));
        assert_eq!((session.fingerprint(), session.save()), (before, state), "a refused state leaves the session as it was");
    };
    // The same session built again takes it; a host that names another build does not.
    c172_session(level(100.0)).restore(&blob).unwrap();
    let mut other_build = c172_session(level(100.0));
    assert_eq!(other_build.build(), fork::core_build());
    other_build.set_build(0x1234_5678);
    refused(other_build, &blob, ForkError::Build);
    // Other ground: a metre lower, the baked tile, the same height as a chain's outside level.
    refused(c172_session(level(99.0)), &blob, ForkError::Terrain);
    refused(c172_session(Terrain::Tile(common::hpn_tile())), &blob, ForkError::Terrain);
    refused(c172_session(Terrain::Layered { tiles: Vec::new(), outside: 100.0 }), &blob, ForkError::Terrain);
    // Another vehicle, both ways.
    let parked = || sr71_session(level(100.0), Spawn::Parked, 0.0);
    refused(parked(), &blob, ForkError::Vehicle);
    let sr71_blob = parked().save();
    refused(c172_session(level(100.0)), &sr71_blob, ForkError::Vehicle);
    // The SR-71 checks its build and ground the same way, and its start (here, another runway heading).
    parked().restore(&sr71_blob).unwrap();
    let mut other_build = parked();
    other_build.set_build(7);
    refused(other_build, &sr71_blob, ForkError::Build);
    refused(sr71_session(level(0.0), Spawn::Parked, 0.0), &sr71_blob, ForkError::Terrain);
    let (_, anchor) = sr71::edwards();
    let start = Sr71Start { fuel: sr71::fuel_for_weight(100_000.0), power: 0.0 };
    let turned =
        Session::sr71(level(100.0), anchor.at, Angle::from_degrees(90.0), Spawn::Parked, start, HZ, Provenance::Integrated).unwrap();
    refused(turned, &sr71_blob, ForkError::Context);
    // Damage is an error, not a state: cut short, bytes over, another format, and a field no step could have written.
    refused(parked(), &sr71_blob[..sr71_blob.len() - 8], ForkError::Length);
    refused(parked(), &sr71_blob[..sr71_blob.len() - 3], ForkError::Length);
    refused(parked(), &[&sr71_blob[..], &[0; 8]].concat(), ForkError::Length);
    refused(parked(), &sr71_blob[8..], ForkError::Magic);
    let mut old = sr71_blob.clone();
    old[8] = 1;
    refused(parked(), &old, ForkError::Version);
    let mut gear = sr71_blob.clone();
    let word = fork::HEAD + 13 + simcore::sr71::STORES + 2;
    gear[word * 8] = 9;
    refused(parked(), &gear, ForkError::Value("discrete state"));
}

/// A state another build saved cannot be continued, but its motion can be adopted: the aircraft is where it was,
/// moving as it moved, and the flight goes on from there on this build.
#[test]
fn the_motion_of_a_state_from_another_build_can_be_adopted() {
    let level = || Terrain::Level { elevation: 100.0 };
    let mut old = c172_session(level());
    old.set_build(0x1111_2222);
    for i in 0..50 {
        old.advance(&c172_law(i), HOLD).unwrap();
    }
    let blob = old.save();
    let kin = |s: &Session| {
        let n = s.snapshot();
        format!("{:?}", (n.at, n.altitude, n.agl, n.roll, n.pitch, n.heading, n.true_airspeed, n.vertical_speed, n.ground_speed))
    };

    let mut new = c172_session(level());
    new.set_build(0x3333_4444);
    assert_eq!(new.restore(&blob), Err(ForkError::Build), "another build does not continue the state");
    let before = kin(&new);
    new.adopt_motion(&blob).unwrap();
    assert_ne!(kin(&new), before);
    assert_eq!(kin(&new), kin(&old), "the kinematics are the saved ones");
    assert_eq!(new.snapshot().tick, old.snapshot().tick, "at the saved tick: the position is inertial");
    assert_ne!(new.fingerprint(), old.fingerprint(), "a new flight from there, not the old one continued");
    for i in 0..50 {
        new.advance(&c172_law(i), HOLD).unwrap();
    }
    assert_eq!(new.snapshot().status, Status::Flying);

    // Not another vehicle's, and not a cut one; a refusal changes nothing.
    let mut jet = sr71_session(level(), Spawn::airborne(20_000.0, 800.0).unwrap(), 0.7);
    let held = jet.fingerprint();
    assert_eq!(jet.adopt_motion(&blob), Err(ForkError::Vehicle));
    assert!(jet.adopt_motion(&blob[..64]).is_err());
    assert_eq!(jet.fingerprint(), held);
}

/// A parked Cessna on a 2 % slope in a crosswind, brakes set: its tyres are strained, and that strain is state.
fn parked_on_a_slope() -> Session {
    let at = Geodetic::parse(41.067, -73.7076).unwrap();
    let scenario = Scenario::parse("wind surface 250 15\nengine stopped").unwrap();
    let slope = common::sloped_tile((41.067, -73.7076), 0.02);
    Session::c172(Terrain::Tile(slope), at, Angle::from_degrees(160.0), Spawn::Parked, &scenario, HZ, Provenance::Integrated).unwrap()
}

/// Format 3: the tyres' deflections are in the saved state. A Cessna standing on a slope with its tyres strained is
/// saved, restored and released, and rolls away on the same bits; the blob is the format-2 length plus eight words.
#[test]
fn strained_tyres_are_saved_and_restored_to_the_bit() {
    let law = |i: u64| {
        // Brakes held for the first 40 holds, then released: the roll that follows depends on the stored strain.
        let brake = if i < 40 { 1000 } else { 0 };
        Controls::parse_legacy([0, 0, 0, 0, 0, brake]).unwrap().wire().to_vec()
    };
    let blob = forks_the_same("c172 parked on a 2 % slope", parked_on_a_slope(), parked_on_a_slope(), 30, 80, law);
    let words = fork::from_bytes(&blob).unwrap();
    assert_eq!(words[1], fork::VERSION);
    const { assert!(fork::VERSION >= 3) };
    // The stores follow the head and the thirteen words of motion: engine, two tanks, then two words a gear leg.
    let stores = &words[fork::HEAD + 13..fork::HEAD + 13 + simcore::c172::STORES];
    let strain: Vec<f64> = stores[simcore::c172::DEFLECTION..].iter().map(|w| f64::from_bits(*w)).collect();
    println!(
        "saved tyre deflections (along, across; nose, left, right, skid), mm: {:?}",
        strain.iter().map(|x| x * 1000.0).collect::<Vec<_>>()
    );
    assert!(strain[..6].iter().any(|x| x.abs() > 1.0e-4), "the standing tyres carry the slope and the wind: {strain:?}");
    assert!(strain.iter().all(|x| x.is_finite() && x.abs() < 0.05));
}

/// A state of an older format, or another build's, gives its motion; the tyres then start unstrained and take up the
/// load without a kick: adopted while standing on the slope with the brakes set, the aircraft stays where it is.
#[test]
fn an_adopted_standing_aircraft_settles_on_fresh_tyres() {
    let brakes = Controls::parse_legacy([0, 0, 0, 0, 0, 1000]).unwrap();
    let mut old = parked_on_a_slope();
    old.set_build(0x1111_2222);
    old.advance(&brakes, 20 * HZ as u64).unwrap();
    let mut blob = old.save();
    // As an older build would have written its head: format 2. (Its stores were laid out differently; they are not read.)
    blob[8..16].copy_from_slice(&2u64.to_le_bytes());
    let mut new = parked_on_a_slope();
    new.set_build(0x3333_4444);
    assert_eq!(new.restore(&blob), Err(ForkError::Version));
    new.adopt_motion(&blob).unwrap();
    let at = |s: &Session| {
        let n = s.snapshot();
        (n.north, n.east, n.heading.radians())
    };
    let start = at(&new);
    let mut fastest = 0.0_f64;
    for _ in 0..(10 * HZ as u64 / 4) {
        new.advance(&brakes, 4).unwrap();
        fastest = fastest.max(new.snapshot().ground_speed);
    }
    let end = at(&new);
    let moved = (end.0 - start.0).hypot(end.1 - start.1);
    println!(
        "adopted standing on a 2 % slope: moved {:.3} mm in 10 s, fastest {:.2e} m/s, heading {:+.5} deg",
        moved * 1000.0,
        fastest,
        (end.2 - start.2).to_degrees()
    );
    assert_eq!(new.snapshot().status, Status::Flying);
    // The fresh tyres stretch by the strain the old ones held (under 2 mm) and stop there.
    assert!(moved < 0.003 && fastest < 0.02, "moved {moved} m, fastest {fastest} m/s");
    let mut later = new.clone();
    later.advance(&brakes, 10 * HZ as u64).unwrap();
    let rest = at(&later);
    let crept = (rest.0 - end.0).hypot(rest.1 - end.1);
    assert!(crept < 1.0e-6, "and then it stands: moved {crept} m in the next 10 s");
}
