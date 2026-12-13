//! The DME, the ADF, the marker lamps and the transponder (`c172::radios`) against what the AIM and ICAO Annex 10
//! say they do, on FAA NASR's stations (`nav::DMES`, `nav::NDBS`). Each prints a VALIDATION row.
#![allow(clippy::disallowed_methods)] // tests compare, they do not need bit-portability
mod common;
use common::*;
use simcore::air::{self, Day};
use simcore::c172::avionics::Position;
use simcore::c172::panel::{id, Panel};
use simcore::c172::radios::{self, Power, Radios};
use simcore::c172::systems::System;
use simcore::c172::{self, State, C172};
use simcore::controls::Controls;
use simcore::earth::Earth;
use simcore::env::Geodetic;
use simcore::nav;
use simcore::num::Angle;
use simcore::snapshot::Snapshot;
use simcore::world::{Anchor, Spawn};

const NM: f64 = 1852.0;
const INHG: f64 = 3386.389;

fn row(name: &str, source: &str, expected: &str, got: String, pass: bool) {
    println!("VALIDATION | radios | {name} | {source} | {expected} | {got} | {}", if pass { "PASS" } else { "FAIL" });
}

fn wire(s: &Snapshot, name: &str) -> f64 {
    simcore::snapshot::WIRE.iter().find(|(n, _)| *n == name).map(|(_, get)| get(s)).unwrap()
}

fn set(s: &mut State, item: usize, value: i32) {
    c172::set(s, item, value, true).unwrap();
}

/// Level flight, `height_ft` above a field at Westchester's elevation, heading `heading` true, 100 kt.
fn flying(at: (f64, f64), heading: f64, height_ft: f64, env: Earth) -> (C172, Earth, Anchor, State) {
    let veh = vehicle();
    let anchor = Anchor::on_ground(&env, Geodetic::parse(at.0, at.1).unwrap(), Angle::from_degrees(heading));
    let s = spawn(&veh, &env, &anchor, Spawn::Airborne { height: height_ft * FT, speed: 100.0 * KT });
    (veh, env, anchor, s)
}

/// Wings level on the heading it has, the power held: a straight line for a minute or two.
fn straight(throttle: f64) -> impl Fn(&Snapshot) -> Controls {
    move |x| {
        let roll = (-x.roll.radians() * 2.0 - x.body_rate[0] * 0.3).clamp(-0.5, 0.5);
        let pitch = ((0.03 - x.pitch.radians()) * 2.0 - x.body_rate[1] * 0.5).clamp(-0.5, 0.5);
        analog(pitch, roll, (x.beta.radians() * 2.0).clamp(-0.3, 0.3), throttle)
    }
}

#[test]
fn the_dme_reads_slant_range_within_its_reach() {
    let site = nav::dme_on(116.60).unwrap();
    let antenna = site.elevation_m + radios::ANTENNA;
    // Directly over the antenna, one nautical mile above it: slant range is the straight line, 1.00 nm.
    let over = Position { lat: site.lat_deg, lon: site.lon_deg, altitude: antenna + NM, height: NM, variation: -13.0 };
    let one = radios::slant_range(116.60, &over).unwrap() / NM;
    // 20 nm out at 6,000 ft above it: sqrt(20^2 + 0.99^2) = 20.02 nm, against 20.00 over the ground.
    let (lat, lon) = nav::displace(site.lat_deg, site.lon_deg, 200.0, 20.0 * NM);
    let out = Position { lat, lon, altitude: antenna + 6000.0 * FT, height: 6000.0 * FT, variation: -13.0 };
    let twenty = radios::slant_range(116.60, &out).unwrap() / NM;
    // (20 nm placed on the tangent plane at the station, measured on the one at the aircraft: 0.01 nm apart.)
    let (_, ground) = nav::bearing_distance_to(lat, lon, site.lat_deg, site.lon_deg);
    // Beyond line of sight at 1,000 ft (38.9 nm plus the antenna's 2.8): none; a localizer without a DME: none.
    let (lat, lon) = nav::displace(site.lat_deg, site.lon_deg, 200.0, 45.0 * NM);
    let far = Position { lat, lon, altitude: 1000.0 * FT, height: 1000.0 * FT, variation: -13.0 };
    let beale = Position { lat: 39.13, lon: -121.43, altitude: 1000.0 * FT, height: 1000.0 * FT, variation: 16.0 };
    let pass = (one - 1.0).abs() < 1e-3
        && (twenty - ((ground / NM).powi(2) + (6000.0 * FT / NM).powi(2)).sqrt()).abs() < 1e-9
        && (twenty - 20.024).abs() < 0.02
        && radios::slant_range(116.60, &far).is_none()
        && radios::slant_range(109.50, &beale).is_none();
    row(
        "DME slant range: over CMK 1 nm up; 20 nm out at 6,000 ft; 45 nm at 1,000 ft; Beale's ILS",
        "AIM 1-1-7 (SLANT RANGE; 199 NM at line-of-sight altitude); FAA NASR (no DME at Beale)",
        "1.000 nm; 20.024 nm; none; none",
        format!("{one:.3} nm; {twenty:.3} nm; {:?}; {:?}", radios::slant_range(116.60, &far), radios::slant_range(109.50, &beale)),
        pass,
    );
    assert!(pass, "{one} {twenty} {ground}");
    // Westchester's ILS/DME, channel 34X, at its site between the runways.
    let ihpn = nav::dme_on(109.70).unwrap();
    assert_eq!(ihpn.channel, "34X");
    let (lat, lon) = nav::displace(ihpn.lat_deg, ihpn.lon_deg, 330.0, 8.0 * NM);
    let r = radios::slant_range(109.70, &Position { lat, lon, altitude: 2500.0 * FT, height: 2061.0 * FT, variation: -13.0 }).unwrap();
    assert!((r / NM - 8.0).abs() < 0.05, "{}", r / NM);
}

#[test]
fn the_dme_locks_and_its_ground_speed_is_the_closure_rate() {
    // 25 nm south of Carmel, heading straight at it (bearing 21 deg true from there), 3,000 ft.
    let site = nav::dme_on(116.60).unwrap();
    let (lat, lon) = nav::displace(site.lat_deg, site.lon_deg, 201.0, 25.0 * NM);
    let (veh, env, anchor, mut s) = flying((lat, lon), 21.0, 3000.0, Earth::level(439.0 * FT));
    set(&mut s, id::NAV1_ACTIVE, 116_600);
    set(&mut s, id::DME_SOURCE, radios::DME_NAV1);
    let s1 = fly(&veh, &env, &anchor, s, 1.0, straight(0.72));
    let locking = wire(&look(&veh, &env, &anchor, &s1), "dme_valid");
    let s = fly(&veh, &env, &anchor, s1, 60.0, straight(0.72));
    let x = look(&veh, &env, &anchor, &s);
    let (range, speed, minutes) = (wire(&x, "dme_range"), wire(&x, "dme_ground_speed"), wire(&x, "dme_minutes"));
    let ground = x.ground_speed / KT;
    let pass =
        locking == 0.0 && wire(&x, "dme_valid") == 1.0 && (speed - ground).abs() < 2.0 && (minutes - range / speed * 60.0).abs() < 0.05;
    row(
        "DME flown straight at CMK from 25 nm: ground speed and time to station",
        "AIM 1-1-7; design (the slant range's closure rate)",
        &format!("searching at 1 s; {ground:.1} kt over the ground"),
        format!("{range:.2} nm, {speed:.1} kt, {minutes:.1} min; at 1 s valid {locking}"),
        pass,
    );
    assert!(pass);
    // HOLD keeps Carmel when NAV 1 is retuned to the localizer; NAV 1 again ranges on Westchester's ILS/DME.
    let mut s = s;
    set(&mut s, id::DME_SOURCE, radios::DME_HOLD);
    set(&mut s, id::NAV1_ACTIVE, 109_700);
    let held = fly(&veh, &env, &anchor, s, 3.0, straight(0.72));
    let x = look(&veh, &env, &anchor, &held);
    assert_eq!(wire(&x, "dme_valid"), 1.0);
    assert!((wire(&x, "dme_range") - range).abs() < 0.3, "held on CMK: {} against {range}", wire(&x, "dme_range"));
    let mut s = held;
    set(&mut s, id::DME_SOURCE, radios::DME_NAV1);
    let ils = look(&veh, &env, &anchor, &fly(&veh, &env, &anchor, s, 3.0, straight(0.72)));
    assert!(wire(&ils, "dme_valid") == 1.0 && (wire(&ils, "dme_range") - range).abs() > 3.0, "{}", wire(&ils, "dme_range"));
}

#[test]
fn the_dme_abeam_reads_less_than_the_ground_speed() {
    // Abeam: flying east 5 nm south of Carmel, the slant range barely changes; the DME's speed is far under 100 kt.
    let site = nav::dme_on(116.60).unwrap();
    let (lat, lon) = nav::displace(site.lat_deg, site.lon_deg, 180.0, 5.0 * NM);
    let (veh, env, anchor, mut s) = flying((lat, lon), 90.0, 3000.0, Earth::level(439.0 * FT));
    set(&mut s, id::NAV1_ACTIVE, 116_600);
    let s = fly(&veh, &env, &anchor, s, 10.0, straight(0.72));
    let x = look(&veh, &env, &anchor, &s);
    let speed = wire(&x, "dme_ground_speed");
    row(
        "DME abeam CMK at 5 nm",
        "AIM 1-1-7 (slant range); design",
        "well under the 100 kt over the ground",
        format!("{speed:.1} kt"),
        speed.abs() < 20.0,
    );
    assert!(speed.abs() < 20.0);
}

#[test]
fn the_adf_points_at_frikk_and_parks_on_ant() {
    // 10 nm north of FRIKK (407 kHz, a compass locator: 15 nm), heading 90 true: the beacon is behind the right wing,
    // at a relative bearing near 90 deg.
    let ndb = nav::ndb_on(407).unwrap();
    let (lat, lon) = nav::displace(ndb.lat_deg, ndb.lon_deg, 0.0, 10.0 * NM);
    let (veh, env, anchor, mut s) = flying((lat, lon), 90.0, 3000.0, Earth::level(439.0 * FT));
    set(&mut s, id::ADF_FREQUENCY, 407);
    set(&mut s, id::ADF_MODE, radios::ADF_ADF);
    let s = fly(&veh, &env, &anchor, s, 5.0, straight(0.72));
    let x = look(&veh, &env, &anchor, &s);
    let heading = x.heading.radians().to_degrees();
    let (bearing, _) = nav::bearing_distance_to(x.at.lat().degrees(), x.at.lon().degrees(), ndb.lat_deg, ndb.lon_deg);
    let want = (bearing - heading).rem_euclid(360.0);
    let want = if want > 180.0 { want - 360.0 } else { want };
    let needle = wire(&x, "adf_needle");
    let pass = wire(&x, "adf_signal") == 1.0 && (needle - want).abs() < 1.0;
    row(
        "ADF on FRIKK (LOM, 407 kHz) from 10 nm north, heading east",
        "FAA NASR (FR, 40.7765 N 73.4825 W); AIM TBL 1-1-8 (compass locator 15 nm)",
        &format!("{want:.1} deg relative"),
        format!("{needle:.1} deg"),
        pass,
    );
    assert!(pass);
    // ANT parks the needle at 90; out of range (20 nm) in ADF mode it stays where it was.
    let mut s = s;
    set(&mut s, id::ADF_MODE, radios::ADF_ANT);
    let parked = wire(&look(&veh, &env, &anchor, &fly(&veh, &env, &anchor, s, 3.0, straight(0.72))), "adf_needle");
    assert!((parked - radios::ADF_PARK).abs() < 1e-9, "{parked}");
    let (lat, lon) = nav::displace(ndb.lat_deg, ndb.lon_deg, 0.0, 20.0 * NM);
    let p = Panel::running();
    let mut panel = p;
    panel.values[id::ADF_FREQUENCY] = 407;
    panel.values[id::ADF_MODE] = radios::ADF_ADF;
    let far = Position { lat, lon, altitude: 3000.0 * FT, height: 3000.0 * FT, variation: -13.0 };
    let power = Power { dme: true, adf: true, audio: true };
    let r = radios::advance(&Radios { adf_needle: 33.0, ..Radios::default() }, &panel, &power, &far, 0.0, 1.0);
    assert_eq!(r.adf_needle, 33.0);
    assert!(!radios::adf(&r, &panel, &power, &far).signal);
    // The marker lamps light on TEST only: NASR lists no marker beacons at Westchester or Beale.
    panel.values[id::MARKER] = radios::MARKER_TEST;
    assert_eq!(radios::adf(&r, &panel, &power, &far).markers, [true; 3]);
    panel.values[id::MARKER] = 1;
    assert_eq!(radios::adf(&r, &panel, &power, &far).markers, [false; 3]);
}

#[test]
fn mode_c_reports_pressure_altitude_in_hundreds() {
    // The Annex's code table: each code is centred on its hundred, so 949 ft reports 900 and 950 reports 1,000.
    let cases = [(949.0, 900.0), (950.0, 1000.0), (1049.0, 1000.0), (1050.0, 1100.0), (-49.0, 0.0), (-51.0, -100.0)];
    let wrong: Vec<_> = cases.iter().filter(|(ft, want)| radios::encode(*ft) != *want).collect();
    row(
        "Mode C: 949, 950, 1,049, 1,050, -49, -51 ft",
        "ICAO Annex 10 vol. IV 3.1.1.7.12.2.3 (100-ft increments) and its code table (950 to 1 050 is 1 000)",
        "900, 1,000, 1,000, 1,100, 0, -100",
        if wrong.is_empty() { "as the table".into() } else { format!("wrong {wrong:?}") },
        wrong.is_empty(),
    );
    assert!(wrong.is_empty());
}

#[test]
fn mode_c_ignores_the_altimeter_setting_and_freezes_with_the_static_port() {
    // On a 30.30 in. Hg day, 2,000 ft above Westchester's field: the altimeter set to 30.30 reads about 2,439 ft; the
    // encoder reports the pressure altitude, about 350 ft less, to the nearest hundred.
    let day = Day::parse(30.30 * INHG, 0.0).unwrap();
    let (veh, env, anchor, s) = flying((41.4, -73.8), 0.0, 2000.0, Earth::level(439.0 * FT).on_day(day));
    let s = fly(&veh, &env, &anchor, s, 2.0, straight(0.72));
    let x = look(&veh, &env, &anchor, &s);
    let pressure_altitude = simcore::air::Standard::new().pressure_altitude(x.static_pressure) / FT;
    let at_qnh = air::indicated_altitude(&simcore::air::Standard::new(), x.static_pressure, 30.30 * INHG) / FT;
    let reported = wire(&x, "transponder_altitude");
    let pass = wire(&x, "transponder_altitude_valid") == 1.0 && reported == radios::encode(pressure_altitude) && at_qnh - reported > 300.0;
    row(
        "Mode C on a 30.30 day, 2,000 ft above HPN",
        "AIM 4-1-20; 14 CFR 91.217 (pressure altitude, 29.92 datum)",
        &format!("{:.0} ft (pressure altitude {pressure_altitude:.0}), altimeter at QNH {at_qnh:.0}", radios::encode(pressure_altitude)),
        format!("{reported:.0} ft"),
        pass,
    );
    assert!(pass);
    // The static port blocks, then the aircraft descends more than 300 ft: the report stays.
    let mut s = s;
    set(&mut s, panel_count() + System::Static.code() as usize, 1);
    let s = fly(&veh, &env, &anchor, s, 60.0, straight(0.1));
    let y = look(&veh, &env, &anchor, &s);
    assert!(x.altitude_msl - y.altitude_msl > 100.0, "it descended {} m", x.altitude_msl - y.altitude_msl);
    assert_eq!(wire(&y, "transponder_altitude"), reported, "frozen with the altimeter");
    // The encoder fails: still replying, no altitude. IDENT: the pulse and the lamp for 18 s.
    let mut s = s;
    set(&mut s, panel_count() + System::Encoder.code() as usize, 1);
    set(&mut s, id::TRANSPONDER_IDENT, 1);
    let s = fly(&veh, &env, &anchor, s, 17.0, straight(0.72));
    let z = look(&veh, &env, &anchor, &s);
    assert_eq!((wire(&z, "transponder_replying"), wire(&z, "transponder_altitude_valid")), (1.0, 0.0));
    assert_eq!(
        (wire(&z, "transponder_ident_active"), wire(&z, "transponder_lamp"), wire(&z, "transponder_reply_code")),
        (1.0, 1.0, 1200.0)
    );
    let done = look(&veh, &env, &anchor, &fly(&veh, &env, &anchor, s, 1.5, straight(0.72)));
    let pass = wire(&done, "transponder_ident_active") == 0.0 && wire(&done, "transponder_lamp") == 0.0;
    row(
        "IDENT: the special position pulse and the reply lamp",
        "ICAO Annex 10 vol. IV 3.1.1.7.13 (15 to 30 s); 3.1.2.6.10.1.3 (18 s +-1)",
        "on at 17 s, off at 18.5 s",
        format!("on at 17 s; at 18.5 s {}", wire(&done, "transponder_ident_active")),
        pass,
    );
    assert!(pass);
}

fn panel_count() -> usize {
    simcore::c172::panel::COUNT
}
