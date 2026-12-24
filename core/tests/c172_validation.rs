//! The Cessna 172P and its environment against published figures. Each check prints one line
//! `VALIDATION | <item> | published | modelled | tolerance | PASS, MISS or CALIBRATION | source`, and asserts the
//! outcome declared here, as `sr71_validation.rs` does: a known miss is declared as a miss, so a model change that
//! turns a pass into a miss (or the reverse) fails the test until README's table ("The Cessna 172P") is brought up
//! to date. CALIBRATION rows are numbers the model was fitted to: listed so the fit stays visible, not as evidence.
//!
//! Sources marked "(recalled)" are figures of the Cessna 172P Pilot's Operating Handbook that this project could not
//! obtain from an official public host; they are from memory, unverified (README, "The Cessna 172P", Sources).
//! Handbook pages that are cited directly come from NTSB accident dockets (public records) and are kept in
//! docs/sources with their SHA-256: items 40478291 (POH pp. 1-4, 5-17 to 5-19), 40175286 (1981 Model 172P
//! Information Manual pp. ii, 4-20, 4-21), 7890077 (POH pp. 3-4, 4-13) and 40423206 (POH pp. 3-16, 3-17).
//! Sources citing "C172P POH (30 May 1980)" with a page are read from that handbook's page images (ManualsLib item
//! 2382555), transcribed in the lab notebook (2026-12-12, sources/poh-172p-section5-and-part60-A2A.md); its section 5
//! tables are flown cell by cell in `qtg.rs`.
//! "TCDS 3A12 Rev. 89" is the FAA type certificate data sheet, revision 89 of 15 September 2026, from the FAA's
//! Dynamic Regulatory System (docs/sources/faa-tcds-3a12-rev89.pdf, its SHA-256 in README's Sources).
#![allow(clippy::disallowed_methods)] // tests compare, they do not need bit-portability
mod common;
use common::*;
use simcore::air::{self, Day, Standard};
use simcore::c172::scenario::Scenario;
use simcore::env::Geodetic;
use simcore::num::Angle;
use simcore::session::Session;
use simcore::snapshot::Provenance;
use simcore::terrain::Terrain;
use simcore::world::Spawn;

#[derive(Clone, Copy, PartialEq, Debug)]
#[allow(dead_code)]
enum Expect {
    Pass,
    Miss,
    Calibration,
}

/// Print the line and check the outcome is the one declared.
#[allow(clippy::too_many_arguments)] // one row of the table, every column named
#[track_caller] // the row names the line that declared it (scripts/validation.mjs links it)
fn check(item: &str, published: f64, modelled: f64, tolerance: f64, relative: bool, expect: Expect, unit: &str, source: &str) {
    let error = if relative { (modelled - published).abs() / published.abs() } else { (modelled - published).abs() };
    let pass = error <= tolerance;
    let tol = if relative { format!("{:.0} %", tolerance * 100.0) } else { format!("{tolerance} {unit}") };
    let word = match (expect, pass) {
        (Expect::Calibration, true) => "CALIBRATION",
        (Expect::Calibration, false) => "CALIBRATION (off)",
        (_, true) => "PASS",
        (_, false) => "MISS",
    };
    let at = std::panic::Location::caller();
    println!(
        "VALIDATION | {item} | {published:.2} {unit} | {modelled:.2} {unit} | {tol} | {word} | {source} | @ {}:{}",
        at.file(),
        at.line()
    );
    match expect {
        Expect::Pass | Expect::Calibration => assert!(pass, "{item}: modelled {modelled} against {published} beyond {tol}"),
        Expect::Miss => assert!(!pass, "{item} now passes: update the README table and declare it a pass"),
    }
}

const INHG: f64 = air::PA_PER_INHG;
/// The stall speeds the 172P's Information Manual prints (docs/sources, its SHA-256 in SHA256SUMS).
/// Runway 16 threshold at Westchester County (FAA NASR, as baked into web/world/world.json): 439.0 ft.
const HPN16: (f64, f64, f64) = (41.075_553_11, -73.713_305_58, 439.0);

fn hpn_parked(day: Day) -> Session {
    let at = Geodetic::parse(HPN16.0, HPN16.1).unwrap();
    let scenario = Scenario { day, ..Scenario::default() };
    Session::c172(Terrain::Tile(hpn_tile()), at, Angle::from_degrees(150.0), Spawn::Parked, &scenario, HZ, Provenance::Integrated).unwrap()
}

#[test]
fn atmosphere_on_the_standard_day_is_the_1976_standard_to_the_bit() {
    let standard = Standard::new();
    for z in [-300.0, 0.0, 133.8, 1000.0, 3048.0, 11_000.0, 15_000.0] {
        assert_eq!(standard.on_day(&Day::STANDARD, z), standard.at(z), "at {z} m");
    }
}

#[test]
fn altimeter_reads_field_elevation_at_westchester() {
    // The altimeter's static port is taken at the centre of mass, 1.12 m (3.7 ft) above the runway at rest.
    let s = hpn_parked(Day::STANDARD).snapshot();
    let reads = s.pressure_altitude / FT - 1.12 / FT;
    check(
        "Altimeter at 29.92, standard day, parked on HPN 16, less the c.g. height",
        HPN16.2,
        reads,
        3.0,
        false,
        Expect::Pass,
        "ft",
        "FAA NASR (HPN 16 threshold elevation)",
    );
    // QNH 30.30: set to it the altimeter reads elevation; at 29.92 it reads low by the pressure altitude of 30.30.
    let day = Day::parse(30.30 * INHG, 0.0).unwrap();
    let s = hpn_parked(day).snapshot();
    let standard = Standard::new();
    let at_qnh = air::indicated_altitude(&standard, s.static_pressure, 30.30 * INHG) / FT - 1.12 / FT;
    check("Altimeter set to QNH 30.30 on a 30.30 day", HPN16.2, at_qnh, 3.0, false, Expect::Pass, "ft", "FAA NASR; definition of QNH");
    let low = (s.pressure_altitude / FT - 1.12 / FT) - HPN16.2;
    check(
        "Same day, altimeter left at 29.92: reads low by",
        -347.0,
        low,
        10.0,
        false,
        Expect::Pass,
        "ft",
        "PHAK FAA-H-8083-25C ch. 8 (about 1 in. Hg per 1,000 ft); 29.92-30.30 by the standard relation",
    );
}

#[test]
fn density_altitude_against_the_pilots_handbook() {
    let standard = Standard::new();
    let da = |pressure_altitude_ft: f64, celsius: f64| {
        let p = standard.pressure_at(air::geopotential(pressure_altitude_ft * FT));
        standard.density_altitude(p / (air::R * (celsius + 273.15))) / FT
    };
    check("Density altitude, 5,048 ft pressure altitude at 30 C", 7_855.0, da(5_048.0, 30.0), 0.02, true, Expect::Pass, "ft", "PHAK ch. 8");
    check(
        "Density altitude, 5,048 ft pressure altitude at -25 C",
        1_232.0,
        da(5_048.0, -25.0),
        0.05,
        true,
        Expect::Pass,
        "ft",
        "PHAK ch. 8",
    );
    check(
        "Density altitude, 5,718 ft pressure altitude at 70 F (chart reading)",
        7_700.0,
        da(5_718.0, (70.0 - 32.0) / 1.8),
        0.03,
        true,
        Expect::Pass,
        "ft",
        "PHAK fig. 11-22, sample problem 1",
    );
    // A hot day in the core: at HPN with +25 C, the air the aircraft sits in has that density altitude.
    let day = Day::parse(air::P0, 25.0).unwrap();
    let s = hpn_parked(day).snapshot();
    let expected = da(s.pressure_altitude / FT, s.outside_air_temperature - 273.15);
    check(
        "Core density altitude, HPN at ISA+25 (against the same relation)",
        expected,
        s.density_altitude / FT,
        1.0,
        false,
        Expect::Pass,
        "ft",
        "consistency",
    );
}

#[test]
fn temperature_error_of_the_altimeter() {
    // On a day 20 C hotter than standard, an altimeter set to the sea-level pressure under-reads true height:
    // the air column is taller. Exact hydrostatics against the rule of thumb of 4 % of height per 10 C.
    let standard = Standard::new();
    let day = Day::parse(air::P0, 20.0).unwrap();
    let true_height = 5_000.0 * FT;
    let p = standard.on_day(&day, true_height).unwrap().pressure;
    let reads = air::indicated_altitude(&standard, p, air::P0) / FT;
    check(
        "Altimeter reading at 5,000 ft true, ISA+20, set to QNH",
        5_000.0 / 1.08,
        reads,
        0.01,
        true,
        Expect::Pass,
        "ft",
        "4 % per 10 C rule (ICAO cold-temperature correction, used warm)",
    );
}

// ---- Ground effect, wind and turbulence -------------------------------------------------------------------------

use simcore::c172::aero::{ground_effect, Flow};
use simcore::c172::turbulence::{scales, Intensity, Turbulence};
use simcore::frames::{v, V};

#[test]
fn ground_effect_reduces_induced_drag_as_the_handbook_says() {
    // The formula itself against the handbook's three figures.
    for (h_over_b, published) in [(1.0, 1.4), (0.25, 23.5), (0.10, 47.6)] {
        let tol = if h_over_b >= 1.0 { 1.5 } else { 2.0 };
        let expect = Expect::Pass;
        check(
            &format!("Induced drag reduction, wing at h = b x {h_over_b}"),
            published,
            ground_effect(h_over_b) * 100.0,
            tol,
            false,
            expect,
            "%",
            "PHAK FAA-H-8083-25C ch. 5 (ground effect)",
        );
    }
    // The whole airframe at a fixed lift coefficient: induced drag in free air and with the wing at b/10 and b/4.
    let veh = vehicle();
    let wing_up = 0.58; // the wing's quarter chord above the centre of mass (airframe::WING_AT)
    let at_height = |h_wing: f64, cl: f64| {
        let flow = |alpha: f64| Flow {
            density: RHO,
            velocity: v(30.0 * alpha.cos(), 0.0, 30.0 * alpha.sin()),
            omega: V::ZERO,
            up: v(0.0, 0.0, -1.0),
            shear: V::ZERO,
            gust_gradient: [0.0; 3],
            height: h_wing - wing_up,
            slipstream: None,
        };
        let coef = |alpha: f64| {
            let (w, _, _) = veh.airframe_wrench(&flow(alpha), &simcore::controls::Controls::NEUTRAL, [0.0; 2]);
            let q = 0.5 * RHO * 900.0 * S;
            ((-w.force.z * alpha.cos() + w.force.x * alpha.sin()) / q, (-w.force.x * alpha.cos() - w.force.z * alpha.sin()) / q)
        };
        let (mut lo, mut hi) = (-0.2, 0.25);
        for _ in 0..50 {
            let mid = 0.5 * (lo + hi);
            if coef(mid).0 > cl {
                hi = mid
            } else {
                lo = mid
            }
        }
        coef(0.5 * (lo + hi)).1
    };
    let induced = |h: f64| at_height(h, 0.8) - at_height(h, 0.0);
    let free = induced(1.0e6);
    for (frac, published) in [(0.25, 23.5), (0.10, 47.6)] {
        let reduction = (1.0 - induced(frac * 10.91) / free) * 100.0;
        check(
            &format!("Airframe induced-drag reduction at CL 0.8, wing at b x {frac}"),
            published,
            reduction,
            6.0,
            false,
            Expect::Pass,
            "%",
            "PHAK ch. 5; tail and fuselage included",
        );
    }
}

/// Fly a session at constant altitude and heading with a simple pilot (bank toward the heading, pitch for altitude).
fn hold(session: &mut Session, seconds: f64, heading: f64, height: f64, throttle: f64) -> Vec<simcore::snapshot::Snapshot> {
    let mut out = Vec::new();
    for _ in 0..(seconds * 30.0) as usize {
        let s = session.snapshot();
        let turn = ((heading - s.heading.radians() + 3.0 * core::f64::consts::PI) % (2.0 * core::f64::consts::PI)) - core::f64::consts::PI;
        let bank = (turn * 1.5).clamp(-0.3, 0.3);
        let roll = ((bank - s.roll.radians()) * 2.0 - s.body_rate[0] * 0.3).clamp(-0.6, 0.6);
        let pitch_target = (0.03 + (height - s.agl) * 0.003 - s.vertical_speed * 0.02).clamp(-0.1, 0.2);
        let pitch = ((pitch_target - s.pitch.radians()) * 3.0 - s.body_rate[1] * 0.5 + 0.05).clamp(-0.8, 0.8);
        let yaw = (s.beta.radians() * 3.0).clamp(-0.5, 0.5);
        let u = simcore::controls::Controls::from_analog([pitch, roll, yaw, 0.0, throttle, 0.0]).unwrap();
        session.advance(&u, 4).unwrap();
        out.push(session.snapshot());
    }
    out
}

fn kffa_session(scenario: &Scenario, height: f64, speed: f64) -> Session {
    let (_, anchor) = kffa();
    let how = Spawn::airborne(height, speed).unwrap();
    Session::c172(Terrain::Level { elevation: 3.54 }, anchor.at, Angle::from_degrees(0.0), how, scenario, HZ, Provenance::Integrated)
        .unwrap()
}

#[test]
fn steady_crosswind_gives_the_crab_angle_and_the_track() {
    // 20 kt from the west (270) while holding north: the aircraft flies in the air mass, so it crabs into the wind by
    // asin(Vw / TAS) and its track is the vector sum.
    let scenario = Scenario::parse("wind surface 270 20\nwind 1500 270 20").unwrap();
    let mut session = kffa_session(&scenario, 600.0, 50.0);
    let run = hold(&mut session, 120.0, 0.0, 600.0, 0.75);
    let last = &run[run.len() - 30..];
    let mean = |f: &dyn Fn(&simcore::snapshot::Snapshot) -> f64| last.iter().map(f).sum::<f64>() / last.len() as f64;
    let tas = mean(&|s| s.true_airspeed);
    let (dn, de) = (last[last.len() - 1].north - last[0].north, last[last.len() - 1].east - last[0].east);
    let track = de.atan2(dn).to_degrees();
    let heading = mean(&|s| ((s.heading.degrees() + 180.0) % 360.0) - 180.0);
    let beta = mean(&|s| s.beta.degrees());
    let crab = (20.0 * KT / tas).asin().to_degrees();
    // The track against the direction the aircraft moves through the air (heading plus sideslip): the wind triangle.
    check(
        "Track minus air-relative course, 20 kt direct crosswind",
        crab,
        track - heading - beta,
        0.5,
        false,
        Expect::Pass,
        "deg",
        "wind triangle (asin Vw / TAS)",
    );
}

#[test]
fn turbulence_has_the_dryden_statistics() {
    // 2 hours of turbulence at 80 m/s and 300 ft above the ground, moderate: the RMS of each component against
    // the model's intensity, and the spectrum of w at three frequencies against the Dryden form.
    let (speed, height, dt) = (40.0, 300.0 * FT, 1.0 / 120.0);
    let sc = scales(height, Intensity::Moderate.w20());
    let mut tb = Turbulence::new(12345, Intensity::Moderate);
    let n = (2.0 * 3600.0 / dt) as usize;
    let mut samples = Vec::with_capacity(n);
    for _ in 0..n {
        tb = tb.advance(speed, height, 10.91, dt);
        samples.push(tb.gust.linear);
    }
    for (i, name) in ["u", "v", "w"].iter().enumerate() {
        let rms = (samples.iter().map(|g| g[i] * g[i]).sum::<f64>() / n as f64).sqrt();
        check(
            &format!("Turbulence RMS {name}, moderate, 300 ft"),
            sc.sigma[i],
            rms,
            0.08,
            true,
            Expect::Pass,
            "m/s",
            "MIL-F-8785C low-altitude intensity (as modelled)",
        );
    }
    // Spectrum of w by averaged periodograms (segments of 4096 samples, Hann window) at three frequencies.
    let seg = 4096;
    let window: Vec<f64> = (0..seg).map(|k| 0.5 - 0.5 * (2.0 * std::f64::consts::PI * k as f64 / seg as f64).cos()).collect();
    let wpow: f64 = window.iter().map(|x| x * x).sum::<f64>();
    let segments = n / seg;
    let lw = sc.length[2];
    for f in [0.05, 0.3, 1.5] {
        let omega = 2.0 * std::f64::consts::PI * f;
        let mut power = 0.0;
        for s in 0..segments {
            let (mut re, mut im) = (0.0, 0.0);
            for k in 0..seg {
                let x = samples[s * seg + k][2] * window[k];
                let ph = omega * k as f64 * dt;
                re += x * ph.cos();
                im -= x * ph.sin();
            }
            power += (re * re + im * im) * dt / wpow;
        }
        // One-sided spectrum per rad/s: |X|^2 dt / (sum w^2) is the two-sided density per Hz; one-sided per rad/s is that / pi.
        let measured = power / segments as f64 / std::f64::consts::PI;
        let x = lw * omega / speed;
        let dryden =
            sc.sigma[2] * sc.sigma[2] * lw / (std::f64::consts::PI * speed) * (1.0 + 3.0 * x * x) / ((1.0 + x * x) * (1.0 + x * x));
        check(
            &format!("Turbulence spectrum of w at {f} Hz"),
            dryden,
            measured,
            0.25,
            true,
            Expect::Pass,
            "m^2/s^2 per rad/s",
            "Dryden (NTRS 20190000875 eq. 3)",
        );
    }
}

// ---- Flaps ------------------------------------------------------------------------------------------------------

/// Largest airframe lift coefficient with the flaps at `flaps` degrees, its body angle of attack, and the pitching
/// moment coefficient there, elevator neutral (a static measure: no power, no trim load).
fn cl_max_flaps(veh: &simcore::c172::C172, flaps: f64) -> (f64, f64) {
    let coef = |alpha: f64| {
        let flow = Flow {
            density: RHO,
            velocity: v(30.0 * alpha.cos(), 0.0, 30.0 * alpha.sin()),
            omega: V::ZERO,
            up: v(0.0, 0.0, -1.0),
            shear: V::ZERO,
            gust_gradient: [0.0; 3],
            height: 1.0e6,
            slipstream: None,
        };
        let (w, _, _) = veh.airframe_wrench(&flow, &simcore::controls::Controls::NEUTRAL, [flaps; 2]);
        (-w.force.z * alpha.cos() + w.force.x * alpha.sin()) / (0.5 * RHO * 900.0 * S)
    };
    (0..300).map(|i| i as f64 * 0.001).map(|a| (coef(a), a)).fold((0.0, 0.0), |b, x| if x.0 > b.0 { x } else { b })
}

#[test]
fn stall_speeds_with_and_without_flaps() {
    let veh = vehicle();
    let w = simcore::c172::mass::mass_props(&simcore::c172::mass::Loading::REFERENCE, [simcore::c172::mass::full_tank(); 2]).0.mass * G;
    // Static: the airframe's largest lift coefficient with neutral elevator (no trim load, no power). The handbook's
    // speeds are flown; the flown stall is in the stall section below.
    let outcomes = [(Expect::Calibration, Expect::Calibration), (Expect::Miss, Expect::Miss), (Expect::Pass, Expect::Miss)];
    for ((flaps, kias, kcas), (ecas, eias)) in [(0.0, 44.0, 51.0), (10.0, 35.0, 48.0), (30.0, 33.0, 46.0)].into_iter().zip(outcomes) {
        let (cl, _) = cl_max_flaps(&veh, flaps);
        let vs = (2.0 * w / (RHO * S * cl)).sqrt() / KT;
        let ias = veh.data.airspeed.indicated(vs, flaps);
        println!("flaps {flaps}: CLmax {cl:.3}, {vs:.1} KCAS, {ias:.1} KIAS");
        check(
            &format!("Stall, flaps {flaps:.0}, 2400 lb, static CLmax {cl:.2}: KCAS"),
            kcas,
            vs,
            2.5,
            false,
            ecas,
            "kt",
            "C172P POH (30 May 1980) fig. 5-3, p. 5-11, most rearward c.g. (ManualsLib 2382555 page images)",
        );
        check(
            &format!("Stall, flaps {flaps:.0}: indicated, through the airspeed calibration"),
            kias,
            ias,
            3.0,
            false,
            eias,
            "kt",
            "C172P POH (30 May 1980) fig. 5-3, p. 5-11, most rearward c.g. (ManualsLib 2382555 page images); the model's airspeed calibration",
        );
    }
}

#[test]
fn flaps_balloon_and_pitch_up_and_steepen_the_glide() {
    // Trimmed at 75 KIAS clean, the flaps lowered with the controls held: the lift rises (the balloon) and, past
    // about 15 degrees, a high wing pitches up as its downwash on the tail grows (AFH FAA-H-8083-3C ch. 9).
    let veh = vehicle();
    let speed = 75.0 * KT;
    let (alpha, pitch) = level_trim(
        &veh,
        speed,
        simcore::c172::mass::mass_props(&simcore::c172::mass::Loading::REFERENCE, [simcore::c172::mass::full_tank(); 2]).0.mass,
    );
    let at = |flaps: f64| {
        let flow = Flow {
            density: RHO,
            velocity: v(speed * alpha.cos(), 0.0, speed * alpha.sin()),
            omega: V::ZERO,
            up: v(0.0, 0.0, -1.0),
            shear: V::ZERO,
            gust_gradient: [0.0; 3],
            height: 1.0e6,
            slipstream: None,
        };
        let (w, _, wing) = veh.airframe_wrench(&flow, &analog(pitch, 0.0, 0.0, 0.0), [flaps; 2]);
        let q = 0.5 * RHO * speed * speed;
        ((-w.force.z * alpha.cos() + w.force.x * alpha.sin()) / (q * S), w.moment.y / (q * S * C), wing.lift_coefficient)
    };
    let (cl0, cm0, _) = at(0.0);
    let (cl10, cm10, _) = at(10.0);
    let (cl30, cm30, _) = at(30.0);
    println!("Flaps at 75 KIAS, controls held: CL {cl0:.3} -> {cl10:.3} (10) -> {cl30:.3} (30); Cm {cm0:.4} -> {cm10:.4} -> {cm30:.4}");
    check(
        "Lift increase on lowering 10 deg of flap (the balloon), CL",
        0.25,
        cl10 - cl0,
        0.25,
        false,
        Expect::Pass,
        "",
        "AFH ch. 9: initial flap balloons (sign; magnitude not published)",
    );
    // The static moment is nose-down here (the flap's own section moment outweighs its downwash on the tail in this
    // lifting-line model). What a student sees is the flight: held controls, flaps run down, the aircraft balloons.
    let scenario = Scenario::default();
    let mut session = kffa_session(&scenario, 900.0, speed);
    let lever = |flaps: i32| {
        let mut u = analog(pitch, 0.0, 0.0, 0.45);
        u.flaps = simcore::controls::FlapLever::ALL[flaps as usize];
        u
    };
    session.advance(&lever(0), 360).unwrap();
    let before = session.snapshot();
    let mut peak_pitch = before.pitch.degrees();
    let mut peak_climb = before.vertical_speed;
    for _ in 0..(12 * 30) {
        session.advance(&lever(3), 4).unwrap();
        let s = session.snapshot();
        peak_pitch = peak_pitch.max(s.pitch.degrees());
        peak_climb = peak_climb.max(s.vertical_speed);
    }
    println!(
        "Flaps 0 -> 30 at 75 kt, controls held: pitch {:.1} -> peak {:.1} deg; vertical speed {:.0} -> peak {:.0} ft/min; static Cm change {:.3}",
        before.pitch.degrees(),
        peak_pitch,
        before.vertical_speed / FT * 60.0,
        peak_climb / FT * 60.0,
        cm30 - cm0
    );
    check(
        "Pitch attitude rises when 30 deg of flap runs out, controls held",
        1.0,
        ((peak_pitch - before.pitch.degrees()) > 1.0) as i32 as f64,
        0.0,
        false,
        Expect::Pass,
        "",
        "AFH ch. 9 (balloon, pitch up)",
    );
    check(
        "The aircraft climbs (balloons) as the flaps run out",
        1.0,
        ((peak_climb - before.vertical_speed) / FT * 60.0 > 200.0) as i32 as f64,
        0.0,
        false,
        Expect::Pass,
        "",
        "AFH ch. 9",
    );
    let _ = (cm10, cl30);
}

// ---- Engine, propeller and fuel ---------------------------------------------------------------------------------

use simcore::c172::engine::{Intake, RPM};

fn sea_level_intake() -> Intake {
    Intake {
        pressure: air::P0,
        temperature: 288.15,
        qbar: 0.0,
        fuel: true,
        failed: false,
        ice: 0.0,
        condition: simcore::c172::engine::Condition::NORMAL,
    }
}

/// Controls with a throttle and a mixture lever (0..1).
fn engine_controls(throttle: f64, mixture: f64) -> simcore::controls::Controls {
    let mut u = analog(0.0, 0.0, 0.0, throttle);
    u.mixture = simcore::controls::Controls::from_analog([0.0, 0.0, 0.0, 0.0, mixture, 0.0]).unwrap().throttle;
    u
}

/// The mixture lever for an equivalence ratio at sea level, standard (the model's carburettor law).
fn lever_for(phi: f64) -> f64 {
    (phi / simcore::c172::engine::FULL_RICH - 0.4) / 0.6
}

/// The throttle that makes `target` brake horsepower at speed `rpm` with mixture lever `mixture`, sea level.
fn throttle_for(
    veh: &simcore::c172::C172,
    rpm: f64,
    mixture: f64,
    target: f64,
    intake: &Intake,
) -> (f64, simcore::c172::engine::EngineOutput) {
    let (mut lo, mut hi) = (0.0, 1.0);
    for _ in 0..40 {
        let mid = 0.5 * (lo + hi);
        let e = veh.data.engine.evaluate(rpm / RPM, &engine_controls(mid, mixture), intake);
        if e.brake_power / 745.7 < target {
            lo = mid
        } else {
            hi = mid
        }
    }
    let t = 0.5 * (lo + hi);
    (t, veh.data.engine.evaluate(rpm / RPM, &engine_controls(t, mixture), intake))
}

#[test]
fn engine_against_the_rating_and_public_relations() {
    let veh = vehicle();
    let intake = sea_level_intake();
    // Lycoming draws the rating full rich (60297-30 fig. 3-5 p. 3-13).
    let full_rich = 1.0;
    let st = Standard::new();
    // The rating sets the engine's one power constant: 160 hp at 2700 rpm, full throttle, sea level static.
    let rated = veh.data.engine.evaluate(2700.0 / RPM, &engine_controls(1.0, full_rich), &intake);
    check(
        "Rated power, 2700 rpm, full throttle, full rich, sea level static",
        160.0,
        rated.brake_power / 745.7,
        0.5,
        false,
        Expect::Calibration,
        "hp",
        "TCDS 3A12 Rev. 89 p. 14: O-320-D2J, 2700 rpm (160 hp)",
    );
    // Mechanical efficiency at that point: brake over gross indicated (combustion) power.
    let w = 2700.0 / RPM;
    let gross =
        (rated.gas_torque + (air::P0 - rated.manifold_pressure) * simcore::c172::engine::DISPLACEMENT / (4.0 * core::f64::consts::PI)) * w;
    check(
        "Mechanical efficiency at rated power (brake over indicated)",
        0.90,
        rated.brake_power / gross,
        0.005,
        false,
        Expect::Calibration,
        "",
        "FAA-H-8083-32B ch. 1: approaches 90 percent (sets the friction scale)",
    );
    // Height: full throttle, the best mixture the lever finds, standard day, against Gagg and Farrar.
    let best_at = |h: f64| {
        let (p, t) = (st.pressure_at(h), st.temperature_at(h));
        let at = Intake {
            pressure: p,
            temperature: t,
            qbar: 0.0,
            fuel: true,
            failed: false,
            ice: 0.0,
            condition: simcore::c172::engine::Condition::NORMAL,
        };
        (0..=40).map(|k| veh.data.engine.evaluate(w, &engine_controls(1.0, 1.0 - k as f64 * 0.02), &at).brake_power).fold(0.0, f64::max)
    };
    let sl = best_at(0.0);
    let mut worst: f64 = 0.0;
    for ft in [4000.0, 8000.0, 12000.0] {
        let h = ft * FT;
        let sigma = st.pressure_at(h) / st.temperature_at(h) / (air::P0 / air::T0);
        let gagg = (sigma - 0.117) / 0.883;
        let off = best_at(h) / sl - gagg;
        println!("RESULT lapse {ft:.0} ft: {:.3} of sea-level power, Gagg-Farrar {gagg:.3}", best_at(h) / sl);
        worst = if off.abs() > worst.abs() { off } else { worst };
    }
    check(
        "Full-throttle power lapse, 2700 rpm, 4,000 to 12,000 ft standard, worst of 3, of sea-level power",
        0.0,
        worst * 100.0,
        4.0,
        false,
        Expect::Pass,
        "%",
        "Gagg and Farrar, SAE 340096 (1934): (sigma - 0.117) / 0.883",
    );
    // Full throttle (the throttle's own manifold pressure) at 2700 rpm, sea level static: below ambient by about an inch.
    check(
        "Full-throttle manifold pressure, 2700 rpm, sea level static",
        28.92,
        rated.manifold_pressure / INHG,
        0.4,
        false,
        Expect::Calibration,
        "in. Hg",
        "PHAK ch. 7 (below ambient when running); a loss of about 1 in. Hg (ESTIMATE, throttle bore)",
    );
    // Fuel: 13.7 gal/h at 100 % full rich (the calibration: fig. 3-5's 0.52 lb/(hp h) at full throttle), then fig.
    // 3-10's minimum-fuel-flow line at 75 % and 60 % (8.7 and 7.0 gal/h; the line steps up to full rich past about
    // 76 %). The 8.8 gal/h sometimes quoted is the p. 3-8 operating-conditions table's economy cruise, 65 % at 2350
    // rpm, not this line.
    let gph = |e: &simcore::c172::engine::EngineOutput| e.fuel_flow * 3600.0 / simcore::c172::mass::GALLON_KG;
    let (_, full) = throttle_for(&veh, 2700.0, full_rich, 160.0 * 0.999, &intake);
    check(
        "Fuel flow at 100 % power, full rich",
        13.7,
        gph(&full),
        0.2,
        false,
        Expect::Calibration,
        "gal/h",
        "Lycoming 60297-30 fig. 3-5 p. 3-13 (0.52 lb/(hp h)), fig. 3-10 p. 3-18",
    );
    // Fig. 3-10's line is the leaning limit Lycoming allows at and below 75 %: the lever leaned to peak EGT (60297-30
    // p. 3-5, best economy). Search the mixture for the hottest exhaust at that power and read its fuel flow.
    for (percent, published) in [(75.0, 8.7), (60.0, 7.0)] {
        let least = (0..=60)
            .map(|i| lever_for(0.80 + 0.01 * i as f64))
            .map(|m| throttle_for(&veh, 2500.0, m, 160.0 * percent / 100.0, &intake).1)
            .max_by(|a, b| a.egt.total_cmp(&b.egt))
            .map_or(f64::NAN, |e| gph(&e));
        check(
            &format!("Minimum fuel flow (peak EGT) at {percent:.0} % power, 2500 rpm"),
            published,
            least,
            0.10,
            true,
            Expect::Pass,
            "gal/h",
            "Lycoming 60297-30 fig. 3-10 p. 3-18 (minimum fuel flow line)",
        );
    }
}

#[test]
fn propeller_and_engine_together() {
    let veh = vehicle();
    let (env, anchor) = kffa();
    let rpm = |s: &simcore::c172::State| s.body.stores[0] * RPM;
    // Static run-up: full throttle, brakes on, full rich.
    let mut s = spawn(&veh, &env, &anchor, Spawn::Parked);
    let full = analog(0.0, 0.0, 0.0, 1.0);
    let mut held = full;
    held.brake_left = simcore::controls::Controls::from_analog([0.0, 0.0, 0.0, 0.0, 1.0, 1.0]).unwrap().brake_left;
    held.brake_right = held.brake_left;
    for _ in 0..(10 * HZ) {
        s = step(&veh, &env, &s, &held);
    }
    check(
        "Static rpm, full throttle, sea level standard",
        2360.0,
        rpm(&s),
        30.0,
        false,
        Expect::Calibration,
        "rpm",
        "TCDS 3A12 Rev. 89 p. 14: 2300-2420",
    );
    // Idle on the ground.
    let mut s = spawn(&veh, &env, &anchor, Spawn::Parked);
    let mut idle = held;
    idle.throttle = analog(0.0, 0.0, 0.0, 0.0).throttle;
    for _ in 0..(10 * HZ) {
        s = step(&veh, &env, &s, &idle);
    }
    check("Idle rpm, throttle closed, full rich", 650.0, rpm(&s), 50.0, false, Expect::Calibration, "rpm", "POH (recalled, about 600-700)");
    // Magneto check at 1800 rpm: the drop on one magneto (Lycoming: not over 175 rpm, 50 rpm between magnetos; the
    // 172P handbook's 125 rpm, recalled).
    let run_up = |mags: simcore::controls::Magnetos, heat: f64| {
        let mut s = spawn(&veh, &env, &anchor, Spawn::Parked);
        let mut u = held;
        let (mut lo, mut hi) = (0.0, 1.0);
        // The throttle for 1800 rpm on both magnetos.
        for _ in 0..16 {
            let mid = 0.5 * (lo + hi);
            u.throttle = analog(0.0, 0.0, 0.0, mid).throttle;
            let mut t = spawn(&veh, &env, &anchor, Spawn::Parked);
            for _ in 0..(6 * HZ) {
                t = step(&veh, &env, &t, &u);
            }
            if rpm(&t) < 1800.0 {
                lo = mid
            } else {
                hi = mid
            }
        }
        u.throttle = analog(0.0, 0.0, 0.0, 0.5 * (lo + hi)).throttle;
        for _ in 0..(6 * HZ) {
            s = step(&veh, &env, &s, &u);
        }
        let before = rpm(&s);
        u.magnetos = mags;
        u.carb_heat = simcore::controls::Controls::from_analog([0.0, 0.0, 0.0, 0.0, heat, 0.0]).unwrap().throttle;
        for _ in 0..(4 * HZ) {
            s = step(&veh, &env, &s, &u);
        }
        before - rpm(&s)
    };
    let drop = run_up(simcore::controls::Magnetos::Left, 0.0);
    check(
        "Magneto drop at an 1800 rpm run-up (inside the 125 rpm POH and 175 rpm Lycoming limits)",
        75.0,
        drop,
        50.0,
        false,
        Expect::Calibration,
        "rpm",
        "POH p. 4-13, Magneto Check: drop not to exceed 125 RPM (NTSB docket item 7890077); Lycoming 60297-30 sec. 3: not over 175 rpm, 50 rpm between magnetos; 75 rpm is a CHOSEN target inside both",
    );
    let heat = run_up(simcore::controls::Magnetos::Both, 1.0);
    println!("carburettor heat at the run-up: {heat:.0} rpm drop");
    check(
        "Carburettor heat at the run-up: rpm drops",
        1.0,
        (heat > 20.0) as i32 as f64,
        0.0,
        false,
        Expect::Pass,
        "",
        "PHAK ch. 7 (carburetor heat decreases power); AFH ch. 2",
    );
}

// ---- Stalls and spins -------------------------------------------------------------------------------------------

/// What a certification-style stall shows: power off, wings level, the speed bled off at 1 kt/s until the nose drops.
struct Stall {
    warning_kcas: f64,
    stall_kcas: f64,
    stall_kias: f64,
    /// Largest bank angle within 3 s after the break, deg (signed: + right wing down).
    wing_drop: f64,
    /// Pitch attitude change from the break to its lowest within 3 s, deg (negative: the nose drops).
    nose_drop: f64,
    /// Height lost from the break to level flight again by the textbook recovery, ft.
    height_lost: f64,
    /// The flight on tape, and the ticks of the lowest speed, the warning, the break and the recovery.
    tape: Tape,
    ticks: [u64; 4],
}

/// The handbook's stall speeds are for the most forward centre of gravity at maximum weight: 600 lb in front, nothing
/// behind, full tanks (2,332 lb, c.g. 39.5 in, near the forward limit).
const FORWARD: &str = "load 600 0 0 0";
/// NASA TP-1636's loading for the stalls of its figure 23: 950 kg, c.g. at 32.5 % of the chord (44.9 in).
const NASA_AFT: &str = "load 170 130 120 0\nfuel 16.7 16.7";
fn flown_stall(loading: &str, flaps: usize, rudder: f64, throttle: f64, bank: f64) -> Stall {
    let forward = Scenario::parse(loading).unwrap();
    let entry = if flaps == 0 { 70.0 * KT } else { 60.0 * KT };
    let mut session = kffa_session(&forward, 1500.0, entry);
    let place = if loading == FORWARD { "" } else { "-aft" };
    let name = format!("c172-stall{place}-flaps{flaps}-rudder{rudder}-throttle{throttle}-bank{bank}");
    let mut tape = Tape::c172_level(&name, 3.54, KFFA, 0.0, Some((1500.0, entry)), &forward);
    let mut ticks = [0u64; 4];
    let kt = KT;
    let mut u = analog(0.0, 0.0, 0.0, throttle);
    u.flaps = simcore::controls::FlapLever::ALL[flaps];
    // Settle with the flaps out at constant height.
    let mut integral: f64 = 0.0;
    let mut warning: Option<f64> = None;
    let (mut min_cas, mut break_at, mut break_pitch, mut wing_drop, mut nose_drop) = (f64::MAX, None, 0.0, 0.0_f64, 0.0_f64);
    let mut recovered_at: Option<f64> = None;
    let start = session.snapshot();
    let v0 = start.c172.unwrap().calibrated_airspeed;
    let mut t: f64 = 0.0;
    let dt = 4.0 / 120.0;
    let mut break_height = 0.0;
    let mut at_stop: Option<f64> = None;
    let mut last_cas = v0;
    while t < 120.0 {
        let s = session.snapshot();
        let r = s.c172.unwrap();
        let cas = r.calibrated_airspeed;
        let target = (v0 - kt * (t - 10.0).max(0.0)).max(20.0);
        // Ailerons hold the wings level until the warning, then stay neutral; the rudder keeps the ball centred (plus
        // any rudder the case holds), and after the break picks up a dropping wing, as students are taught.
        let (aileron, ball) = level(&s);
        let warned = r.buffet > 0.3 || break_at.is_some();
        let roll = if warned { 0.0 } else { (aileron + (bank.to_radians() - s.roll.radians()) * 2.0).clamp(-1.0, 1.0) };
        let pick_up = if break_at.is_some() && rudder == 0.0 { -s.roll.radians() * 1.5 - s.body_rate[0] * 0.5 } else { 0.0 };
        let yaw = if rudder != 0.0 { rudder } else { (ball + pick_up).clamp(-1.0, 1.0) };
        if r.stall_warning && warning.is_none() && break_at.is_none() {
            warning = Some(cas);
            ticks[1] = Tape::tick(&session);
        }
        let pitch;
        match break_at {
            None => {
                // Speed error, its integral and its rate (the rate term damps the phugoid, as a pilot's eye on the
                // airspeed trend does).
                integral += (cas - target) * dt * 0.02;
                let trend = (cas - last_cas) / dt;
                pitch = ((cas - target) * 0.08 + integral + trend * 0.6 - s.body_rate[1] * 0.5 + 0.2).clamp(-1.0, 1.0);
                if cas < min_cas {
                    ticks[0] = Tape::tick(&session);
                }
                min_cas = min_cas.min(cas);
                // The break: the nose falls or a wing drops with the stick well back; or, if it only mushes, 5 s with the
                // stick on its stop.
                if pitch >= 1.0 && at_stop.is_none() {
                    at_stop = Some(t);
                }
                let mushed = at_stop.is_some_and(|a| t - a > 5.0);
                if t > 12.0 && ((r.buffet > 0.3 && (s.body_rate[1] < -0.06 || s.roll.degrees().abs() > 10.0)) || mushed) {
                    break_at = Some(t);
                    break_pitch = s.pitch.degrees();
                    break_height = s.agl;
                    ticks[2] = Tape::tick(&session);
                }
            }
            Some(b) => {
                if t - b < 1.5 {
                    // Held through the break for a moment, to see what the aircraft does.
                    pitch = 1.0;
                    wing_drop = if s.roll.degrees().abs() > wing_drop.abs() { s.roll.degrees() } else { wing_drop };
                    nose_drop = nose_drop.min(s.pitch.degrees() - break_pitch);
                } else {
                    // Recovery: elevator forward to unstall, full power, wings level, then a firm pull to level flight
                    // (AFH ch. 5, stall recovery).
                    u.throttle = analog(0.0, 0.0, 0.0, 1.0).throttle;
                    pitch = if s.alpha.degrees() > 8.0 { -0.3 } else { (0.4 - s.vertical_speed * 0.02).clamp(-0.3, 0.8) };
                    if recovered_at.is_none() && s.vertical_speed > 0.0 && t - b > 4.0 {
                        recovered_at = Some(break_height - s.agl);
                        ticks[3] = Tape::tick(&session);
                    }
                }
            }
        }
        last_cas = cas;
        u.pitch = analog(pitch, 0.0, 0.0, 0.0).pitch;
        u.roll = analog(0.0, roll, 0.0, 0.0).roll;
        u.yaw = analog(0.0, 0.0, yaw, 0.0).yaw;
        tape.advance(&mut session, &u, 4);
        t += dt;
        if recovered_at.is_some() {
            break;
        }
    }
    tape.finish(&session);
    let stall_kcas = min_cas / kt;
    let flap = [0.0, 10.0, 20.0, 30.0][flaps];
    Stall {
        warning_kcas: warning.map_or(0.0, |w| w / kt),
        stall_kcas,
        stall_kias: vehicle().data.airspeed.indicated(stall_kcas, flap),
        wing_drop,
        nose_drop,
        height_lost: recovered_at.unwrap_or(f64::NAN) / FT,
        tape,
        ticks,
    }
}

#[test]
fn the_stall_a_student_practises() {
    let mut clean = flown_stall(FORWARD, 0, 0.0, 0.0, 0.0);
    let mut full = flown_stall(FORWARD, 3, 0.0, 0.0, 0.0);
    // The rows a visitor can fly again on the validation page: how each measured value is read from the flight.
    for (name, st) in [("flaps up", &mut clean), ("flaps 30", &mut full)] {
        let [low, warn, brk, rec] = st.ticks;
        let cas = |tick, mul| Term { field: "calibrated_airspeed", tick, mul, div: KT };
        let agl = |tick, mul| Term { field: "agl", tick, mul, div: FT };
        let (kcas, margin, lost) = (st.stall_kcas, st.warning_kcas - st.stall_kcas, st.height_lost);
        st.tape.reading(&format!("Stall {name}, power off, forward c.g.: KCAS"), kcas, "sum", &[cas(low, 1.0)]);
        st.tape.reading(&format!("Stall warning margin, {name}"), margin, "sum", &[cas(warn, 1.0), cas(low, -1.0)]);
        st.tape.reading(&format!("Height lost in the textbook recovery, {name}"), lost, "sum", &[agl(brk, 1.0), agl(rec, -1.0)]);
        st.tape.save();
    }
    let skid = flown_stall(FORWARD, 0, 0.3, 0.0, 0.0);
    let power = flown_stall(FORWARD, 0, 0.0, 0.7, 0.0);
    for (n, st) in [("clean", &clean), ("full", &full), ("skid", &skid), ("power", &power)] {
        println!(
            "RESULT {n}: warning {:.1} stall {:.1} KCAS {:.1} KIAS nose {:.1} wing {:+.1} lost {:.0}",
            st.warning_kcas, st.stall_kcas, st.stall_kias, st.nose_drop, st.wing_drop, st.height_lost
        );
    }
    // The stall speeds themselves (figure 5-3, both c.g. limits, KIAS and KCAS) are rows of `qtg.rs`, against the
    // handbook's table as transcribed; here are the stall's other qualities.
    let rows = [("flaps up", &clean, [Expect::Calibration, Expect::Pass]), ("flaps 30", &full, [Expect::Pass, Expect::Pass])];
    for (name, st, e) in rows {
        check(
            &format!("Stall warning margin, {name}"),
            7.5,
            st.warning_kcas - st.stall_kcas,
            2.5,
            false,
            e[0],
            "kt",
            "C172P POH (30 May 1980) p. 4-17: the horn sounds 5 to 10 kt above the stall in all configurations (ManualsLib 2382555 page images)",
        );
        check(
            &format!("Height lost in the textbook recovery, {name}"),
            230.0,
            st.height_lost,
            150.0,
            false,
            e[1],
            "ft",
            "C172P POH (30 May 1980) fig. 5-3 note, p. 5-11: altitude loss up to 230 ft (ManualsLib 2382555 page images)",
        );
    }
    // With the c.g. well forward and the engine idling the elevator runs out before the wing does: the nose stays up and the
    // airplane sinks. NASA TP-1927 p. 12 could not reach a stalling angle of attack at idle at 22.7 % chord, and its figure 13
    // shows full up elevator and full rudder doing nothing. Further aft the nose does fall (TP-1636 fig. 23(b): from 12 deg up
    // to 7 down in ten seconds, the elevator held up).
    check(
        "Forward c.g., idle, wheel on its stop: it mushes, the nose does not break",
        0.0,
        clean.nose_drop,
        3.0,
        false,
        Expect::Pass,
        "deg",
        "NASA TP-1927 (NTRS 19820008195) p. 12 and fig. 13: no stall at idle at 22.7 % chord",
    );
    let aft = flown_stall(NASA_AFT, 0, 0.0, 0.0, 0.0);
    println!(
        "RESULT aft: stall {:.1} KCAS nose {:.1} wing {:+.1} lost {:.0}",
        aft.stall_kcas, aft.nose_drop, aft.wing_drop, aft.height_lost
    );
    check("Coordinated stall: wing drop small", 0.0, clean.wing_drop, 10.0, false, Expect::Pass, "deg", "AFH ch. 5");
    check(
        "Uncoordinated (right rudder) stall: the right wing drops past 15 deg",
        1.0,
        (skid.wing_drop > 15.0) as i32 as f64,
        0.0,
        false,
        Expect::Miss,
        "",
        "AFH ch. 5 (cross-control stall)",
    );
    check(
        "Power-on stall speed below power-off",
        1.0,
        (power.stall_kcas < clean.stall_kcas - 1.0) as i32 as f64,
        0.0,
        false,
        Expect::Pass,
        "",
        "AFH ch. 5 (power-on stalls)",
    );
    check(
        "Power-on stall, ball centred: wing drop within 30 deg",
        0.0,
        power.wing_drop,
        30.0,
        false,
        Expect::Miss,
        "deg",
        "C172P POH (30 May 1980) p. 4-17: the stall characteristics are conventional (ManualsLib 2382555 page images)",
    );
}

/// What a spin does: how fast it turns and descends once developed, and how long the PARE recovery takes.
struct Spin {
    /// Turns completed with pro-spin controls held (yaw angle / 360).
    turns: f64,
    /// Mean yaw rate over the last held turn, deg/s; negative is to the left.
    rate: f64,
    /// Mean rate of descent over the last held turn, ft/min.
    descent: f64,
    /// Mean angle of attack over the last held turn, deg.
    alpha: f64,
    /// Turns from the recovery inputs until the yaw rate falls below 10 deg/s; NaN if it never does in 30 s.
    recovery_turns: f64,
    /// Height lost from the entry to level flight again, ft; NaN if not recovered.
    height_lost: f64,
    /// The flight on tape, the tick of the entry and the tick of level flight again.
    tape: Tape,
    start_tick: u64,
    level_at: u64,
}

/// A left spin from a full-power stall, as NASA's (TP-1927, fig. 11; at idle its airplane would not spin): at the break,
/// full aft stick and full left rudder, held for `held` seconds;
/// then PARE (power idle, ailerons neutral, full opposite rudder, elevator briskly forward), and a pull-out once the
/// rotation stops. Utility-category loading (TCDS 3A12: spins approved in the Utility category, recalled):
/// pilot only, 15 gal a side.
fn flown_spin(held: f64) -> Spin {
    let utility = Scenario::parse("load 170 0 0 0\nfuel 15 15").unwrap();
    let mut session = kffa_session(&utility, 4000.0 * FT, 65.0 * KT);
    let mut tape = Tape::c172_level(&format!("c172-spin-held{held}"), 3.54, KFFA, 0.0, Some((4000.0 * FT, 65.0 * KT)), &utility);
    let mut level_at = 0;
    let v0 = session.snapshot().c172.unwrap().calibrated_airspeed;
    let (mut integral, mut last_cas) = (0.0, v0);
    let deg = 1.0_f64.to_degrees();
    let dt = 4.0 / 120.0;
    let mut u = analog(0.0, 0.0, 0.0, 0.0);
    let start_height = session.snapshot().agl;
    let start_tick = Tape::tick(&session);
    let (mut t, mut entry, mut recovery): (f64, Option<f64>, Option<f64>) = (0.0, None, None);
    let mut yaw_angle = 0.0;
    let mut last: Vec<(f64, f64, f64, f64)> = Vec::new(); // (t, yaw angle, height, alpha)
    let (mut turns, mut recovery_turns, mut stopped_at, mut height_lost) = (0.0, f64::NAN, None, f64::NAN);
    let mut held_turn: Option<(f64, f64, f64)> = None;
    while t < 90.0 {
        let s = session.snapshot();
        let r = s.c172.unwrap();
        // Yaw about the vertical (heading rate), which in a spin is the rotation the pilot counts.
        let turn_rate =
            (s.body_rate[1] * s.roll.radians().sin() + s.body_rate[2] * s.roll.radians().cos()) / s.pitch.radians().cos().max(0.05);
        if entry.is_some() {
            yaw_angle += turn_rate * dt;
        }
        let (pitch, roll, yaw);
        match (entry, recovery) {
            (None, _) => {
                // Wings level, the speed bled off at 1 kt/s as for a stall, until the buffet.
                let (aileron, ball) = level(&s);
                (roll, yaw) = (aileron, ball);
                let cas = r.calibrated_airspeed;
                let target = (v0 - KT * (t - 5.0).max(0.0)).max(20.0);
                integral += (cas - target) * dt * 0.02;
                pitch = ((cas - target) * 0.08 + integral + (cas - last_cas) / dt * 0.6 - s.body_rate[1] * 0.5 + 0.2).clamp(-1.0, 1.0);
                last_cas = cas;
                u.throttle = analog(0.0, 0.0, 0.0, 1.0).throttle;
                if r.buffet > 0.3 || (pitch >= 1.0 && t > 10.0) {
                    entry = Some(t);
                }
            }
            (Some(e), None) => {
                (pitch, roll, yaw) = (1.0, 0.0, -1.0);
                last.push((t, yaw_angle, s.agl, s.alpha.degrees()));
                if t - e >= held {
                    recovery = Some(t);
                    turns = -yaw_angle * deg / 360.0;
                    let first = last.iter().rev().find(|(_, y, _, _)| (y - yaw_angle).abs() * deg >= 360.0).copied();
                    held_turn = first.map(|(t0, y0, h0, _)| {
                        let n = last.iter().filter(|(tt, _, _, _)| *tt >= t0).count() as f64;
                        let a = last.iter().filter(|(tt, _, _, _)| *tt >= t0).map(|x| x.3).sum::<f64>() / n;
                        ((yaw_angle - y0) * deg / (t - t0), (s.agl - h0) / FT / (t - t0) * 60.0, a)
                    });
                    yaw_angle = 0.0;
                }
            }
            (Some(_), Some(rec)) => {
                roll = 0.0;
                u.throttle = analog(0.0, 0.0, 0.0, 0.0).throttle;
                match stopped_at {
                    None => {
                        (pitch, yaw) = (-0.4, 1.0);
                        if turn_rate.abs() * deg < 10.0 {
                            stopped_at = Some(t);
                            recovery_turns = yaw_angle.abs() * deg / 360.0;
                        }
                        if t - rec > 30.0 {
                            break;
                        }
                    }
                    Some(st) => {
                        let (aileron, ball) = level(&s);
                        (pitch, yaw) =
                            (if s.alpha.degrees() > 10.0 { -0.3 } else { (0.5 - s.vertical_speed * 0.02).clamp(-0.3, 0.8) }, ball);
                        let _ = aileron;
                        if s.vertical_speed > 0.0 && t - st > 2.0 {
                            height_lost = (start_height - s.agl) / FT;
                            level_at = Tape::tick(&session);
                            break;
                        }
                    }
                }
            }
        }
        let roll = if stopped_at.is_some() { level(&s).0 } else { roll };
        u.pitch = analog(pitch, 0.0, 0.0, 0.0).pitch;
        u.roll = analog(0.0, roll, 0.0, 0.0).roll;
        u.yaw = analog(0.0, 0.0, yaw, 0.0).yaw;
        tape.advance(&mut session, &u, 4);
        t += dt;
    }
    tape.finish(&session);
    let (rate, descent, alpha) = held_turn.unwrap_or((f64::NAN, f64::NAN, f64::NAN));
    Spin { turns, rate, descent, alpha, recovery_turns, height_lost, tape, start_tick, level_at }
}

#[test]
fn a_spin_and_its_recovery() {
    let mut spin = flown_spin(20.0);
    let agl = |tick, mul| Term { field: "agl", tick, mul, div: FT };
    let terms = [agl(spin.start_tick, 1.0), agl(spin.level_at, -1.0)];
    spin.tape.reading("Height lost from the entry, through a 20 s hold, to level flight", spin.height_lost, "sum", &terms);
    spin.tape.save();
    println!(
        "RESULT spin: turns {:.2} rate {:.0} deg/s descent {:.0} fpm alpha {:.1} recovery {:.2} turns lost {:.0} ft",
        spin.turns, spin.rate, spin.descent, spin.alpha, spin.recovery_turns, spin.height_lost
    );
    // A developed spin is a stalled wing in autorotation: angle of attack well past the stall, rotating, and
    // recoverable. NASA's light-airplane spin tests (NTRS 19870007382, low-wing) saw 145-208 deg/s. The spins of its
    // light-airplane models with pro-spin controls ran from 23 deg (steep) to 44 (CR-3248, tables III to V); the
    // handbook calls the 172P's "steep". The airframe is fitted to a model's forces (`model_b.rs`), not to these rows.
    check(
        "Pro-spin controls give a developed spin (mean alpha above 20 deg over the last turn)",
        1.0,
        (spin.alpha > 20.0) as i32 as f64,
        0.0,
        false,
        Expect::Pass,
        "",
        "AFH ch. 5 (spin phases); C172P POH (30 May 1980) pp. 4-17, 4-18: intentional spins approved within certain restrictions (ManualsLib 2382555 page images); steep spins from 23 deg, NASA CR-3248 table III",
    );
    check(
        "Turn rate in the last held turn",
        200.0,
        spin.rate.abs(),
        40.0,
        false,
        Expect::Pass,
        "deg/s",
        "NASA TP-1927 (NTRS 19820008195) p. 9 and fig. 11: a 172 in a six-turn left spin at full power, 200 deg/s",
    );
    check(
        "PARE recovery stops the rotation within one turn",
        1.0,
        (spin.recovery_turns <= 1.0) as i32 as f64,
        0.0,
        false,
        Expect::Pass,
        "",
        "AFH ch. 5; C172P POH (30 May 1980) p. 4-19 spin recovery technique (p. 4-18: prompt recoveries, within 1/4 turn, from 1 or 2 turn spins; this row's one turn is looser) (ManualsLib 2382555 page images)",
    );
    check(
        "Height lost from the entry, through a 20 s hold, to level flight",
        2500.0,
        spin.height_lost,
        1200.0,
        false,
        Expect::Pass,
        "ft",
        "the 20 s hold in this test; the POH does not publish a height for that long a spin",
    );
}

// ---- Landings, the ground, failures -----------------------------------------------------------------------------

/// What a scripted landing did.
struct Landing {
    touchdown: Option<simcore::snapshot::TouchdownTerms>,
    /// Ground roll from touchdown to a stop (or to the end of the run), m.
    roll: f64,
    status: simcore::sim::Status,
    /// Largest bank angle below 50 ft, deg.
    bank: f64,
    strikes: u32,
    /// The flight on tape (finished: its last tick is where the touchdown terms and the roll are read).
    tape: Tape,
    end_tick: u64,
}

/// An approach and landing on a north runway (the anchor, heading 0) from 200 ft, flaps `flaps`, at 65 KIAS, by the
/// wing-low method in a crosswind: the rudder holds the nose on the runway heading, the ailerons bank into the wind to
/// hold the centreline; flare at 15 ft, power off, hold the nose off; then brakes. `brake` 0..1.
fn flown_landing(name: &str, scenario: &Scenario, flaps: usize, brake: f64, into_wind: f64) -> Landing {
    // Start 200 ft up over the anchor; the touchdown is measured from it.
    let mut session = kffa_session(scenario, 61.0, 65.0 * KT);
    let mut tape = Tape::c172_level(name, 3.54, KFFA, 0.0, Some((61.0, 65.0 * KT)), scenario);
    let start = session.snapshot();
    let mut u = analog(0.0, 0.0, 0.0, 0.25);
    u.flaps = simcore::controls::FlapLever::ALL[flaps];
    let dt = 4.0 / 120.0;
    let (mut t, mut integral, mut stop_from, mut bank) = (0.0_f64, 0.0_f64, None::<f64>, 0.0_f64);
    let (mut yaw_integral, mut track_integral, mut held_elevator) = (0.0_f64, 0.0_f64, 0.0_f64);
    let mut flare_from: Option<f64> = None;
    let mut roll_integral = 0.0_f64;
    let mut last_cas = start.c172.unwrap().calibrated_airspeed;
    while t < 150.0 {
        let s = session.snapshot();
        let r = s.c172.unwrap();
        let ias = r.indicated_airspeed;
        let ground = s.contacts > 0;
        let agl = s.agl - 1.12;
        // Lateral: the centreline is the anchor's (north) line through the spawn point (the spawn is on it).
        let across = s.runway_across;
        let drift = s.ground_speed * (s.ground_track - 0.0).sin();
        let heading_error = ((s.heading.radians() + core::f64::consts::PI).rem_euclid(core::f64::consts::TAU)) - core::f64::consts::PI;
        if !ground {
            yaw_integral += heading_error * dt;
            track_integral += (across * 0.02 + drift * 0.1) * dt;
        }
        let bank_target = (-across * 0.03 - drift * 0.25 - track_integral * 0.3).clamp(-0.35, 0.35);
        // In the flare the pilot adds aileron as the speed decays to keep the upwind wing down (AFH ch. 9: the upwind
        // wheel touches first; more and more aileron as the airplane slows): an integral on the bank error.
        // And the upwind wing stays at least 2 degrees down to the touchdown.
        let bank_target = if flare_from.is_some() { bank_target.max(into_wind * 0.035) } else { bank_target };
        if flare_from.is_some() && !ground {
            roll_integral += (bank_target - s.roll.radians()) * dt;
        }
        // On the ground: aileron held into the wind, more as the speed goes (AFH ch. 9, crosswind landing roll).
        let roll = if ground {
            (-s.roll.radians() * 2.0 - s.body_rate[0] * 0.5 + into_wind * (1.0 - ias / (60.0 * KT)).clamp(0.3, 1.0)).clamp(-1.0, 1.0)
        } else {
            ((bank_target - s.roll.radians()) * 2.5 + roll_integral * 0.5 - s.body_rate[0] * 0.6).clamp(-1.0, 1.0)
        };
        let yaw = if ground {
            // Rudder and nosewheel keep the centreline; the air-borne trim of the crab comes out.
            (-heading_error * 3.0 - across * 0.05 - s.body_rate[2] * 1.0).clamp(-1.0, 1.0)
        } else {
            // Dampen yaw through the flare without winding up the rudder against a sustained slip.
            (-heading_error * 6.0 - yaw_integral * 0.5 - s.body_rate[2] * 2.5).clamp(-1.0, 1.0)
        };
        let (pitch, throttle) = if ground {
            // Hold the nose off, then let it down gently.
            (((0.02 - s.pitch.radians()) * 2.0 - s.body_rate[1] * 0.8 + held_elevator * 0.5).clamp(-1.0, 1.0), 0.0)
        } else if agl > 7.0 && flare_from.is_none() {
            // Approach: elevator holds 65 KIAS, throttle a 3-degree path (about 350 ft/min at 65 kt).
            let target = 65.0 * KT;
            integral += (ias - target) * dt * 0.03;
            let trend = (r.calibrated_airspeed - last_cas) / dt;
            let p = ((ias - target) * 0.06 + integral + trend * 0.4 - s.body_rate[1] * 0.5 + 0.15).clamp(-1.0, 1.0);
            let th = (0.25 + (-1.8 - s.vertical_speed) * 0.08).clamp(0.0, 1.0);
            held_elevator = p;
            (p, th)
        } else {
            // Flare from 20 ft: raise the nose steadily toward a landing attitude of 4 degrees as the height goes,
            // power off.
            let start = *flare_from.get_or_insert(s.pitch.radians());
            let frac = (1.0 - (agl - 0.5) / 6.5).clamp(0.0, 1.0);
            let target = start + frac * (0.10 - start);
            held_elevator = (held_elevator + (target - s.pitch.radians()) * 1.0 * dt).clamp(-1.0, 1.0);
            ((held_elevator + (target - s.pitch.radians()) * 2.5 - s.body_rate[1] * 0.8).clamp(-1.0, 1.0), 0.0)
        };
        last_cas = r.calibrated_airspeed;
        if agl < 15.0 {
            bank = if s.roll.degrees().abs() > bank.abs() { s.roll.degrees() } else { bank };
        }
        if ground && stop_from.is_none() {
            stop_from = Some(t);
        }
        let braking = if ground && stop_from.is_some_and(|f| t - f > 1.0) { brake } else { 0.0 };
        u.pitch = analog(pitch, 0.0, 0.0, 0.0).pitch;
        u.roll = analog(0.0, roll, 0.0, 0.0).roll;
        u.yaw = analog(0.0, 0.0, yaw, 0.0).yaw;
        u.throttle = analog(0.0, 0.0, 0.0, throttle).throttle;
        let b = simcore::controls::Controls::from_analog([0.0, 0.0, 0.0, 0.0, 0.0, braking]).unwrap();
        (u.brake_left, u.brake_right) = (b.brake_left, b.brake_right);
        tape.advance(&mut session, &u, 4);
        t += dt;
        if (ground && s.ground_speed < 0.5) || !matches!(s.status, simcore::sim::Status::Flying) {
            break;
        }
    }
    tape.finish(&session);
    let end_tick = Tape::tick(&session);
    let end = session.snapshot();
    let touchdown = end.touchdown;
    Landing {
        touchdown,
        roll: touchdown.map_or(f64::NAN, |td| end.runway_along - td.along),
        status: end.status,
        bank,
        strikes: end.c172.unwrap().strikes,
        tape,
        end_tick,
    }
}

#[test]
fn landings_calm_and_in_a_15_kt_crosswind() {
    for (name, text) in [("calm", ""), ("15 kt crosswind from the right", "wind surface 90 15\nwind 1000 90 18")] {
        let sc = Scenario::parse(text).unwrap();
        let tape = if text.is_empty() { "c172-landing-calm" } else { "c172-landing-crosswind-15kt" };
        let mut l = flown_landing(tape, &sc, 3, 0.8, if text.is_empty() { 0.0 } else { 1.0 });
        if let Some(td) = l.touchdown {
            let at = |field, mul| Term { field, tick: l.end_tick, mul, div: 1.0 };
            let sink = [Term { field: "touchdown_sink_rate", tick: l.end_tick, mul: 60.0, div: FT }];
            let readings = [
                (format!("Landing, {name}: sink rate at touchdown under 400 ft/min"), td.sink_rate / FT * 60.0, sink),
                (format!("Landing, {name}: on the centreline within 3 m"), td.across, [at("touchdown_across", 1.0)]),
                (
                    format!("Landing, {name}: crab at touchdown within 3 deg"),
                    td.crab.to_degrees(),
                    [at("touchdown_crab", 180.0 / core::f64::consts::PI)],
                ),
                (format!("Landing, {name}: drift at touchdown within 1 m/s"), td.drift, [at("touchdown_drift", 1.0)]),
            ];
            for (item, value, terms) in readings {
                l.tape.reading(&item, value, "sum", &terms);
            }
            l.tape.save();
        }
        let td = l.touchdown;
        println!(
            "RESULT {name}: status {:?} strikes {} bank {:.1} roll {:.0} m; touchdown {:?}",
            l.status,
            l.strikes,
            l.bank,
            l.roll,
            td.map(|t| (t.sink_rate, t.drift, t.crab.to_degrees(), t.along, t.across, t.first, t.ground_speed / KT))
        );
        let td = td.expect("no touchdown");
        let src = "AFH ch. 9 (crosswind landing); C172P POH (30 May 1980) p. 4-20: direct crosswinds of 15 kt demonstrated (ManualsLib 2382555 page images); 1981 Information Manual p. 4-20 (NTSB docket item 40175286)";
        let flying = matches!(l.status, simcore::sim::Status::Flying) as i32 as f64;
        check(&format!("Landing, {name}: the flight continues (no crash)"), 1.0, flying, 0.0, false, Expect::Pass, "", src);
        check(&format!("Landing, {name}: no strike"), 0.0, l.strikes as f64, 0.0, false, Expect::Pass, "", src);
        // A normal (not hard) arrival: CHOSEN criterion, not a published figure.
        check(
            &format!("Landing, {name}: sink rate at touchdown under 400 ft/min"),
            0.0,
            td.sink_rate / FT * 60.0,
            400.0,
            false,
            Expect::Pass,
            "ft/min",
            src,
        );
        check(&format!("Landing, {name}: on the centreline within 3 m"), 0.0, td.across, 3.0, false, Expect::Pass, "m", src);
        check(&format!("Landing, {name}: crab at touchdown within 3 deg"), 0.0, td.crab.to_degrees(), 3.0, false, Expect::Pass, "deg", src);
        check(&format!("Landing, {name}: drift at touchdown within 1 m/s"), 0.0, td.drift, 1.0, false, Expect::Pass, "m/s", src);
        if !text.is_empty() {
            let upwind = matches!(td.first, simcore::c172::systems::Wheel::Right) as i32 as f64;
            check("Wing-low crosswind landing: the upwind main touches first", 1.0, upwind, 0.0, false, Expect::Pass, "", src);
        }
    }
}

#[test]
fn landing_roll_dry_and_wet() {
    let mut dry = flown_landing("c172-landing-roll-dry", &Scenario::default(), 3, 1.0, 0.0);
    let wet = flown_landing("c172-landing-roll-wet", &Scenario::parse("runway wet").unwrap(), 3, 1.0, 0.0);
    let roll = [
        Term { field: "runway_along", tick: dry.end_tick, mul: 1.0, div: FT },
        Term { field: "touchdown_along", tick: dry.end_tick, mul: -1.0, div: FT },
    ];
    dry.tape.reading("Landing ground roll, flaps 30, maximum braking, S.L. 15 C", dry.roll / FT, "sum", &roll);
    dry.tape.save();
    println!("RESULT landing roll: dry {:.0} ft wet {:.0} ft", dry.roll / FT, wet.roll / FT);
    // The landing roll itself is a set of rows in `qtg.rs` (the handbook's short-field landing table, flown at 61 KIAS
    // as the handbook states it); here, what a wet runway does to it.
    check(
        "Wet runway lengthens the landing roll (ratio above 1.2)",
        1.0,
        (wet.roll > 1.2 * dry.roll) as i32 as f64,
        0.0,
        false,
        Expect::Pass,
        "",
        "AFH ch. 9 (wet runways, reduced braking)",
    );
}

/// A short-field take-off as the PHAK's figure 11-24 states it: flaps 10, full throttle before brake release (the
/// mixture leaned for maximum rpm in the static run-up above 3,000 ft), lift-off at 51 KIAS, 56 KIAS at 50 ft, at
/// 2,400 lb. The field at pressure altitude `pa_ft` on a day of `oat_c`; `scenario` adds wind and surface.
/// Returns ground roll and distance to 50 ft, ft. With `tape` (a name, and the items of the two rows), the flight is
/// written for the validation page.
fn flown_takeoff(pa_ft: f64, oat_c: f64, extra: &str, tape: Option<(&str, [&str; 2])>) -> (f64, f64) {
    let standard = Standard::new();
    let offset = oat_c - (standard.temperature_at(pa_ft * FT) - 273.15);
    // 2,400 lb: 340 lb in front and 328 lb behind, full tanks.
    let text = format!("day 1013.25 {offset}\nload 340 328 0 0\n{extra}");
    let scenario = Scenario::parse(&text).unwrap();
    let (_, anchor) = kffa();
    // The field elevation whose pressure altitude on this day is `pa_ft`.
    let session_at = |elevation: f64| {
        Session::c172(
            Terrain::Level { elevation },
            anchor.at,
            Angle::from_degrees(0.0),
            Spawn::Parked,
            &scenario,
            HZ,
            Provenance::Integrated,
        )
        .unwrap()
    };
    let (mut lo, mut hi) = (-500.0, 4000.0);
    for _ in 0..40 {
        let mid = 0.5 * (lo + hi);
        if session_at(mid).snapshot().pressure_altitude < pa_ft * FT {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    let field = 0.5 * (lo + hi);
    let mut session = session_at(field);
    let mut recorder = Tape::c172_level(tape.map_or("", |t| t.0), field, KFFA, 0.0, None, &scenario);
    let mass = session.snapshot().c172.unwrap().mass / simcore::c172::mass::LB;
    assert!((mass - 2400.0).abs() < 5.0, "{mass} lb");
    let mut u = analog(0.0, 0.0, 0.0, 1.0);
    u.flaps = simcore::controls::FlapLever::ALL[1];
    let full = simcore::controls::Controls::from_analog([0.0, 0.0, 0.0, 0.0, 0.0, 1.0]).unwrap();
    (u.brake_left, u.brake_right) = (full.brake_left, full.brake_right);
    // Run-up: flaps out, full throttle on the brakes; above 3,000 ft lean for the highest rpm.
    recorder.advance(&mut session, &u, 6 * HZ as u64);
    if pa_ft > 3000.0 {
        let mut best = (session.snapshot().c172.unwrap().rpm, u.mixture);
        for step in 1..=12 {
            let mut wire = u.wire();
            let at = simcore::controls::NAMES.iter().position(|n| *n == "mixture").unwrap();
            wire[at] = 1000 - step * 40;
            let lean = simcore::controls::Controls::parse(wire).unwrap();
            recorder.advance(&mut session, &lean, HZ as u64);
            let rpm = session.snapshot().c172.unwrap().rpm;
            if rpm > best.0 {
                best = (rpm, lean.mixture);
            }
        }
        u.mixture = best.1;
        recorder.advance(&mut session, &u, 2 * HZ as u64);
    }
    let none = simcore::controls::Controls::from_analog([0.0; 6]).unwrap();
    (u.brake_left, u.brake_right) = (none.brake_left, none.brake_right);
    let start = session.snapshot();
    let start_tick = Tape::tick(&session);
    let (mut lift_tick, mut fifty_tick) = (0, 0);
    let (mut lift, mut fifty) = (None, None);
    let mut rotated = false;
    let dt = 4.0 / 120.0;
    let mut integral = 0.0;
    for _ in 0..(60.0 / dt) as usize {
        let s = session.snapshot();
        let ias = s.c172.unwrap().indicated_airspeed;
        let run = s.runway_along - start.runway_along;
        if s.contacts == 0 && lift.is_none() {
            lift = Some(run);
            lift_tick = Tape::tick(&session);
        }
        if s.height_above_runway - start.height_above_runway >= 50.0 * FT && fifty.is_none() {
            fifty = Some(run);
            fifty_tick = Tape::tick(&session);
            break;
        }
        // Off the ground early or not, from here on the speed is flown.
        rotated |= ias >= 49.0 * KT || s.contacts == 0;
        let pitch = if !rotated {
            // The nose wheel light and the attitude slightly tail low, as figure 5-4 has it.
            ((0.10 - s.pitch.radians()) * 4.0 - s.body_rate[1] * 0.8 + 0.1).clamp(0.0, 0.1)
        } else if s.contacts > 0 {
            // Rotate to the lift-off attitude.
            ((0.10 - s.pitch.radians()) * 4.0 - s.body_rate[1] * 0.8 + 0.3).clamp(-1.0, 1.0)
        } else {
            // Accelerate to and hold 56 KIAS.
            integral += (ias - 56.0 * KT) * dt * 0.02;
            let target = (0.10 + (ias - 56.0 * KT) * 0.03 + integral).clamp(0.0, 0.25);
            ((target - s.pitch.radians()) * 4.0 - s.body_rate[1] * 0.8 + 0.2).clamp(-1.0, 1.0)
        };
        let (roll, yaw_air) = level(&s);
        // The feet hold the runway heading. Rate damping alone leaves the torque's residual rate, the nose
        // walks off, and the along-track distance under-reads the roll.
        let yaw = if s.contacts > 0 {
            let err = (-s.heading.radians() + core::f64::consts::PI).rem_euclid(2.0 * core::f64::consts::PI) - core::f64::consts::PI;
            (err * 2.5 - s.body_rate[2] * 1.5).clamp(-1.0, 1.0)
        } else {
            yaw_air
        };
        u.pitch = analog(pitch, 0.0, 0.0, 0.0).pitch;
        u.roll = analog(0.0, roll, 0.0, 0.0).roll;
        u.yaw = analog(0.0, 0.0, yaw, 0.0).yaw;
        recorder.advance(&mut session, &u, 4);
    }
    let result = (lift.unwrap_or(f64::NAN) / FT, fifty.unwrap_or(f64::NAN) / FT);
    if let Some((_, [roll_item, fifty_item])) = tape {
        recorder.finish(&session);
        let run = |tick| {
            [Term { field: "runway_along", tick, mul: 1.0, div: FT }, Term { field: "runway_along", tick: start_tick, mul: -1.0, div: FT }]
        };
        recorder.reading(roll_item, result.0, "sum", &run(lift_tick));
        recorder.reading(fifty_item, result.1, "sum", &run(fifty_tick));
        recorder.save();
    }
    result
}

#[test]
fn short_field_takeoff_against_the_phak_chart() {
    let sl_items = ["Short-field take-off ground roll, S.L. 15 C", "Short-field take-off over 50 ft, S.L. 15 C"];
    let high_items = ["Short-field take-off ground roll, 5,000 ft 30 C", "Short-field take-off over 50 ft, 5,000 ft 30 C"];
    let sl = flown_takeoff(0.0, 15.0, "", Some(("c172-short-field-takeoff-sl-15c", sl_items)));
    let high = flown_takeoff(5000.0, 30.0, "", Some(("c172-short-field-takeoff-5000ft-30c", high_items)));
    let grass = flown_takeoff(0.0, 15.0, "runway grass", None);
    let wind = flown_takeoff(0.0, 15.0, "wind surface 0 9\nwind 1000 0 9", None);
    println!("RESULT takeoff: SL {sl:?} 5000/30 {high:?} grass {grass:?} headwind {wind:?}");
    let src = "PHAK FAA-H-8083-25C fig. 11-24 (short field, flaps 10, 2,400 lb)";
    // Sea level, 15 C: between the 10 C and 20 C columns.
    check("Short-field take-off ground roll, S.L. 15 C", 892.5, sl.0, 0.15, true, Expect::Pass, "ft", src);
    check("Short-field take-off over 50 ft, S.L. 15 C", 1627.5, sl.1, 0.15, true, Expect::Pass, "ft", src);
    check("Short-field take-off ground roll, 5,000 ft 30 C", 1620.0, high.0, 0.15, true, Expect::Pass, "ft", src);
    check("Short-field take-off over 50 ft, 5,000 ft 30 C", 3160.0, high.1, 0.15, true, Expect::Miss, "ft", src);
    check("Hot and high over sea level, ground roll ratio", 1620.0 / 892.5, high.0 / sl.0, 0.15, true, Expect::Pass, "", src);
    check(
        "Dry grass over paved, ground roll ratio",
        1.15,
        grass.0 / sl.0,
        0.02,
        false,
        Expect::Calibration,
        "",
        "PHAK fig. 11-24 note 3: +15 %",
    );
    check(
        "9 kt headwind over calm, ground roll ratio",
        0.90,
        wind.0 / sl.0,
        0.04,
        false,
        Expect::Miss,
        "",
        "PHAK fig. 11-24 note 2: -10 % per 9 kt",
    );
}

#[test]
fn scheduled_failures_do_what_the_handbooks_describe() {
    use simcore::c172::systems::System;
    let src8 = "PHAK ch. 8 (blocked pitot-static systems; gyros)";
    // Engine failure after take-off: armed at 400 ft above the ground, climbing from 300 ft.
    let mut s = kffa_session(&Scenario::parse("fail engine above 400").unwrap(), 300.0 * FT, 75.0 * KT);
    let before = hold(&mut s, 5.0, 0.0, 2000.0 * FT, 1.0);
    let after = hold(&mut s, 40.0, 0.0, 2000.0 * FT, 1.0);
    let ran_below = before.iter().filter(|x| x.agl < 395.0 * FT).all(|x| x.c172.unwrap().running);
    let end = after.last().unwrap().c172.unwrap();
    check(
        "Engine failure armed at 400 ft: runs below, stops above",
        1.0,
        (ran_below && !end.running) as i32 as f64,
        0.0,
        false,
        Expect::Pass,
        "",
        "scenario semantics",
    );
    check(
        "Failed engine at about 65 KIAS: the propeller windmills",
        1.0,
        (end.rpm > 400.0) as i32 as f64,
        0.0,
        false,
        Expect::Pass,
        "",
        "AFH ch. 17 (engine failure; the propeller windmills)",
    );
    check(
        "The failure is reported",
        System::Engine.bit() as f64,
        (end.failed & System::Engine.bit()) as f64,
        0.0,
        false,
        Expect::Pass,
        "",
        "snapshot failed_systems",
    );

    // The pitot-static blockages in a full-power climb from 1,000 ft.
    let climb = |text: &str| {
        let mut s = kffa_session(&Scenario::parse(text).unwrap(), 1000.0 * FT, 75.0 * KT);
        hold(&mut s, 10.0, 0.0, 6000.0 * FT, 1.0);
        let a = s.snapshot();
        hold(&mut s, 60.0, 0.0, 6000.0 * FT, 1.0);
        (a, s.snapshot())
    };
    let alt = |x: &simcore::snapshot::Snapshot| {
        simcore::snapshot::WIRE.iter().find(|(n, _)| *n == "altimeter_altitude").map(|(_, f)| f(x)).unwrap()
    };
    let vsi = |x: &simcore::snapshot::Snapshot| x.c172.unwrap().vsi;
    let (a, b) = climb("fail pitot at 5");
    let _ = a;
    check(
        "Pitot blocked, drain open: the airspeed reads zero",
        0.0,
        b.c172.unwrap().indicated_airspeed / KT,
        1.0,
        false,
        Expect::Pass,
        "kt",
        src8,
    );
    let (a, b) = climb("fail pitot_and_drain at 5");
    let rise = (b.c172.unwrap().indicated_airspeed - a.c172.unwrap().indicated_airspeed) / KT;
    let true_change = (b.true_airspeed - a.true_airspeed) / KT;
    println!(
        "RESULT pitot and drain: indicated rises {rise:.1} kt in the climb ({:.0} ft), true airspeed changes {true_change:+.1} kt",
        (b.altitude_msl - a.altitude_msl) / FT
    );
    check(
        "Pitot and drain blocked: the airspeed rises in a climb (acts as an altimeter)",
        1.0,
        (rise > 5.0) as i32 as f64,
        0.0,
        false,
        Expect::Pass,
        "",
        src8,
    );
    let (a, b) = climb("fail static at 5");
    let frozen = (alt(&b) - alt(&a)).abs() / FT;
    let truth = {
        let (_, t) = climb("");
        t.c172.unwrap().indicated_airspeed / KT
    };
    println!(
        "RESULT static: altimeter moved {frozen:.1} ft, VSI {:.0} ft/min, IAS {:.1} kt against {truth:.1} unblocked",
        vsi(&b) / FT * 60.0,
        b.c172.unwrap().indicated_airspeed / KT
    );
    check("Static blocked: the altimeter freezes", 0.0, frozen, 1.0, false, Expect::Pass, "ft", src8);
    check("Static blocked: the VSI reads zero", 0.0, vsi(&b) / FT * 60.0, 20.0, false, Expect::Pass, "ft/min", src8);
    check(
        "Static blocked: the airspeed reads low in a climb",
        1.0,
        ((b.c172.unwrap().indicated_airspeed / KT) < truth - 3.0) as i32 as f64,
        0.0,
        false,
        Expect::Pass,
        "",
        src8,
    );

    // Vacuum: the gyros run down; five minutes on, the attitude indicator is wrong by degrees.
    let mut s = kffa_session(&Scenario::parse("fail vacuum").unwrap(), 3000.0 * FT, 100.0 * KT);
    let run = hold(&mut s, 300.0, 0.0, 3000.0 * FT, 0.75);
    let r = run.last().unwrap().c172.unwrap();
    println!(
        "RESULT vacuum: spin {:.2} AI errors {:.1} {:.1} deg, DG {:.1} deg",
        r.gyro_spin,
        r.ai_error[0].to_degrees(),
        r.ai_error[1].to_degrees(),
        r.dg_error.to_degrees()
    );
    check(
        "Vacuum failed 5 min ago: the attitude indicator's bank is off by more than 5 deg",
        1.0,
        (r.ai_error[1].to_degrees().abs() > 5.0) as i32 as f64,
        0.0,
        false,
        Expect::Pass,
        "",
        src8,
    );

    // Alternator: the battery carries the bus; within a minute its polarisation takes it under 24.5 V, the light on.
    let mut s = kffa_session(&Scenario::parse("fail alternator").unwrap(), 3000.0 * FT, 100.0 * KT);
    hold(&mut s, 60.0, 0.0, 3000.0 * FT, 0.75);
    let r = s.snapshot().c172.unwrap();
    println!(
        "RESULT alternator: bus {:.2} V, ammeter {:.1} A, low voltage {}, charge {:.3}",
        r.bus_voltage, r.ammeter, r.low_voltage, r.electric.battery_charge
    );
    check(
        "Alternator failed: the ammeter shows a discharge",
        1.0,
        (r.ammeter < 0.0 && r.low_voltage) as i32 as f64,
        0.0,
        false,
        Expect::Pass,
        "",
        "POH pp. 3-16, 3-17, Electrical Power Supply System Malfunctions: low-voltage light and ammeter discharge (NTSB docket item 40423206); PHAK ch. 7 p. 7-31",
    );

    // Asymmetric flaps: the left drive jammed up, 30 selected: the right wing lifts more and the aircraft rolls left.
    let mut s = kffa_session(&Scenario::parse("fail flap_left").unwrap(), 3000.0 * FT, 70.0 * KT);
    let mut u = analog(0.0, 0.0, 0.0, 0.5);
    u.flaps = simcore::controls::FlapLever::ALL[3];
    s.advance(&u, 12 * HZ as u64).unwrap();
    let x = s.snapshot();
    let r = x.c172.unwrap();
    println!("RESULT flap asymmetry: flaps {:?}, bank after 12 s hands off {:.1} deg", r.flaps, x.roll.degrees());
    check(
        "Left flap jammed, 30 selected: the left stays up, the aircraft rolls left",
        1.0,
        (r.flaps[0] < 1.0 && r.flaps[1] > 29.0 && x.roll.degrees() < -20.0) as i32 as f64,
        0.0,
        false,
        Expect::Pass,
        "",
        "AFH ch. 17 (asymmetric flaps)",
    );
}

// ---- Weight and balance -------------------------------------------------------------------------------------------

/// Elevator (-1..1, + nose up) to hold level flight at `kias` for a loading: the elevator holds the speed (the same
/// law as `fly_at`) and the throttle slowly removes the vertical speed; the mean elevator over the last third.
/// (Until 2026-11-29 this used integrators on speed and height that never settled: the speed swung 25-136 kt on
/// either loading and the row compared the means of two limit cycles. Both loadings now settle within 30 s.)
fn elevator_for_level(load: &str, kias: f64) -> f64 {
    let mut s = kffa_session(&Scenario::parse(load).unwrap(), 3000.0 * FT, kias * KT);
    let dt = 4.0 / 120.0;
    let (mut integral, mut throttle, mut sum, mut n) = (0.15, 0.6_f64, 0.0, 0);
    let mut last = s.snapshot().c172.unwrap().indicated_airspeed;
    let steps = (180.0 / dt) as usize;
    for i in 0..steps {
        let x = s.snapshot();
        let ias = x.c172.unwrap().indicated_airspeed;
        integral = (integral + (ias - kias * KT) * dt * 0.02).clamp(-1.0, 1.0);
        let pitch = ((ias - kias * KT) * 0.06 + integral + (ias - last) / dt * 0.5 - x.body_rate[1] * 0.5).clamp(-1.0, 1.0);
        last = ias;
        throttle = (throttle - x.vertical_speed * dt * 0.01).clamp(0.0, 1.0);
        let (roll, yaw) = level(&x);
        s.advance(&simcore::controls::Controls::from_analog([pitch, roll, yaw, 0.0, throttle, 0.0]).unwrap(), 4).unwrap();
        if i > steps * 2 / 3 {
            sum += pitch;
            n += 1;
        }
    }
    sum / n as f64
}

/// The envelope's corners as FAA TCDS 3A12 Rev. 89 p. 15 gives them for the 172P landplane, either side of each.
#[test]
fn categories_follow_the_type_certificate_envelope() {
    use simcore::c172::observe::{category, Category::*};
    let corners = [
        // (weight lb, c.g. in, category): normal +39.5 to +47.3 at 2400 lb, +35.0 to +47.3 at 1950 lb or less.
        (2400.0, 39.45, Outside),
        (2400.0, 39.55, Normal),
        (2400.0, 47.25, Normal),
        (2400.0, 47.35, Outside),
        (2401.0, 44.0, Outside),
        // Utility +36.5 to +40.5 at 2100 lb, +35.0 to +40.5 at 1950 lb or less.
        (2100.0, 36.45, Outside),
        (2100.0, 36.55, Utility),
        (2100.0, 40.45, Utility),
        (2100.0, 40.55, Normal),
        (1950.0, 34.95, Outside),
        (1950.0, 35.05, Utility),
        // Straight lines between: half-way from 1950 to 2400 lb the normal forward limit is +37.25.
        (2175.0, 37.2, Outside),
        (2175.0, 37.3, Normal),
    ];
    for (w, cg, want) in corners {
        assert_eq!(category(w, cg), want, "{w} lb at +{cg} in");
    }
}

#[test]
fn weight_and_balance_categories_and_trends() {
    use simcore::c172::observe::{Category, Limit};
    let read = |text: &str| {
        let s = kffa_session(&Scenario::parse(text).unwrap(), 1000.0 * FT, 90.0 * KT);
        s.snapshot().c172.unwrap()
    };
    let lb = simcore::c172::mass::LB;
    let rows: [(&str, &str, Category); 4] = [
        ("Reference loading (two front, two rear, 28 lb bags, full fuel)", "", Category::Normal),
        ("Pilot only, 15 gal a side", "load 170 0 0 0\nfuel 15 15", Category::Utility),
        ("Four adults and full baggage: overweight", "load 400 400 120 50", Category::Outside),
        ("Two in the back, full baggage, little fuel: aft of the envelope", "load 170 340 120 50\nfuel 5 5", Category::Outside),
    ];
    for (name, text, want) in rows {
        let r = read(text);
        println!("RESULT w&b {name}: {:.0} lb, c.g. {:.1} in, {:?}, limits {:#b}", r.mass / lb, r.cg_station, r.category, r.limits);
        check(
            &format!("Category: {name}"),
            want as u32 as f64,
            r.category as u32 as f64,
            0.0,
            false,
            Expect::Pass,
            "",
            "TCDS 3A12 Rev. 89 p. 15: c.g. range and maximum weights, Normal and Utility categories",
        );
    }
    let heavy = read("load 400 400 120 50");
    check(
        "Overweight shows the weight limit",
        Limit::Weight.bit() as f64,
        (heavy.limits & Limit::Weight.bit()) as f64,
        0.0,
        false,
        Expect::Pass,
        "",
        "TCDS 3A12 Rev. 89 p. 15: 2,400 lb",
    );
    let aft = read("load 170 340 120 50\nfuel 5 5");
    check(
        "Aft of the envelope shows the c.g. limit",
        Limit::CentreOfGravity.bit() as f64,
        (aft.limits & Limit::CentreOfGravity.bit()) as f64,
        0.0,
        false,
        Expect::Pass,
        "",
        "TCDS 3A12 Rev. 89 p. 15",
    );
    // Forward c.g. needs more nose-up elevator to hold the same speed: the stability margin grows.
    let forward = elevator_for_level("load 600 0 0 0", 70.0);
    let rearward = elevator_for_level("load 170 340 100 0\nfuel 10 10", 70.0);
    println!("RESULT elevator for 70 KIAS level: forward {forward:+.3}, aft {rearward:+.3}");
    check(
        "Forward c.g. needs more nose-up elevator than aft at 70 KIAS",
        1.0,
        (forward > rearward + 0.03) as i32 as f64,
        0.0,
        false,
        Expect::Pass,
        "",
        "PHAK ch. 10 (effects of c.g. position)",
    );
}

// ---- Engine and propeller in flight --------------------------------------------------------------------------------

/// Controls with every cockpit setting given: analogue pitch, roll, yaw, throttle, mixture (0..1), fuel selector.
fn cockpit(pitch: f64, roll: f64, yaw: f64, throttle: f64, mixture: f64, selector: i32) -> simcore::controls::Controls {
    let base = simcore::controls::Controls::from_analog([pitch, roll, yaw, 0.0, throttle, 0.0]).unwrap();
    let mut wire = base.wire();
    let at = |n: &str| simcore::controls::NAMES.iter().position(|x| *x == n).unwrap();
    wire[at("mixture")] = (mixture.clamp(0.0, 1.0) * 1000.0).round() as i32;
    wire[at("fuel_selector")] = selector;
    simcore::controls::Controls::parse(wire).unwrap()
}

/// Fly at `kias` with the elevator for `seconds` at a throttle and mixture; the mean of `f` over the last third.
fn fly_at(
    s: &mut Session,
    kias: f64,
    throttle: f64,
    mixture: f64,
    selector: i32,
    seconds: f64,
    f: &dyn Fn(&simcore::snapshot::Snapshot) -> f64,
) -> f64 {
    let dt = 4.0 / 120.0;
    let (mut integral, mut sum, mut n) = (0.15, 0.0, 0);
    let mut last = s.snapshot().c172.unwrap().indicated_airspeed;
    let steps = (seconds / dt) as usize;
    for i in 0..steps {
        let x = s.snapshot();
        let ias = x.c172.unwrap().indicated_airspeed;
        integral = (integral + (ias - kias * KT) * dt * 0.02).clamp(-1.0, 1.0);
        let pitch = ((ias - kias * KT) * 0.06 + integral + (ias - last) / dt * 0.5 - x.body_rate[1] * 0.5).clamp(-1.0, 1.0);
        last = ias;
        let (roll, yaw) = level(&x);
        s.advance(&cockpit(pitch, roll, yaw, throttle, mixture, selector), 4).unwrap();
        if i > steps * 2 / 3 {
            sum += f(&s.snapshot());
            n += 1;
        }
    }
    sum / n as f64
}

/// The mixture giving the highest rpm at full throttle here (the handbook's leaning for climb above 3,000 ft).
fn best_power_mixture(s: &Session) -> f64 {
    (0..=12)
        .map(|k| 1.0 - k as f64 * 0.04)
        .map(|m| {
            let mut probe = s.clone();
            probe.advance(&cockpit(0.1, 0.0, 0.0, 1.0, m, 2), 3 * HZ as u64).unwrap();
            (probe.snapshot().c172.unwrap().rpm, m)
        })
        .fold((0.0, 1.0), |best, x| if x.0 > best.0 { x } else { best })
        .1
}

#[test]
fn the_engine_and_propeller_in_flight() {
    // Rate of climb at Vy against height, full throttle, leaned for best power above 3,000 ft.
    let climb = |alt_ft: f64, kias: f64| {
        // Spawned at the true airspeed of `kias` (standard density ratio), not at `kias` as a true airspeed: at
        // 8,000 ft that was 9 kt slow, and the 45 s window spent about 60 ft/min of climb accelerating (the trimmed
        // climbs in tests/qtg.rs, which start at the right speed, were 60 ft/min above these at the same points).
        let sigma = (1.0 - 6.875_6e-6 * alt_ft.max(500.0)).powf(4.255_9);
        let mut s = kffa_session(&Scenario::default(), alt_ft.max(500.0) * FT, kias * KT / sigma.sqrt());
        let m = if alt_ft > 3000.0 { best_power_mixture(&s) } else { 1.0 };
        fly_at(&mut s, kias, 1.0, m, 2, 45.0, &|x| x.vertical_speed / FT * 60.0)
    };
    // The handbook's figure 5-7: 700 ft/min at sea level and 655 at 1,000 ft (the flight here starts at 500 ft), 515
    // at 4,000 ft, 330 at 8,000 ft, 145 at 12,000 ft, at 76, 74, 72 and 70 KIAS.
    let table = [(500.0, 76.0, 677.5), (4000.0, 74.0, 515.0), (8000.0, 72.0, 330.0), (12000.0, 70.0, 145.0)];
    for (alt, kias, poh) in table {
        let got = climb(alt, kias);
        check(
            &format!("Rate of climb at Vy, {alt:.0} ft standard, 2,400 lb"),
            poh,
            got,
            0.15,
            true,
            // At 12,000 ft the model climbs faster than the handbook (174 against 145 ft/min, spawned at the right
            // speed; tests/qtg.rs's figure 5-5 rows agree within 30 ft/min there).
            if alt >= 12000.0 { Expect::Miss } else { Expect::Pass },
            "ft/min",
            "C172P POH fig. 5-7, p. 5-17 (NTSB docket item 40478291)",
        );
    }
    // Fixed throttle: the rpm rises in a dive and falls in a climb (a fixed-pitch propeller).
    let rpm_at = |kias: f64| {
        let mut s = kffa_session(&Scenario::default(), 4000.0 * FT, kias * KT);
        fly_at(&mut s, kias, 0.7, 1.0, 2, 30.0, &|x| x.c172.unwrap().rpm)
    };
    let (slow, fast) = (rpm_at(70.0), rpm_at(110.0));
    println!("RESULT rpm at 70 and 110 KIAS, same throttle: {slow:.0} {fast:.0}");
    check(
        "Same throttle: rpm higher at 110 KIAS than at 70",
        1.0,
        (fast > slow + 100.0) as i32 as f64,
        0.0,
        false,
        Expect::Pass,
        "",
        "AFH ch. 2 (fixed-pitch propeller)",
    );
    // The propeller's effects at Vy, full power: the ball needs right rudder; torque rolls and P-factor yaws left.
    let mut s = kffa_session(&Scenario::default(), 2000.0 * FT, 76.0 * KT);
    let rudder = fly_at(&mut s, 76.0, 1.0, 1.0, 2, 30.0, &|x| level(x).1);
    let r = s.snapshot().c172.unwrap();
    println!(
        "RESULT Vy full power: rudder {rudder:+.3}, torque reaction {:.0} N m, P-factor yaw {:.0} N m, gyroscopic yaw {:.1} N m",
        r.torque_reaction.x, r.p_factor.z, r.gyroscopic.z
    );
    check(
        "Full-power climb at Vy: right rudder centres the ball",
        1.0,
        (rudder > 0.02) as i32 as f64,
        0.0,
        false,
        Expect::Pass,
        "",
        "AFH ch. 3 (left-turning tendencies)",
    );
    check(
        "Torque reaction rolls left",
        1.0,
        (r.torque_reaction.x < 0.0) as i32 as f64,
        0.0,
        false,
        Expect::Pass,
        "",
        "PHAK ch. 5 (torque reaction)",
    );
    check(
        "P-factor yaws left at climb angle of attack",
        1.0,
        (r.p_factor.z < 0.0) as i32 as f64,
        0.0,
        false,
        Expect::Pass,
        "",
        "PHAK ch. 5 (asymmetric loading)",
    );
    // Fuel: the left tank selected and dry stops the engine; BOTH restarts it windmilling.
    let mut s = kffa_session(&Scenario::parse("fuel 0.05 10").unwrap(), 3000.0 * FT, 90.0 * KT);
    let stopped = fly_at(&mut s, 80.0, 0.7, 1.0, 1, 60.0, &|x| x.c172.unwrap().running as i32 as f64);
    let restarted = fly_at(&mut s, 80.0, 0.7, 1.0, 2, 30.0, &|x| x.c172.unwrap().running as i32 as f64);
    check(
        "Left tank dry and selected: the engine stops",
        0.0,
        stopped,
        0.0,
        false,
        Expect::Pass,
        "",
        "POH sec. 3 (recalled): fuel starvation",
    );
    check(
        "Selector to BOTH: it restarts windmilling at 80 KIAS",
        1.0,
        restarted,
        0.0,
        false,
        Expect::Pass,
        "",
        "POH p. 3-4, Engine Failure During Flight: fuel selector BOTH, mixture RICH, ignition BOTH (NTSB docket item 7890077)",
    );
    // Engine out at the best-glide speed: a stopped propeller descends less steeply than a windmilling one.
    let glide = |text: &str| {
        let mut s = kffa_session(&Scenario::parse(text).unwrap(), 4000.0 * FT, 65.0 * KT);
        let (sink, ground) =
            (fly_at(&mut s, 65.0, 0.0, 0.0, 2, 60.0, &|x| -x.vertical_speed), fly_at(&mut s, 65.0, 0.0, 0.0, 2, 3.0, &|x| x.ground_speed));
        (ground / sink, s.snapshot().c172.unwrap().rpm)
    };
    let (windmill, wrpm) = glide("fail engine");
    let (stopped, srpm) = glide("engine stopped\nfail engine");
    println!("RESULT glide at 65 KIAS: windmilling {windmill:.1}:1 at {wrpm:.0} rpm, stopped {stopped:.1}:1 at {srpm:.0} rpm");
    check(
        "Glide ratio at 65 KIAS, propeller windmilling",
        9.11,
        windmill,
        1.0,
        false,
        Expect::Pass,
        ":1",
        "C172P POH (30 May 1980) fig. 3-1, p. 3-11: 65 KIAS, propeller windmilling, 1.5 nm per 1,000 ft (ManualsLib 2382555 page images); AFH ch. 17",
    );
    check(
        "A stopped propeller glides farther than a windmilling one",
        1.0,
        (stopped > windmill + 0.3) as i32 as f64,
        0.0,
        false,
        Expect::Pass,
        "",
        "AFH ch. 17 (windmilling drag)",
    );
}

/// The tail and rotation: a normal rotation (to about 8 deg pitch at 55 KIAS, then held) does not touch the tail;
/// a pull of half the stick or more held through the lift-off rotates past the strike attitude (12.9 deg on the
/// mains, about 15.5 deg just after lift-off) and touches it, as the owner saw in the page. Prints the strike event.
#[test]
fn rotation_and_the_tail() {
    let fly = |stick: Option<f64>| {
        let (_, anchor) = kffa();
        let mut s = Session::c172(
            Terrain::Level { elevation: 3.54 },
            anchor.at,
            anchor.heading,
            Spawn::Parked,
            &Scenario::default(),
            HZ,
            Provenance::Integrated,
        )
        .unwrap();
        let mut max_pitch: f64 = 0.0;
        for _ in 0..(30 * 30) {
            let x = s.snapshot();
            let r = x.c172.unwrap();
            let pitch = match stick {
                None if x.contacts > 0 => {
                    if r.indicated_airspeed > 55.0 * KT {
                        ((0.14 - x.pitch.radians()) * 4.0 + 0.1 - x.body_rate[1] * 0.5).clamp(-0.5, 0.6)
                    } else {
                        0.0
                    }
                }
                None => ((0.14 - x.pitch.radians()) * 4.0 + 0.1 - x.body_rate[1] * 0.5).clamp(-0.5, 0.6),
                Some(k) => {
                    if r.indicated_airspeed > 50.0 * KT {
                        k
                    } else {
                        0.0
                    }
                }
            };
            max_pitch = max_pitch.max(x.pitch.degrees());
            let (roll, yaw) = level(&x);
            s.advance(&analog(pitch, roll, yaw, 1.0), 4).unwrap();
        }
        let r = s.snapshot().c172.unwrap();
        (r.strikes, r.strike_time, max_pitch)
    };
    let normal = fly(None);
    let pulled = fly(Some(0.5));
    println!("RESULT rotation: normal {normal:?}; half stick held {pulled:?}");
    check(
        "Normal rotation (to 8 deg at 55 KIAS): no tail strike",
        0.0,
        normal.0 as f64,
        0.0,
        false,
        Expect::Pass,
        "",
        "AFH ch. 5 (normal take-off)",
    );
    check(
        "Half stick held through lift-off: the tail strikes (event recorded)",
        1.0,
        (pulled.0 != 0 && pulled.1 > 0.0) as i32 as f64,
        0.0,
        false,
        Expect::Pass,
        "",
        "what the model does",
    );
}
