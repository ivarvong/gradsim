//! The ground: tyres that hold. A parked aircraft stays where it is on a slope and in a crosswind, a rolling tyre's
//! side force is Smiley and Horne's (NACA TN 4110), and a crosswind take-off roll needs the pilot's feet and
//! answers them. Each check prints one `VALIDATION | item | published | modelled | tolerance | outcome | source` line.
#![allow(clippy::disallowed_methods)] // tests compare, they do not need bit-portability
mod common;
use common::*;
use simcore::c172::scenario::Scenario;
use simcore::controls::Controls;
use simcore::env::Geodetic;
use simcore::num::Angle;
use simcore::session::Session;
use simcore::snapshot::Provenance;
use simcore::terrain::{Terrain, Tile};
use simcore::vehicle::{grip, Tread, Tyre};
use simcore::world::Spawn;

fn row(item: &str, published: f64, modelled: f64, tolerance: f64, unit: &str, source: &str) {
    let pass = (modelled - published).abs() <= tolerance;
    println!(
        "VALIDATION | {item} | {published:.4} {unit} | {modelled:.4} {unit} | {tolerance} {unit} | {} | {source}",
        if pass { "PASS" } else { "MISS" }
    );
    assert!(pass, "{item}: modelled {modelled} against {published} beyond {tolerance} {unit}");
}

/// A plane of ground rising to the north at `grade` (rise over run), as a terrain tile around `at`.
fn slope(at: (f64, f64), grade: f64) -> Tile {
    let step = 0.01_f64;
    let (south, west) = (at.0 - step / 2.0, at.1 - step / 2.0);
    // Metres along the meridian for `step` degrees at this latitude (WGS-84).
    let (a, e2) = (6_378_137.0_f64, 0.006_694_379_990_14_f64);
    let s = at.0.to_radians().sin();
    let north_m = a * (1.0 - e2) / (1.0 - e2 * s * s).powf(1.5) * step.to_radians();
    let rise = grade * north_m;
    let scale = 0.001;
    let raw = (rise / scale).round() as u16;
    let mut body = Vec::new();
    body.extend_from_slice(b"SIMTILE1");
    body.extend_from_slice(&2u32.to_le_bytes());
    body.extend_from_slice(&2u32.to_le_bytes());
    for x in [south, west, step, scale, 100.0] {
        body.extend_from_slice(&x.to_le_bytes());
    }
    body.extend_from_slice(&2u32.to_le_bytes());
    body.extend_from_slice(&2u32.to_le_bytes());
    for _ in 0..4 {
        body.extend_from_slice(&0.0f32.to_le_bytes());
    }
    // Row-major from the south-west corner: the south row low, the north row high.
    for h in [0u16, 0, raw, raw] {
        body.extend_from_slice(&h.to_le_bytes());
    }
    let print = body.iter().fold(0xcbf2_9ce4_8422_2325_u64, |h, b| (h ^ *b as u64).wrapping_mul(0x0000_0100_0000_01b3));
    body.extend_from_slice(&print.to_le_bytes());
    Tile::parse(&body).expect("the slope tile parses")
}

const PLACE: (f64, f64) = (36.013_615, -75.672_877_6);

fn parked(terrain: Terrain, heading: f64, text: &str) -> Session {
    let at = Geodetic::parse(PLACE.0, PLACE.1).unwrap();
    let scenario = Scenario::parse(text).unwrap();
    Session::c172(terrain, at, Angle::from_degrees(heading), Spawn::Parked, &scenario, HZ, Provenance::Integrated).unwrap()
}

fn brakes(on: f64) -> Controls {
    Controls::from_analog([0.0, 0.0, 0.0, 0.0, 0.0, on]).unwrap()
}

/// How far the aircraft moves over the ground, and how far its nose swings, between `from` and `to` seconds.
fn drift(s: &mut Session, u: &Controls, from: f64, to: f64) -> (f64, f64) {
    s.advance(u, (from * HZ as f64) as u64).unwrap();
    let a = s.snapshot();
    s.advance(u, ((to - from) * HZ as f64) as u64).unwrap();
    let b = s.snapshot();
    ((b.north - a.north).hypot(b.east - a.east), (b.heading.radians() - a.heading.radians()).abs())
}

#[test]
fn the_tyre_is_smiley_and_hornes() {
    let veh = vehicle();
    let Tread::Tyre(tyre) = veh.gear[2].tread else { panic!("the main gear has a tyre") };
    // The right main's share of 2,400 lb at rest.
    let load = 4_366.0;
    let s = tyre.at(load);
    let delta = tyre.deflection(load);
    let (w, d, p, pr) = (tyre.width, tyre.diameter, tyre.pressure, tyre.rated_pressure);
    // Eq. 23 forwards from the deflection the model solved for.
    let x = delta / w;
    let back = (p + 0.08 * pr) * w * (w * d).sqrt() * 2.4 * (x - 0.03);
    row("6.00-6 at 28 psi: eq. 23 returns the load from the solved deflection", load, back, 1.0, "N", "NACA TN 4110 eq. 23");
    // Cornering power two ways: the model's (L_y + h) K_lambda (eq. 83) against the empirical eq. 82 with
    // C_c = 69 per radian for a type III tyre. The report gives eq. 82 as good to about 20 %.
    let n83 = s.relaxation * s.lateral;
    let dd = delta / d;
    let n82 = 69.0 * (p + 0.44 * pr) * w * w * if dd <= 0.0875 { 1.2 * dd - 8.8 * dd * dd } else { 0.0674 - 0.34 * dd };
    println!(
        "TYRE 6.00-6, 28 psi, {load:.0} N: deflection {:.1} mm ({:.3} d), K_lambda {:.1} kN/m, K_x {:.1} kN/m, L_y + h {:.3} m, N {:.1} kN/rad ({:.2} per unit load; was 3.0)",
        delta * 1e3,
        dd,
        s.lateral / 1e3,
        s.fore_aft / 1e3,
        s.relaxation,
        n83 / 1e3,
        n83 / load
    );
    row(
        "Cornering power, (L_y + h) K_lambda against the empirical formula",
        n82 / 1e3,
        n83 / 1e3,
        0.2 * n82 / 1e3,
        "kN/rad",
        "NACA TN 4110 eqs. 82 and 83",
    );

    // Rolling steadily at a yaw angle the side force is eq. 79 with phi = N psi / (mu F_z) (eq. 80).
    let mu = 0.7;
    for psi_deg in [1.0_f64, 3.0, 6.0, 10.0, 20.0] {
        let psi = psi_deg.to_radians();
        let (along, across) = (15.0, 15.0 * psi.tan());
        let mut z = [0.0; 2];
        let h = 1.0 / 2000.0;
        let mut force = 0.0;
        for _ in 0..8000 {
            let (f, rate) = grip([s.fore_aft, s.lateral], Some(s.relaxation), load, 0.02 * load, mu * load, z, along, across);
            z = [z[0] + rate[0] * h, z[1] + rate[1] * h];
            force = -f[1];
        }
        let phi = (n83 * psi.tan() / (mu * load)).min(1.5);
        let published = phi - 4.0 * phi * phi * phi / 27.0;
        row(
            &format!("Side force over mu F_z, rolling at {psi_deg:.0} deg yaw"),
            published,
            force / (mu * load),
            0.005,
            "",
            "NACA TN 4110 eqs. 79, 80",
        );
    }
    // Standing still, a small sideways push meets the static lateral spring K_lambda (eq. 33).
    let (f, _) = grip([s.fore_aft, s.lateral], Some(s.relaxation), load, 0.02 * load, mu * load, [0.0, 0.001], 0.0, 0.0);
    row("Static lateral stiffness at 1 mm", s.lateral / 1e3, -f[1] / 0.001 / 1e3, 0.01 * s.lateral / 1e3, "kN/m", "NACA TN 4110 eq. 33");
    // A second tyre type builds too (the SR-71's mains are type VII).
    let vii = Tyre::type_vii(0.6985, 0.1905, 2.861e6, 2.861e6, 3.0).at(3.0e5);
    assert!(vii.lateral > 0.0 && vii.fore_aft > 0.0 && vii.relaxation > 0.0);
}

#[test]
fn parked_on_a_slope_it_stays_put() {
    // Brakes set on a 2 % slope, engine stopped: nose downhill, nose uphill and across the slope.
    for (heading, name) in [(180.0, "nose downhill"), (0.0, "nose uphill"), (90.0, "across the slope")] {
        let mut s = parked(Terrain::Tile(slope(PLACE, 0.02)), heading, "engine stopped");
        let (moved, swung) = drift(&mut s, &brakes(1.0), 20.0, 120.0);
        row(
            &format!("Brakes set on a 2 % slope, {name}: movement from 20 s to 120 s"),
            0.0,
            moved * 1e3,
            1.0e-3,
            "mm",
            "statics: friction holds below its limit",
        );
        assert!(swung < 1.0e-6, "the nose swung {swung} rad");
        assert_eq!(s.snapshot().contacts, 3);
    }
    // Brakes off: rolling resistance (0.02 of the load) holds on a 1.5 % slope and lets go on a 3 % one.
    let mut gentle = parked(Terrain::Tile(slope(PLACE, 0.015)), 180.0, "engine stopped");
    let (moved, _) = drift(&mut gentle, &brakes(0.0), 20.0, 120.0);
    row(
        "Brakes off on a 1.5 % slope: movement from 20 s to 120 s",
        0.0,
        moved * 1e3,
        1.0e-3,
        "mm",
        "rolling resistance 0.02 exceeds the slope",
    );
    let mut steep = parked(Terrain::Tile(slope(PLACE, 0.03)), 180.0, "engine stopped");
    let (rolled, _) = drift(&mut steep, &brakes(0.0), 0.0, 20.0);
    // Uniform acceleration g (0.03 - 0.02) for 20 s is 19.6 m; the nose-down attitude and the air take a little off.
    row("Brakes off on a 3 % slope: distance rolled in 20 s", 19.6, rolled, 2.0, "m", "g (slope - rolling resistance) t^2 / 2");
}

#[test]
fn parked_in_a_crosswind_it_does_not_creep() {
    // 25 kt across the nose from the right, engine stopped, brakes off, level ground: the tyres' side force and
    // rolling resistance hold the aircraft, and it does not weathervane.
    let text = "engine stopped\nwind surface 240 25";
    let mut s = parked(Terrain::Level { elevation: 3.54 }, 150.0, text);
    let (moved, swung) = drift(&mut s, &brakes(0.0), 20.0, 120.0);
    row(
        "Parked in a 25 kt crosswind, brakes off: movement from 20 s to 120 s",
        0.0,
        moved * 1e3,
        1.0e-3,
        "mm",
        "statics: friction holds below its limit",
    );
    row("Parked in a 25 kt crosswind: the nose swings", 0.0, swung.to_degrees(), 1.0e-4, "deg", "statics");
    let x = s.snapshot();
    assert_eq!(x.contacts, 3);
    assert!(x.ground_speed < 1.0e-6, "ground speed {}", x.ground_speed);
}

/// A take-off roll to 50 KIAS with the wind from the right. `feet` chooses whether the pilot steers.
/// Returns the largest distance off the centreline (m), the heading at the end (deg off the runway), and the
/// mean rudder used (positive right).
fn crosswind_roll(kt: f64, feet: bool) -> (f64, f64, f64) {
    let text = format!("wind surface 90 {kt}\nwind 1000 90 {kt}");
    let mut s = parked(Terrain::Level { elevation: 3.54 }, 0.0, &text);
    let start = s.snapshot();
    let (mut off, mut rudder, mut n) = (0.0_f64, 0.0, 0);
    let wrap = |a: f64| (a + core::f64::consts::PI).rem_euclid(2.0 * core::f64::consts::PI) - core::f64::consts::PI;
    for _ in 0..(40 * HZ / 4) {
        let x = s.snapshot();
        if x.c172.unwrap().indicated_airspeed >= 50.0 * KT || x.contacts == 0 {
            break;
        }
        let across = x.runway_across - start.runway_across;
        off = off.max(across.abs());
        let yaw = if feet {
            // Back to the centreline and along it: heading error, track error and yaw rate.
            (wrap(-x.heading.radians()) * 2.5 - across * 0.08 - x.body_rate[2] * 1.5).clamp(-1.0, 1.0)
        } else {
            0.0
        };
        // Aileron into the wind, as the handbook has it, easing off with speed.
        let roll = 0.6 * (1.0 - x.c172.unwrap().indicated_airspeed / (60.0 * KT)).clamp(0.0, 1.0);
        rudder += yaw;
        n += 1;
        s.advance(&analog(0.05, roll, yaw, 1.0), 4).unwrap();
    }
    let end = s.snapshot();
    (off, wrap(end.heading.radians()).to_degrees(), rudder / n.max(1) as f64)
}

#[test]
fn a_crosswind_takeoff_roll_needs_the_feet_and_answers_them() {
    let (off, heading, rudder) = crosswind_roll(12.0, true);
    let (off_free, heading_free, _) = crosswind_roll(12.0, false);
    println!(
        "RESULT 12 kt crosswind roll to 50 KIAS: steered {off:.2} m off the centreline, heading {heading:+.1} deg, mean rudder {rudder:+.3}; feet off {off_free:.1} m, heading {heading_free:+.1} deg"
    );
    row(
        "12 kt crosswind take-off roll, steered: stays within 2 m of the centreline",
        1.0,
        (off < 2.0) as i32 as f64,
        0.0,
        "",
        "AFH ch. 6 (crosswind take-off)",
    );
    row(
        "12 kt crosswind take-off roll, steered: heading within 3 deg at 50 KIAS",
        1.0,
        (heading.abs() < 3.0) as i32 as f64,
        0.0,
        "",
        "AFH ch. 6",
    );
    // Wind from the right weathervanes the nose right; with the engine's left-turning tendencies the net rudder
    // is whatever holds the line, and it is not zero.
    row("12 kt crosswind take-off roll: the rudder is needed", 1.0, (rudder.abs() > 0.02) as i32 as f64, 0.0, "", "AFH ch. 6");
    row(
        "12 kt crosswind take-off roll, feet off: leaves the centreline by more than 5 m or 10 deg",
        1.0,
        (off_free > 5.0 || heading_free.abs() > 10.0) as i32 as f64,
        0.0,
        "",
        "AFH ch. 6 (weathervaning)",
    );
}
