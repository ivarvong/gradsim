//! The nav receivers' service volumes (AIM 1-1-8, 1-1-9) and the autopilot flying the aircraft against the
//! practical-test tolerances a pilot is held to (FAA-S-ACS-6C private pilot: heading +-10 deg, altitude +-100 ft;
//! FAA-S-ACS-8C instrument: the ILS within 3/4 scale). Each prints a VALIDATION row.
#![allow(clippy::disallowed_methods)] // tests compare, they do not need bit-portability
mod common;
use common::*;
use simcore::c172::avionics::{self, Position};
use simcore::c172::panel::{id, Panel};
use simcore::c172::{self, State, C172};
use simcore::controls::Controls;
use simcore::earth::Earth;
use simcore::env::Geodetic;
use simcore::nav;
use simcore::num::Angle;
use simcore::snapshot::Snapshot;
use simcore::world::{Anchor, Spawn};

fn row(name: &str, source: &str, expected: &str, got: String, pass: bool) {
    println!("VALIDATION | avionics | {name} | {source} | {expected} | {got} | {}", if pass { "PASS" } else { "FAIL" });
}

fn tuned(nav1_khz: i32, obs: i32) -> Panel {
    let mut p = Panel::running();
    p.values[id::NAV1_ACTIVE] = nav1_khz;
    p.values[id::OBS1] = obs;
    p
}

fn at(lat: f64, lon: f64, height_ft: f64) -> Position {
    Position { lat, lon, altitude: height_ft * FT, height: height_ft * FT, variation: -13.0 }
}

#[test]
fn a_vor_is_received_within_line_of_sight_and_flagged_beyond() {
    let s = &nav::CMK;
    let p = tuned(116_600, 0);
    // At 1,000 ft the horizon is 1.23 sqrt(1000) = 38.9 nm, and 5.0 nm more for the station's antenna.
    let reach = avionics::line_of_sight(1000.0 * FT, avionics::VOR_ANTENNA) / 1852.0;
    let place = |nm: f64| {
        let (lat, lon) = nav::displace(s.lat_deg, s.lon_deg, 200.0, nm * 1852.0);
        avionics::receiver(&p, 0, true, &Position { altitude: 1000.0 * FT + s.elevation_m, ..at(lat, lon, 1000.0) })
    };
    let (near, far) = (place(reach - 3.0), place(reach + 3.0));
    let pass = near.flag != 2 && far.flag == 2;
    row(
        "CMK VOR at 1,000 ft AGL",
        "AIM 1-1-8 (line of sight)",
        &format!("received inside {reach:.1} nm, OFF beyond"),
        format!("{:.1} nm flag {}, {:.1} nm flag {}", reach - 3.0, near.flag, reach + 3.0, far.flag),
        pass,
    );
    assert!(pass);
    // Unpowered: flagged.
    assert_eq!(avionics::receiver(&p, 0, false, &at(s.lat_deg + 0.2, s.lon_deg, 3000.0)).flag, 2);
}

#[test]
fn the_localizer_and_glideslope_have_their_service_volumes() {
    let ap = &nav::APPROACHES[0];
    let p = tuned(109_700, 0);
    // Points from the localizer antenna: `nm` out, `off` degrees off the course, high enough to see it.
    let place = |nm: f64, off: f64| {
        let (lat, lon) = nav::displace(ap.localizer_lat, ap.localizer_lon, ap.inbound_true + 180.0 + off, nm * 1852.0);
        let height = 3000.0;
        avionics::receiver(&p, 0, true, &Position { altitude: (height + 439.0) * FT, ..at(lat, lon, height) })
    };
    let cases = [
        ("17 nm, 5 deg off", place(17.0, 5.0).flag == 1),
        ("19 nm on course", place(19.0, 0.0).flag == 2),
        ("12 nm, 20 deg off", place(12.0, 20.0).flag == 2),
        ("9 nm, 30 deg off", place(9.0, 30.0).flag == 1),
        ("9 nm, 40 deg off", place(9.0, 40.0).flag == 2),
        ("glideslope 9 nm, 5 deg off", place(9.0, 5.0).glideslope_valid),
        ("no glideslope 11 nm", !place(11.0, 0.0).glideslope_valid),
        ("no glideslope 9 nm, 10 deg off", !place(9.0, 10.0).glideslope_valid),
    ];
    let failed: Vec<_> = cases.iter().filter(|(_, ok)| !ok).map(|(n, _)| *n).collect();
    row(
        "I-HPN service volume",
        "AIM 1-1-9",
        "LOC 18 nm within 10 deg, 10 nm within 35; GS 10 nm within 8 deg",
        if failed.is_empty() { "all 8 points as published".into() } else { format!("wrong at {failed:?}") },
        failed.is_empty(),
    );
    assert!(failed.is_empty());
    let course = place(10.0, 0.0).course;
    assert!((course - 163.0).abs() < 2.0, "{course}");
}

/// Level flight at HPN, `height_ft` above the ground, heading `heading` true, 100 kt.
fn hpn(at: (f64, f64), heading: f64, height_ft: f64) -> (C172, Earth, Anchor, State) {
    let veh = vehicle();
    let env = Earth::level(439.0 * FT);
    let anchor = Anchor::on_ground(&env, Geodetic::parse(at.0, at.1).unwrap(), Angle::from_degrees(heading));
    let s = spawn(&veh, &env, &anchor, Spawn::Airborne { height: height_ft * FT, speed: 100.0 * KT });
    (veh, env, anchor, s)
}

fn set(s: &mut State, item: usize, value: i32) {
    c172::set(s, item, value, true).unwrap();
}

fn power(throttle: f64) -> impl Fn(&Snapshot) -> Controls {
    move |_| analog(0.0, 0.0, 0.0, throttle)
}

fn wire(s: &Snapshot, name: &str) -> f64 {
    simcore::snapshot::WIRE.iter().find(|(n, _)| *n == name).map(|(_, get)| get(s)).unwrap()
}

#[test]
fn the_autopilot_holds_altitude_and_turns_to_the_bug() {
    let (veh, env, anchor, mut s) = hpn((41.3, -73.9), 0.0, 3000.0);
    set(&mut s, id::AUTOPILOT, 1);
    set(&mut s, id::AP_VERTICAL, avionics::ALT);
    set(&mut s, id::AP_LATERAL, avionics::ROL);
    let s = fly(&veh, &env, &anchor, s, 30.0, power(0.72));
    let start = wire(&look(&veh, &env, &anchor, &s), "altimeter_altitude");
    // Then turn to a bug 90 deg right of the heading indicator, holding the altitude.
    let mut s = s;
    let dg = wire(&look(&veh, &env, &anchor, &s), "heading_indicator").to_degrees();
    let bug = (dg + 90.0).rem_euclid(360.0).round() as i32;
    set(&mut s, id::HEADING_BUG, bug);
    set(&mut s, id::AP_LATERAL, avionics::HDG);
    let (mut worst_alt, mut max_bank, mut max_rate) = (0.0f64, 0.0f64, 0.0f64);
    for _ in 0..(150 * HZ) {
        let snap = look(&veh, &env, &anchor, &s);
        worst_alt = worst_alt.max((wire(&snap, "altimeter_altitude") - start).abs());
        max_bank = max_bank.max(snap.roll.radians().abs().to_degrees());
        max_rate = max_rate.max(wire(&snap, "turn_needle").abs());
        s = step(&veh, &env, &s, &analog(0.0, 0.0, 0.0, 0.72));
    }
    let snap = look(&veh, &env, &anchor, &s);
    let off = ((wire(&snap, "heading_indicator").to_degrees() - bug as f64 + 540.0).rem_euclid(360.0) - 180.0).abs();
    let pass = off < 5.0 && worst_alt / FT < 100.0 && max_rate < 1.15 && max_bank < 25.0;
    row(
        "autopilot: 90 deg turn to the bug in ALT",
        "FAA-S-ACS-6C (heading +-10 deg, altitude +-100 ft); standard-rate limit",
        "on the bug within 5 deg; altitude within 100 ft; at most standard rate",
        format!(
            "{off:.1} deg off after 150 s; altitude within {:.0} ft; {max_rate:.2} standard rates, bank {max_bank:.0} deg",
            worst_alt / FT
        ),
        pass,
    );
    assert!(pass);
}

#[test]
fn the_autopilot_climbs_at_the_selected_rate() {
    let (veh, env, anchor, mut s) = hpn((41.3, -73.9), 0.0, 3000.0);
    set(&mut s, id::AUTOPILOT, 1);
    set(&mut s, id::AP_VS, 500);
    let s = fly(&veh, &env, &anchor, s, 30.0, power(1.0));
    let a = wire(&look(&veh, &env, &anchor, &s), "altimeter_altitude");
    let s = fly(&veh, &env, &anchor, s, 60.0, power(1.0));
    let b = wire(&look(&veh, &env, &anchor, &s), "altimeter_altitude");
    let rate = (b - a) / FT;
    let pass = (rate - 500.0).abs() < 50.0;
    row("autopilot: VS +500 ft/min, full throttle", "selected rate", "500 +- 50 ft/min", format!("{rate:.0} ft/min"), pass);
    assert!(pass);
}

#[test]
fn the_autopilot_flies_the_hpn_16_ils() {
    let ap = &nav::APPROACHES[0];
    // 9 nm out on the localizer, 15 deg off the course and below the glideslope (2,000 ft above the threshold).
    let (lat, lon) = nav::displace(ap.threshold_lat, ap.threshold_lon, ap.inbound_true + 180.0, 9.0 * 1852.0);
    let (veh, env, anchor, mut s) = hpn((lat, lon), ap.inbound_true + 15.0, 2000.0);
    set(&mut s, id::NAV1_ACTIVE, 109_700);
    set(&mut s, id::AUTOPILOT, 1);
    set(&mut s, id::AP_LATERAL, avionics::APR);
    set(&mut s, id::AP_VERTICAL, avionics::ALT);
    let mut worst_loc = 0.0f64;
    let mut worst_gs = 0.0f64;
    let mut captured_at = None;
    let mut t = 0.0;
    let mut throttle = 0.7;
    loop {
        let snap = look(&veh, &env, &anchor, &s);
        let r = snap.c172.unwrap();
        if r.autopilot.glideslope != 0.0 && captured_at.is_none() {
            captured_at = Some(t);
            throttle = 0.5;
        }
        // From 6 nm to 1 nm, on the approach (after the intercepts).
        let (n, e) = nav::offset_from(ap.threshold_lat, ap.threshold_lon, wire(&snap, "lat").to_degrees(), wire(&snap, "lon").to_degrees());
        let distance = (n * n + e * e).sqrt() / 1852.0;
        if distance < 1.0 || t > 600.0 {
            break;
        }
        if distance < 6.0 {
            worst_loc = worst_loc.max(r.nav[0].needle.abs());
            if captured_at.is_some() {
                worst_gs = worst_gs.max(r.nav[0].glideslope.abs());
            }
        }
        s = step(&veh, &env, &s, &analog(0.0, 0.0, 0.0, throttle));
        t += 1.0 / HZ as f64;
    }
    let pass = captured_at.is_some() && worst_loc < 0.75 && worst_gs < 0.75;
    row(
        "autopilot: I-HPN 16 coupled, 15 deg intercept from below the glideslope",
        "FAA-S-ACS-8C (ILS within 3/4 scale)",
        "localizer and glideslope within 3/4 scale from 6 to 1 nm",
        format!(
            "glideslope captured at {:.0} s; localizer worst {:.2}, glideslope worst {:.2} of full scale",
            captured_at.unwrap_or(f64::NAN),
            worst_loc,
            worst_gs
        ),
        pass,
    );
    assert!(pass);
}

#[test]
fn the_autopilot_disconnects_without_its_breaker_and_leaves_the_trim() {
    let (veh, env, anchor, mut s) = hpn((41.3, -73.9), 0.0, 3000.0);
    set(&mut s, id::AUTOPILOT, 1);
    set(&mut s, id::AP_VERTICAL, avionics::ALT);
    let mut s = fly(&veh, &env, &anchor, s, 60.0, power(0.72));
    let trim = s.discrete.systems.autopilot.trim;
    assert_eq!(s.discrete.systems.autopilot.engaged, 1.0);
    set(&mut s, id::CB_AUTOPILOT, 0);
    let s = step(&veh, &env, &s, &analog(0.0, 0.0, 0.0, 0.72));
    let a = s.discrete.systems.autopilot;
    let pass = a.engaged == 0.0 && a.servo == [0.0; 2] && a.trim == trim;
    row(
        "autopilot breaker pulled",
        "the design (servos release; trim stays)",
        "disengaged, servos free, trim where it was",
        format!("engaged {}, servos {:?}, trim {:.3} (was {trim:.3})", a.engaged, a.servo, a.trim),
        pass,
    );
    assert!(pass);
}

#[test]
fn a_flight_that_never_engages_the_autopilot_is_unchanged() {
    // The servos add nothing until they move: the state's autopilot words stay zero.
    let (veh, env, anchor, s) = hpn((41.3, -73.9), 0.0, 3000.0);
    let s = fly(&veh, &env, &anchor, s, 5.0, power(0.72));
    assert_eq!(s.discrete.systems.autopilot, avionics::Autopilot::default());
}
