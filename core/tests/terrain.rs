//! Real terrain: the baked USGS 3DEP tile around Westchester County Airport (HPN),
//! checked against the FAA's own surveyed runway elevations.
#![allow(clippy::disallowed_methods)] // tests compare, they do not need bit-portability
mod common;
use common::*;
use simcore::controls::Controls;
use simcore::earth::Earth;
use simcore::env::Geodetic;
use simcore::log::{replay, Log, ReplayError, Verdict};
use simcore::num::Angle;
use simcore::session::Session;
use simcore::sim::Status;
use simcore::snapshot::{Provenance, Snapshot};
use simcore::terrain::{Terrain, Tile, TileError};
use simcore::world::{Anchor, Spawn};

/// FAA NASR cycle 2026-10-29, APT_RWY_END.csv: runway end, latitude, longitude, elevation in feet MSL.
const HPN_RUNWAY_ENDS: [(&str, f64, f64, f64); 4] = [
    ("16", 41.075_553_11, -73.713_305_58, 439.0),
    ("34", 41.060_000_83, -73.701_402_36, 379.8),
    ("11", 41.067_051_97, -73.715_760_5, 397.2),
    ("29", 41.064_427_97, -73.699_998_11, 387.7),
];

fn hpn() -> (Earth, Anchor) {
    let env = Earth::over(Terrain::Tile(hpn_tile()));
    let (_, lat, lon, _) = HPN_RUNWAY_ENDS[0];
    let anchor = Anchor::on_ground(&env, Geodetic::parse(lat, lon).unwrap(), Angle::from_degrees(150.0));
    (env, anchor)
}

#[test]
fn terrain_reproduces_faa_runway_elevations() {
    // Two independent public sources meet here: USGS lidar-derived terrain plus NOAA's geoid on one
    // side, the FAA's surveyed runway ends on the other. Nothing was fitted.
    let tile = hpn_tile();
    println!("Runway-end elevation, terrain tile against FAA survey:");
    for (end, lat, lon, faa_ft) in HPN_RUNWAY_ENDS {
        let g = tile.ground(lat, lon);
        let ours_ft = (g.height - g.geoid) / FT;
        println!("  runway {end:>2}   {ours_ft:>6.1} ft   FAA {faa_ft:>6.1} ft   {:+.1} ft", ours_ft - faa_ft);
        assert!((ours_ft - faa_ft).abs() < 5.0);
    }
}

#[test]
fn a_damaged_tile_is_rejected() {
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../web/world");
    let path = std::fs::read_dir(dir)
        .unwrap()
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .find(|p| p.to_string_lossy().ends_with(".simtile.bin"))
        .unwrap();
    let good = std::fs::read(path).unwrap();
    let with = |change: &dyn Fn(&mut Vec<u8>)| {
        let mut bytes = good.clone();
        change(&mut bytes);
        Tile::parse(&bytes).err()
    };
    assert_eq!(Tile::parse(&[]).err(), Some(TileError::TooShort));
    assert_eq!(with(&|b| b[0] = b'X'), Some(TileError::BadMagic));
    assert_eq!(with(&|b| b[500_000] ^= 1), Some(TileError::Corrupt));
    assert!(matches!(with(&|b| b.truncate(1_000_000)), Some(TileError::WrongLength { .. })));
    assert_eq!(with(&|b| b[8..12].copy_from_slice(&0u32.to_le_bytes())), Some(TileError::BadDimensions));
}

#[test]
fn parked_on_the_sloping_runway() {
    // Runway 16 falls 59 ft along its length. The aircraft should sit square on the slope and stay there.
    // Known gap: wheel friction is regularised, with no true static friction, so it creeps slowly downhill.
    // The creep is measured after the gear has settled, and bounded here so it cannot get worse unnoticed.
    let veh = vehicle();
    let (env, anchor) = hpn();
    let creep = |brake: f64| {
        let law = move |_: &Snapshot| Controls::from_analog([0.0, 0.0, 0.0, 0.0, 0.0, brake]).unwrap();
        let settled = fly(&veh, &env, &anchor, spawn_stopped(&veh, &env, &anchor, Spawn::Parked), 10.0, law);
        let (a, b) = (look(&veh, &env, &anchor, &settled), look(&veh, &env, &anchor, &fly(&veh, &env, &anchor, settled, 20.0, law)));
        ((b.north - a.north).hypot(b.east - a.east) / 20.0 * 1000.0, b)
    };
    let ((braked, at_rest), (free, _)) = (creep(1.0), creep(0.0));
    println!(
        "Parked on runway 16: altimeter {:.0} ft, pitch {:+.2} deg; creep {braked:.1} mm/s with brakes, {free:.1} mm/s without",
        at_rest.altitude_msl / FT,
        at_rest.pitch.degrees()
    );
    assert_eq!(at_rest.status, Status::Flying);
    assert_eq!(at_rest.contacts, 3);
    assert!((at_rest.altitude_msl / FT - (439.0 + 1.12 / FT)).abs() < 5.0);
    assert!(braked < 4.0 && free < 6.0);
}

#[test]
fn takeoff_from_runway_16_over_real_terrain() {
    let veh = vehicle();
    let (env, anchor) = hpn();
    let law = |s: &Snapshot| {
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
    let s = fly(&veh, &env, &anchor, spawn(&veh, &env, &anchor, Spawn::Parked), 90.0, law);
    let end = look(&veh, &env, &anchor, &s);
    println!(
        "Runway 16 departure after 90 s: {:.0} ft MSL, {:.0} ft above the ground, {:.1} km from the threshold, {:.0} kt",
        end.altitude_msl / FT,
        end.agl / FT,
        end.north.hypot(end.east) / 1000.0,
        end.indicated_airspeed / KT
    );
    assert_eq!(end.status, Status::Flying);
    assert!(end.agl > 150.0 && end.altitude_msl > end.agl, "should be climbing over ground that is itself above sea level");
}

#[test]
fn a_flight_over_terrain_replays_only_with_that_terrain() {
    let (_, anchor) = hpn();
    let tile = hpn_tile();
    let rows = [
        (0u64, [0, 0, 0, 0, 1000, 0]),
        (2400, [350, 0, 0, 0, 1000, 0]),
        (2760, [120, 150, 60, 20, 1000, 0]),
        (3600, [80, -200, -80, 20, 700, 0]),
    ];
    let end = 4800u64;
    let mut session =
        Session::new(Terrain::Tile(tile.clone()), anchor.at, anchor.heading, Spawn::Parked, HZ, Provenance::Integrated).unwrap();
    let mut text = format!(
        "simlog 2\ncore 0.3.0 test\nhz 120\nvehicle c172\nterrain tile {:016x}\nspawn parked 41.07555311 -73.71330558 150\n",
        tile.fingerprint()
    );
    for (i, (tick, raw)) in rows.iter().enumerate() {
        session.advance(&Controls::parse_legacy(*raw).unwrap(), rows.get(i + 1).map_or(end, |r| r.0) - tick).unwrap();
        text += &format!("row {tick} {}\n", raw.map(|x| x.to_string()).join(" "));
    }
    text += &format!("end {end} {:016x}\n", session.fingerprint());
    let log = Log::parse(&text).unwrap();
    assert_eq!(replay(&log, std::slice::from_ref(&tile)).unwrap().1, Verdict::Match);
    assert_eq!(replay(&log, &[]).err(), Some(ReplayError::TerrainNeeded { fingerprint: tile.fingerprint() }));
}
