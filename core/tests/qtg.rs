//! The Cessna 172P against its Pilot's Operating Handbook, laid out as a qualification test guide: each row is a
//! cell of a handbook table, flown (or, for the airspeed calibration, looked up) by the model, and judged with the
//! tolerance FAA 14 CFR Part 60, appendix A, table A2A gives the matching objective test. Each row prints
//! `VALIDATION | item | published | modelled | tolerance | PASS or MISS | source | @ file:line`.
//!
//! These rows MEASURE, they do not gate: a MISS is printed and the test still passes, so the table shows where the
//! model stands against the handbook without the suite failing on it (the regression gate for the model's headline
//! numbers stays in `c172_validation.rs`, whose rows assert their declared outcome). Nothing here was fitted.
//!
//! Sources. The handbook is the Cessna Model 172P Pilot's Operating Handbook of 30 May 1980, read from the
//! ManualsLib page images (item 2382555) and transcribed cell by cell, cross-checked against the Civil Air Patrol
//! (Kerrville) chart sheet for take-off, climb and landing (lab notebook 2026-12-12, sources/
//! poh-172p-section5-and-part60-A2A.md). Part 60 is 14 CFR part 60 appendix A, table A2A (govinfo, 2025), whose
//! preamble says: "When two tolerance values are given for a parameter, the less restrictive may be used unless
//! otherwise indicated." Where a row's test has no table A2A counterpart the tolerance is CHOSEN and says so.
#![allow(clippy::disallowed_methods)] // tests compare, they do not need bit-portability
mod common;
use common::*;
use simcore::air::Standard;
use simcore::c172::engine::{Condition, Intake, RPM};
use simcore::c172::scenario::Scenario;
use simcore::controls::{Controls, FlapLever, NAMES};
use simcore::num::Angle;
use simcore::session::Session;
use simcore::snapshot::{Provenance, Snapshot};
use simcore::terrain::Terrain;
use simcore::world::Spawn;

const POH: &str = "C172P POH (30 May 1980)";
const IMAGES: &str = "ManualsLib 2382555 page images";
const A2A: &str = "14 CFR Part 60 app. A table A2A";
/// 2,400 lb: 340 lb in front, 328 lb behind, full tanks (the loading `c172_validation.rs` flies its take-offs with).
const GROSS: &str = "load 340 328 0 0";

#[derive(Clone, Copy, Debug)]
enum Tol {
    /// Plus or minus this much, in the row's unit.
    Abs(f64),
    /// Plus or minus this per cent of the published value.
    Rel(f64),
}

/// Print one row; returns whether it passed. Never panics: these rows report, the gate is elsewhere.
#[track_caller]
fn row(item: &str, published: f64, modelled: f64, tol: Tol, unit: &str, source: &str) -> bool {
    let (limit, text) = match tol {
        Tol::Abs(t) => (t, format!("{} {unit}", (t * 100.0).round() / 100.0)),
        Tol::Rel(p) => (published.abs() * p / 100.0, format!("{p} %")),
    };
    let pass = modelled.is_finite() && (modelled - published).abs() <= limit;
    let measured = if modelled.is_finite() { format!("{modelled:.2} {unit}") } else { "not reached".to_string() };
    let at = std::panic::Location::caller();
    println!(
        "VALIDATION | {item} | {published:.2} {unit} | {measured} | {} | {} | {source} | @ {}:{}",
        text.trim(),
        if pass { "PASS" } else { "MISS" },
        at.file(),
        at.line()
    );
    pass
}

// ---- Setting a flight up --------------------------------------------------------------------------------------

fn session(scenario: &Scenario, elevation: f64, how: Spawn) -> Session {
    let (_, anchor) = kffa();
    Session::c172(Terrain::Level { elevation }, anchor.at, Angle::from_degrees(0.0), how, scenario, HZ, Provenance::Integrated).unwrap()
}

/// A day whose temperature at pressure altitude `pa_ft` is `oat_c` (sea-level pressure standard), and a loading.
fn day(pa_ft: f64, oat_c: f64, load: &str) -> Scenario {
    let standard = Standard::new();
    let offset = oat_c - (standard.temperature_at(pa_ft * FT) - 273.15);
    Scenario::parse(&format!("day 1013.25 {offset}\n{load}")).unwrap()
}

/// The field elevation (m) whose pressure altitude on this day is `pa_ft`.
fn field_for(pa_ft: f64, scenario: &Scenario) -> f64 {
    let (mut lo, mut hi) = (-1000.0, 5000.0);
    for _ in 0..40 {
        let mid = 0.5 * (lo + hi);
        if session(scenario, mid, Spawn::Parked).snapshot().pressure_altitude < pa_ft * FT {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    0.5 * (lo + hi)
}

/// Airborne at pressure altitude `pa_ft` over level ground 700 m below sea level (so the sea-level rows fly clear of
/// it), wings level at `tas` m/s.
fn airborne_at(pa_ft: f64, scenario: &Scenario, tas: f64) -> Session {
    let ground = -700.0;
    let (mut lo, mut hi) = (10.0, 6000.0);
    for _ in 0..40 {
        let mid = 0.5 * (lo + hi);
        if session(scenario, ground, Spawn::airborne(mid, tas).unwrap()).snapshot().pressure_altitude < pa_ft * FT {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    session(scenario, ground, Spawn::airborne(0.5 * (lo + hi), tas).unwrap())
}

/// True airspeed (m/s) for an indicated `kias` at pressure altitude `pa_ft` and `oat_c`, near enough to spawn at.
fn tas_for(kias: f64, pa_ft: f64, oat_c: f64) -> f64 {
    let standard = Standard::new();
    let p = standard.pressure_at(pa_ft * FT);
    let rho = p / (287.052_87 * (oat_c + 273.15));
    kias * KT * (RHO / rho).sqrt()
}

/// Controls with every cockpit setting given: analogue pitch, roll, yaw, throttle, mixture (0..1), fuel selector.
fn cockpit(pitch: f64, roll: f64, yaw: f64, throttle: f64, mixture: f64, selector: i32) -> Controls {
    let base = Controls::from_analog([pitch, roll, yaw, 0.0, throttle, 0.0]).unwrap();
    let mut wire = base.wire();
    let at = |n: &str| NAMES.iter().position(|x| *x == n).unwrap();
    wire[at("mixture")] = (mixture.clamp(0.0, 1.0) * 1000.0).round() as i32;
    wire[at("fuel_selector")] = selector;
    Controls::parse(wire).unwrap()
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

/// The pilot of `c172_validation.rs`'s `fly_at`: the elevator holds `kias`, the wings level and the ball centred.
struct SpeedHold {
    integral: f64,
    last: f64,
}

impl SpeedHold {
    fn new(s: &Snapshot) -> SpeedHold {
        SpeedHold { integral: 0.15, last: s.c172.unwrap().indicated_airspeed }
    }
    fn pitch(&mut self, x: &Snapshot, kias: f64, dt: f64) -> f64 {
        let ias = x.c172.unwrap().indicated_airspeed;
        self.integral = (self.integral + (ias - kias * KT) * dt * 0.02).clamp(-1.0, 1.0);
        let pitch = ((ias - kias * KT) * 0.06 + self.integral + (ias - self.last) / dt * 0.5 - x.body_rate[1] * 0.5).clamp(-1.0, 1.0);
        self.last = ias;
        pitch
    }
}

fn source(figure: &str, page: &str, test: &str) -> String {
    format!("{POH} fig. {figure}, p. {page} ({IMAGES}); {A2A} {test}")
}

// ---- Stall speeds, figure 5-3 ---------------------------------------------------------------------------------

struct Stall {
    stall_kcas: f64,
    warning_kcas: f64,
    mass_lb: f64,
    cg: f64,
    load_factor: f64,
}

/// `c172_validation.rs`'s certification-style stall (power off, wings level, the speed bled at 1 kt/s until the nose
/// drops or a wing does), with the loading given: the ailerons hold the wings level until the buffet, then stay
/// neutral; the stall speed is the least calibrated airspeed before the break (as there).
fn flown_stall(load: &str, flaps: usize) -> Stall {
    let scenario = Scenario::parse(load).unwrap();
    let (_, anchor) = kffa();
    let how = Spawn::airborne(1500.0, if flaps == 0 { 70.0 * KT } else { 60.0 * KT }).unwrap();
    let mut session =
        Session::c172(Terrain::Level { elevation: 3.54 }, anchor.at, Angle::from_degrees(0.0), how, &scenario, HZ, Provenance::Integrated)
            .unwrap();
    let mut u = analog(0.0, 0.0, 0.0, 0.0);
    u.flaps = FlapLever::ALL[flaps];
    let start = session.snapshot();
    let first = start.c172.unwrap();
    let v0 = first.calibrated_airspeed;
    let (mut integral, mut warning, mut min_cas, mut n_at_min, mut at_stop) = (0.0_f64, None::<f64>, f64::MAX, 1.0, None::<f64>);
    let (mut t, dt, mut last_cas) = (0.0_f64, 4.0 / 120.0, v0);
    while t < 120.0 {
        let s = session.snapshot();
        let r = s.c172.unwrap();
        let cas = r.calibrated_airspeed;
        let target = (v0 - KT * (t - 10.0).max(0.0)).max(20.0);
        let (aileron, ball) = level(&s);
        let roll = if r.buffet > 0.3 { 0.0 } else { (aileron - s.roll.radians() * 2.0).clamp(-1.0, 1.0) };
        if r.stall_warning && warning.is_none() {
            warning = Some(cas);
        }
        integral += (cas - target) * dt * 0.02;
        let trend = (cas - last_cas) / dt;
        let pitch = ((cas - target) * 0.08 + integral + trend * 0.6 - s.body_rate[1] * 0.5 + 0.2).clamp(-1.0, 1.0);
        if cas < min_cas {
            min_cas = cas;
            n_at_min = r.load_factor;
        }
        if pitch >= 1.0 && at_stop.is_none() {
            at_stop = Some(t);
        }
        let mushed = at_stop.is_some_and(|a| t - a > 5.0);
        if t > 12.0 && ((r.buffet > 0.3 && (s.body_rate[1] < -0.06 || s.roll.degrees().abs() > 10.0)) || mushed) {
            break;
        }
        last_cas = cas;
        u.pitch = analog(pitch, 0.0, 0.0, 0.0).pitch;
        u.roll = analog(0.0, roll, 0.0, 0.0).roll;
        u.yaw = analog(0.0, 0.0, ball.clamp(-1.0, 1.0), 0.0).yaw;
        session.advance(&u, 4).unwrap();
        t += dt;
    }
    Stall {
        stall_kcas: min_cas / KT,
        warning_kcas: warning.map_or(f64::NAN, |w| w / KT),
        mass_lb: first.mass / LB,
        cg: first.cg_station,
        load_factor: n_at_min,
    }
}

/// Figure 5-3, power off, 2,400 lb, wings level: KIAS / KCAS. The figure's 30, 45 and 60 deg columns are stalls in a
/// level turn (load factor 1 / cos bank); this pilot bleeds the speed off with the elevator alone, so a banked stall
/// here is a descending turn at a load factor near 1 (measured: 0.94 at 30 deg, 1.04 at 45), not the figure's
/// condition, and those columns are not flown.
const FIG_5_3: [(&str, usize, (f64, f64)); 6] = [
    ("aft", 0, (44.0, 51.0)),
    ("aft", 1, (35.0, 48.0)),
    ("aft", 3, (33.0, 46.0)),
    ("forward", 0, (44.0, 52.0)),
    ("forward", 1, (37.0, 49.0)),
    ("forward", 3, (33.0, 46.0)),
];

#[test]
fn stall_speeds_figure_5_3() {
    // Most rearward c.g. at 2,400 lb: 47.3 in (TCDS 3A12). 210 lb in front, 348 behind, 110 in baggage area 1, full
    // tanks: 2,400 lb at 47.29 in. Most forward at 2,400 lb is 38.5 in, which no loading of this cabin reaches with
    // full tanks (the front seats are at 37 in and hold at most 600 lb here); the most forward it can be is 600 lb
    // in front and nothing else: 2,332 lb at 39.5 in, the loading `c172_validation.rs` flies. Its stall speed is
    // reduced to 2,400 lb as the square root of the weight (a stall is at one lift coefficient).
    let loads = [("aft", "load 210 348 110 0"), ("forward", "load 600 0 0 0")];
    let veh = vehicle();
    let src = source("5-3", "5-11", "2.c.8.a (stall speed +-3 kt)");
    for (cg, flaps, (pub_kias, pub_kcas)) in FIG_5_3 {
        let load = loads.iter().find(|l| l.0 == cg).unwrap().1;
        let flap_deg = [0.0, 10.0, 20.0, 30.0][flaps];
        let flap_name = ["up", "10", "20", "30"][flaps];
        let st = flown_stall(load, flaps);
        let kcas = st.stall_kcas * (2400.0 / st.mass_lb).sqrt();
        let kias = veh.data.airspeed.indicated(kcas, flap_deg);
        println!(
            "RESULT stall {cg} c.g. flaps {flap_name}: {:.0} lb at {:.2} in, {:.1} KCAS flown, {kcas:.1} KCAS at 2,400 lb, \
             {kias:.1} KIAS, load factor {:.2} at the minimum, warning {:.1} KCAS",
            st.mass_lb, st.cg, st.stall_kcas, st.load_factor, st.warning_kcas
        );
        let name = format!("Stall speed, power off, flaps {flap_name}, {cg} c.g., wings level, 2,400 lb");
        row(&format!("{name}: KCAS"), pub_kcas, kcas, Tol::Abs(3.0), "kt", &src);
        row(&format!("{name}: KIAS"), pub_kias, kias, Tol::Abs(3.0), "kt", &src);
    }
}

// ---- Short-field take-off, figure 5-4 -------------------------------------------------------------------------

/// `c172_validation.rs`'s short-field take-off (flaps 10, full throttle on the brakes, leaned for maximum rpm above
/// 3,000 ft, rotate 2 kt before the lift-off speed, then the 50 ft speed), at a loading and the figure's speeds.
/// Returns ground roll and distance to 50 ft, ft, and the indicated airspeed at lift-off, kt.
fn flown_takeoff(pa_ft: f64, oat_c: f64, load: &str, weight: f64, liftoff: f64, at_50: f64) -> (f64, f64, f64) {
    let scenario = day(pa_ft, oat_c, load);
    let field = field_for(pa_ft, &scenario);
    let mut session = session(&scenario, field, Spawn::Parked);
    let mass = session.snapshot().c172.unwrap().mass / LB;
    assert!((mass - weight).abs() < 5.0, "loading gives {mass} lb, not {weight}");
    let mut u = analog(0.0, 0.0, 0.0, 1.0);
    u.flaps = FlapLever::ALL[1];
    let full = Controls::from_analog([0.0, 0.0, 0.0, 0.0, 0.0, 1.0]).unwrap();
    (u.brake_left, u.brake_right) = (full.brake_left, full.brake_right);
    session.advance(&u, 6 * HZ as u64).unwrap();
    if pa_ft > 3000.0 {
        let mut best = (session.snapshot().c172.unwrap().rpm, u.mixture);
        for step in 1..=12 {
            let mut wire = u.wire();
            let at = NAMES.iter().position(|n| *n == "mixture").unwrap();
            wire[at] = 1000 - step * 40;
            let lean = Controls::parse(wire).unwrap();
            session.advance(&lean, HZ as u64).unwrap();
            let rpm = session.snapshot().c172.unwrap().rpm;
            if rpm > best.0 {
                best = (rpm, lean.mixture);
            }
        }
        u.mixture = best.1;
        session.advance(&u, 2 * HZ as u64).unwrap();
    }
    let none = Controls::from_analog([0.0; 6]).unwrap();
    (u.brake_left, u.brake_right) = (none.brake_left, none.brake_right);
    let start = session.snapshot();
    let (mut lift, mut fifty, mut rotated, mut integral) = (None, None, false, 0.0);
    let dt = 4.0 / 120.0;
    for _ in 0..(90.0 / dt) as usize {
        let s = session.snapshot();
        let ias = s.c172.unwrap().indicated_airspeed;
        let run = s.runway_along - start.runway_along;
        if s.contacts == 0 && lift.is_none() {
            lift = Some((run, ias));
        }
        if s.height_above_runway - start.height_above_runway >= 50.0 * FT {
            fifty = Some(run);
            break;
        }
        // Off the ground early or not, from here on the speed is flown.
        rotated |= ias >= (liftoff - 2.0) * KT || s.contacts == 0;
        let pitch = if !rotated {
            // The nose wheel light and the attitude slightly tail low, as figure 5-4 has it.
            ((0.10 - s.pitch.radians()) * 4.0 - s.body_rate[1] * 0.8 + 0.1).clamp(0.0, 0.1)
        } else if s.contacts > 0 {
            ((0.10 - s.pitch.radians()) * 4.0 - s.body_rate[1] * 0.8 + 0.3).clamp(-1.0, 1.0)
        } else {
            integral += (ias - at_50 * KT) * dt * 0.02;
            let target = (0.10 + (ias - at_50 * KT) * 0.03 + integral).clamp(0.0, 0.25);
            ((target - s.pitch.radians()) * 4.0 - s.body_rate[1] * 0.8 + 0.2).clamp(-1.0, 1.0)
        };
        let (roll, yaw_air) = level(&s);
        let yaw = if s.contacts > 0 {
            let err = (-s.heading.radians() + core::f64::consts::PI).rem_euclid(2.0 * core::f64::consts::PI) - core::f64::consts::PI;
            (err * 2.5 - s.body_rate[2] * 1.5).clamp(-1.0, 1.0)
        } else {
            yaw_air
        };
        u.pitch = analog(pitch, 0.0, 0.0, 0.0).pitch;
        u.roll = analog(0.0, roll, 0.0, 0.0).roll;
        u.yaw = analog(0.0, 0.0, yaw, 0.0).yaw;
        session.advance(&u, 4).unwrap();
    }
    (lift.map_or(f64::NAN, |l| l.0 / FT), fifty.map_or(f64::NAN, |f| f / FT), lift.map_or(f64::NAN, |l| l.1 / KT))
}

/// Part 60 1.b.1: +-61 m (200 ft) or +-5 % of distance, the less restrictive (table A2A's preamble).
fn takeoff_tolerance(published: f64) -> Tol {
    Tol::Abs((0.05 * published).max(200.0))
}

#[test]
fn short_field_takeoff_figure_5_4() {
    // (weight, loading, lift-off KIAS, KIAS at 50 ft, [(PA, [(roll, total) at 0, 20, 40 C]))
    type Cells = [(f64, [Option<(f64, f64)>; 3]); 3];
    let grid: [(f64, &str, f64, f64, Cells); 3] = [
        (
            2400.0,
            GROSS,
            51.0,
            56.0,
            [
                (0.0, [Some((795.0, 1460.0)), Some((925.0, 1685.0)), Some((1065.0, 1945.0))]),
                (4000.0, [Some((1165.0, 2185.0)), Some((1355.0, 2570.0)), Some((1575.0, 3030.0))]),
                (8000.0, [Some((1755.0, 3615.0)), Some((2060.0, 4480.0)), None]),
            ],
        ),
        (
            2200.0,
            "load 340 128 0 0",
            49.0,
            54.0,
            [
                (0.0, [Some((650.0, 1195.0)), Some((750.0, 1375.0)), Some((865.0, 1575.0))]),
                (4000.0, [Some((945.0, 1750.0)), Some((1100.0, 2040.0)), Some((1270.0, 2375.0))]),
                (8000.0, [Some((1410.0, 2760.0)), Some((1650.0, 3305.0)), Some((1925.0, 4005.0))]),
            ],
        ),
        (
            2000.0,
            "load 268 0 0 0",
            46.0,
            51.0,
            [
                (0.0, [Some((525.0, 970.0)), Some((605.0, 1110.0)), Some((695.0, 1265.0))]),
                (4000.0, [Some((755.0, 1400.0)), Some((880.0, 1615.0)), Some((1015.0, 1865.0))]),
                (8000.0, [Some((1125.0, 2125.0)), Some((1310.0, 2500.0)), Some((1520.0, 2950.0))]),
            ],
        ),
    ];
    let src = |what: &str| source("5-4", "5-12, 5-13", &format!("1.b.1 ({what}: +-200 ft or +-5 %, the less restrictive)"));
    for (weight, load, liftoff, at_50, cells) in grid {
        for (pa, temps) in cells {
            for (oat, cell) in [0.0, 20.0, 40.0].into_iter().zip(temps) {
                let Some((roll, total)) = cell else { continue };
                let (g, t, v) = flown_takeoff(pa, oat, load, weight, liftoff, at_50);
                println!(
                    "RESULT take-off {weight:.0} lb {pa:.0} ft {oat:.0} C: ground roll {g:.0} ft, over 50 ft {t:.0} ft, lift-off at {v:.1} KIAS (handbook {liftoff:.0})"
                );
                let at = format!("{} {oat:.0} C, {weight:.0} lb", if pa == 0.0 { "S.L.".to_string() } else { format!("{pa:.0} ft") });
                row(&format!("Short-field take-off ground roll, {at}"), roll, g, takeoff_tolerance(roll), "ft", &src("ground roll"));
                row(
                    &format!("Short-field take-off over 50 ft, {at}"),
                    total,
                    t,
                    takeoff_tolerance(total),
                    "ft",
                    &src("applied to the total distance, which has no table A2A test of its own"),
                );
            }
        }
    }
}

// ---- Climb, figures 5-5 and 5-6 -------------------------------------------------------------------------------

/// Rate of climb (ft/min of pressure altitude) at `kias`, full throttle, leaned for best power above 3,000 ft, through
/// pressure altitude `pa_ft` on a day `oat_c` there, at 2,400 lb.
fn climb_rate(pa_ft: f64, oat_c: f64, kias: f64) -> f64 {
    let scenario = day(pa_ft, oat_c, GROSS);
    // Start 450 ft below, so the measured window (the last half of 60 s) is centred near `pa_ft`.
    let mut s = airborne_at(pa_ft - 450.0, &scenario, tas_for(kias, pa_ft, oat_c));
    let m = if pa_ft > 3000.0 { best_power_mixture(&s) } else { 1.0 };
    let dt = 4.0 / 120.0;
    let mut hold = SpeedHold::new(&s.snapshot());
    let steps = (60.0 / dt) as usize;
    let mut from = None;
    for i in 0..steps {
        let x = s.snapshot();
        if i == steps / 2 {
            from = Some(x.pressure_altitude);
        }
        let pitch = hold.pitch(&x, kias, dt);
        let (roll, yaw) = level(&x);
        s.advance(&cockpit(pitch, roll, yaw, 1.0, m, 2), 4).unwrap();
    }
    (s.snapshot().pressure_altitude - from.unwrap()) / FT / (30.0 / 60.0)
}

#[test]
fn maximum_rate_of_climb_figure_5_5() {
    // (PA ft, KIAS, ft/min at -20, 0, 20, 40 C)
    let table: [(f64, f64, [Option<f64>; 4]); 7] = [
        (0.0, 76.0, [Some(805.0), Some(745.0), Some(685.0), Some(625.0)]),
        (2000.0, 75.0, [Some(695.0), Some(640.0), Some(580.0), Some(525.0)]),
        (4000.0, 74.0, [Some(590.0), Some(535.0), Some(480.0), Some(420.0)]),
        (6000.0, 73.0, [Some(485.0), Some(430.0), Some(375.0), Some(320.0)]),
        (8000.0, 72.0, [Some(380.0), Some(330.0), Some(275.0), Some(220.0)]),
        (10000.0, 71.0, [Some(275.0), Some(225.0), Some(175.0), None]),
        (12000.0, 70.0, [Some(175.0), Some(125.0), None, None]),
    ];
    let src = source("5-5", "5-14", "1.c.1 (+-100 ft/min or +-5 %, the less restrictive)");
    for (pa, kias, cells) in table {
        // The even rows of the figure: sea level, 4,000, 8,000 and 12,000 ft (each cell is a minute of flight).
        if pa as i64 % 4000 != 0 {
            continue;
        }
        for (oat, cell) in [-20.0, 0.0, 20.0, 40.0].into_iter().zip(cells) {
            let Some(published) = cell else { continue };
            let got = climb_rate(pa, oat, kias);
            let at = if pa == 0.0 { "S.L.".to_string() } else { format!("{pa:.0} ft") };
            row(
                &format!("Maximum rate of climb, {at} {oat:.0} C, {kias:.0} KIAS, 2,400 lb"),
                published,
                got,
                Tol::Abs(100.0),
                "ft/min",
                &src,
            );
        }
    }
}

#[test]
fn time_fuel_and_distance_to_climb_figure_5_6() {
    // Standard day, 2,400 lb, from sea level: full throttle at the figure's speeds (76 KIAS at sea level, 1 kt less
    // per 2,000 ft), leaned for best power above 3,000 ft (and again every 2,000 ft).
    // (PA ft, min, gal, nm) from sea level.
    let table = [
        (2000.0, 3.0, 0.6, 4.0),
        (4000.0, 7.0, 1.4, 9.0),
        (6000.0, 11.0, 2.2, 14.0),
        (8000.0, 17.0, 3.1, 22.0),
        (10000.0, 24.0, 4.2, 32.0),
        (12000.0, 35.0, 5.8, 47.0),
    ];
    let scenario = day(0.0, 15.0, GROSS);
    // Begin 400 ft below sea level so the climb is settled at 76 KIAS when the clock starts at sea level.
    let mut s = airborne_at(-400.0, &scenario, 76.0 * KT);
    let dt = 4.0 / 120.0;
    let mut hold = SpeedHold::new(&s.snapshot());
    let fuel = |x: &Snapshot| x.c172.unwrap().fuel.iter().sum::<f64>();
    let mut start: Option<Snapshot> = None;
    let (mut t, mut run, mut m, mut next_lean) = (0.0_f64, 0.0, 1.0, 3000.0);
    let mut reached: Vec<(f64, f64, f64, f64)> = Vec::new();
    // At most 45 minutes from sea level.
    let mut flown = 0.0;
    while t < 45.0 * 60.0 && flown < 50.0 * 60.0 && reached.len() < table.len() {
        flown += dt;
        let x = s.snapshot();
        let pa = x.pressure_altitude / FT;
        if pa >= 0.0 && start.is_none() {
            start = Some(x);
        }
        match start {
            Some(start) if pa >= table[reached.len()].0 => {
                let gal = (fuel(&start) - fuel(&x)) / simcore::c172::mass::GALLON_KG;
                reached.push((table[reached.len()].0, t / 60.0, gal, run / 1852.0));
            }
            _ => {}
        }
        if pa > next_lean {
            m = best_power_mixture(&s);
            next_lean += 2000.0;
        }
        let kias = 76.0 - pa.max(0.0) / 2000.0;
        let p = hold.pitch(&x, kias, dt);
        let (roll, yaw) = level(&x);
        s.advance(&cockpit(p, roll, yaw, 1.0, m, 2), 4).unwrap();
        if start.is_some() {
            t += dt;
            // Distance is along the path flown (the pilot holds the wings level, not a heading).
            run += x.ground_speed * dt;
        }
    }
    let src = |what: &str| {
        format!(
            "{POH} fig. 5-6, p. 5-15 ({IMAGES}); no {A2A} test for {what} to climb: tolerance CHOSEN, 10 % \
             (the figure's cells are rounded to 1 min, 0.1 gal, 1 nm)"
        )
    };
    for (i, (pa, min, gal, nm)) in table.into_iter().enumerate() {
        let got = reached.get(i).copied().unwrap_or((pa, f64::NAN, f64::NAN, f64::NAN));
        println!("RESULT climb to {pa:.0} ft: {:.1} min {:.2} gal {:.1} nm", got.1, got.2, got.3);
        // The 2,000 ft rows are too coarse for 10 % (3 min, 0.6 gal, 4 nm): judged from 4,000 ft up.
        if pa < 4000.0 {
            continue;
        }
        let to = format!("S.L. to {pa:.0} ft standard, 2,400 lb");
        row(&format!("Time to climb, {to}"), min, got.1, Tol::Rel(10.0), "min", &src("time"));
        row(&format!("Fuel to climb, {to}"), gal, got.2, Tol::Rel(10.0), "gal", &src("fuel"));
        row(&format!("Distance to climb, {to}"), nm, got.3, Tol::Rel(10.0), "nm", &src("distance"));
    }
}

// ---- Cruise, figure 5-7 ---------------------------------------------------------------------------------------

/// The mixture lever 50 F rich of peak EGT at this rpm, throttle and air (the handbook's "recommended lean", fig.
/// 4-4, p. 4-17), from the engine's steady EGT. Falls back to full rich if the EGT never falls 50 F rich of peak.
fn recommended_lean(rpm: f64, throttle: f64, intake: &Intake) -> f64 {
    let veh = vehicle();
    let levers: Vec<f64> = (0..=140).map(|k| 1.0 - k as f64 * 0.005).collect();
    let egt: Vec<f64> =
        levers.iter().map(|&m| veh.data.engine.evaluate(rpm / RPM, &cockpit(0.0, 0.0, 0.0, throttle, m, 2), intake).egt).collect();
    let peak = (0..egt.len()).fold(0, |b, i| if egt[i] > egt[b] { i } else { b });
    // Richer is a smaller index (a larger lever).
    (0..=peak).rev().find(|&i| egt[i] <= egt[peak] - 50.0 / 1.8).map_or(1.0, |i| levers[i])
}

struct Cruise {
    ktas: f64,
    gph: f64,
    percent: f64,
    rpm: f64,
}

/// Level at pressure altitude `pa_ft`, ISA + `dev`, 2,400 lb: the throttle sets `rpm`, the mixture is leaned to the
/// recommended lean (re-leaned every 10 s), the elevator holds the pressure altitude. Means over the last 60 s of 180.
fn flown_cruise(pa_ft: f64, rpm: f64, dev: f64, ktas: f64) -> Cruise {
    let veh = vehicle();
    let scenario = Scenario::parse(&format!("day 1013.25 {dev}\n{GROSS}")).unwrap();
    let mut s = airborne_at(pa_ft, &scenario, ktas * KT);
    let target = s.snapshot().pressure_altitude;
    let dt = 4.0 / 120.0;
    let (mut integral, mut throttle, mut mixture) = (0.1, 0.7_f64, 1.0);
    let (mut tas, mut flow, mut power, mut turning, mut n) = (0.0, 0.0, 0.0, 0.0, 0);
    let steps = (180.0 / dt) as usize;
    for i in 0..steps {
        let x = s.snapshot();
        let r = x.c172.unwrap();
        let rho = x.static_pressure / (287.052_87 * x.outside_air_temperature);
        let intake = Intake {
            pressure: x.static_pressure,
            temperature: x.outside_air_temperature,
            qbar: 0.5 * rho * x.true_airspeed.powi(2),
            fuel: true,
            failed: false,
            ice: 0.0,
            condition: Condition::NORMAL,
        };
        if i % (10.0 / dt) as usize == 0 && i > 0 {
            mixture = recommended_lean(r.rpm, throttle, &intake);
        }
        throttle = (throttle + (rpm - r.rpm) * dt * 0.0003).clamp(0.0, 1.0);
        let err = target - x.pressure_altitude;
        integral = (integral + err * dt * 0.0004).clamp(-1.0, 1.0);
        let pitch = (err * 0.004 - x.vertical_speed * 0.05 + integral - x.body_rate[1] * 0.5).clamp(-1.0, 1.0);
        let (roll, yaw) = level(&x);
        let u = cockpit(pitch, roll, yaw, throttle, mixture, 2);
        s.advance(&u, 4).unwrap();
        if i > steps * 2 / 3 {
            tas += x.true_airspeed / KT;
            flow += r.fuel_flow * 3600.0 / simcore::c172::mass::GALLON_KG;
            power += veh.data.engine.evaluate(r.rpm / RPM, &u, &intake).brake_power / 745.7 / 160.0 * 100.0;
            turning += r.rpm;
            n += 1;
        }
    }
    let n = n as f64;
    Cruise { ktas: tas / n, gph: flow / n, percent: power / n, rpm: turning / n }
}

#[test]
fn cruise_performance_figure_5_7() {
    // (PA ft, rpm, ISA deviation C, %BHP, KTAS, gal/h): the standard column at each altitude's highest rpm (the full
    // throttle rows above 4,000 ft) and at 2,400 rpm from 2,000 to 8,000 ft, 2,500 rpm at 8,000 ft, and the 20 C
    // above and below columns at 2,400 rpm at 4,000 and 8,000 ft (13 of the figure's cells: each is 3 minutes of
    // flight, and the suite runs single-threaded).
    let cells = [
        (2000.0, 2500.0, 0.0, 76.0, 114.0, 8.5),
        (2000.0, 2400.0, 0.0, 69.0, 109.0, 7.7),
        (4000.0, 2400.0, 0.0, 65.0, 108.0, 7.3),
        (4000.0, 2400.0, -20.0, 69.0, 109.0, 7.8),
        (4000.0, 2400.0, 20.0, 62.0, 107.0, 7.0),
        (6000.0, 2600.0, 0.0, 77.0, 119.0, 8.6),
        (8000.0, 2650.0, 0.0, 77.0, 121.0, 8.6),
        (8000.0, 2500.0, 0.0, 66.0, 112.0, 7.4),
        (8000.0, 2400.0, 0.0, 60.0, 106.0, 6.7),
        (8000.0, 2400.0, -20.0, 63.0, 108.0, 7.1),
        (8000.0, 2400.0, 20.0, 58.0, 104.0, 6.5),
        (10000.0, 2600.0, 0.0, 70.0, 117.0, 7.8),
        (12000.0, 2550.0, 0.0, 64.0, 112.0, 7.1),
    ];
    let src = |what: &str| source("5-7", "5-16", what);
    for (pa, rpm, dev, percent, ktas, gph) in cells {
        let c = flown_cruise(pa, rpm, dev, ktas);
        println!(
            "RESULT cruise {pa:.0} ft {rpm:.0} rpm ISA{dev:+.0}: {:.1} KTAS, {:.2} gal/h, {:.1} %, {:.0} rpm",
            c.ktas, c.gph, c.percent, c.rpm
        );
        let temp = match dev as i64 {
            0 => "standard".to_string(),
            d => format!("ISA{d:+}"),
        };
        let at = format!("{pa:.0} ft {rpm:.0} rpm {temp}, recommended lean, 2,400 lb");
        row(
            &format!("Cruise {at}: KTAS"),
            ktas,
            c.ktas,
            Tol::Rel(1.5),
            "kt",
            &src("1.d.3 has no speed tolerance: 1.5 %, as c172_power.rs holds the 66 % cruise"),
        );
        row(&format!("Cruise {at}: fuel flow"), gph, c.gph, Tol::Rel(5.0), "gal/h", &src("1.d.3 (fuel flow +-5 %)"));
        row(
            &format!("Cruise {at}: % power"),
            percent,
            c.percent,
            Tol::Rel(5.0),
            "%",
            &src("1.d.3 (torque +-5 %; at the cell's rpm power is torque)"),
        );
    }
}

// ---- Short-field landing, figure 5-10 -------------------------------------------------------------------------

/// C172P manual pp. 4-20–21 and fig. 5-10. Fly the same technique in every atmosphere.
/// The flare height, control gains and actuator timing below are pilot choices, not POH data.
/// Only the caller knows the published distances. Record both measurements from this one flight.
fn flown_short_landing(pa_ft: f64, oat_c: f64, roll_item: &str, total_item: &str) -> (f64, f64) {
    use simcore::c172::systems::Wheel;
    const SCREEN: f64 = 50.0 * FT;
    const FLARE: f64 = 7.5;
    let scenario = day(pa_ft, oat_c, GROSS);
    let field = field_for(pa_ft, &scenario);
    let speed = tas_for(61.0, pa_ft, oat_c);
    let mut session = session(&scenario, field, Spawn::airborne(122.0, speed).unwrap());
    let name = format!("c172-short-field-landing-{pa_ft:.0}ft-{oat_c:.0}c");
    let mut tape = Tape::c172_level(&name, field, KFFA, 0.0, Some((122.0, speed)), &scenario);
    let mut u = analog(0.0, 0.0, 0.0, 0.25);
    u.flaps = FlapLever::ALL[3];
    let dt = 4.0 / 120.0;
    let (mut t, mut integral, mut braking) = (0.0_f64, 0.0_f64, 0.0_f64);
    let mut nose_down = false;
    let (mut yaw_integral, mut track_integral, mut held_elevator) = (0.0_f64, 0.0_f64, 0.0_f64);
    let (mut flare_sink, mut settling) = (None, false);
    let mut fifty = None;
    let mut previous = None;
    let mut last_cas = session.snapshot().c172.unwrap().calibrated_airspeed;
    while t < 200.0 {
        let s = session.snapshot();
        let r = s.c172.unwrap();
        let ias = r.indicated_airspeed;
        let ground = s.contacts > 0;
        let agl = s.agl - 1.12;
        if fifty.is_none() && agl <= SCREEN {
            assert!((ias / KT - 61.0).abs() <= 1.0 && r.flaps.iter().all(|&f| f >= 29.9), "{name}: approach not established");
            // At 30 Hz one control interval spans up to four feet along the runway.
            // Interpolate the crossing and retain both ticks so the replay can measure it too.
            let (h, along, tick): (f64, f64, u64) = previous.expect("approach started below screen height");
            let fraction = (h - SCREEN) / (h - agl);
            let crossing = along + (s.runway_along - along) * fraction;
            fifty = Some((crossing, tick, Tape::tick(&session), fraction));
        } else if fifty.is_none() {
            previous = Some((agl, s.runway_along, Tape::tick(&session)));
        }
        let across = s.runway_across;
        let drift = s.ground_speed * s.ground_track.sin();
        let heading_error = ((s.heading.radians() + core::f64::consts::PI).rem_euclid(core::f64::consts::TAU)) - core::f64::consts::PI;
        if !ground {
            yaw_integral += heading_error * dt;
            track_integral += (across * 0.02 + drift * 0.1) * dt;
        }
        let bank_target = (-across * 0.03 - drift * 0.2 - track_integral * 0.3).clamp(-0.35, 0.35);
        let roll = if ground {
            (-s.roll.radians() * 2.0 - s.body_rate[0] * 0.5).clamp(-1.0, 1.0)
        } else {
            ((bank_target - s.roll.radians()) * 2.5 - s.body_rate[0] * 0.6).clamp(-1.0, 1.0)
        };
        let yaw = if ground {
            (-heading_error * 3.0 - across * 0.05 - s.body_rate[2] * 1.0).clamp(-1.0, 1.0)
        } else {
            (-heading_error * 6.0 - yaw_integral * 2.0 - s.body_rate[2] * 1.5).clamp(-1.0, 1.0)
        };
        nose_down |= s.contacts == 3;
        let (pitch, throttle) = if nose_down {
            // Pull back progressively. At touchdown speed an abrupt full pull can raise the nose
            // to the tail skid. Guard pitch and pitch rate until the elevator loses authority.
            let guard = (9.0_f64.to_radians() - s.pitch.radians()) * 4.0 - s.body_rate[1] * 1.5;
            let slow = ((25.0 - ias / KT) / 10.0).clamp(0.0, 1.0);
            ((guard + slow).clamp(-1.0, 1.0), 0.0)
        } else if ground {
            (((0.10 - s.pitch.radians()) * 2.0 - s.body_rate[1] * 0.8 + held_elevator * 0.5).clamp(-1.0, 1.0), 0.0)
        } else if agl > FLARE && flare_sink.is_none() {
            let target = 61.0 * KT;
            integral += (ias - target) * dt * 0.03;
            let trend = (r.calibrated_airspeed - last_cas) / dt;
            let p = ((ias - target) * 0.06 + integral + trend * 0.4 - s.body_rate[1] * 0.5 + 0.15).clamp(-1.0, 1.0);
            // Over the obstacle, close the throttle and hold 61 KIAS down to the flare.
            let th = match fifty {
                Some(_) => 0.0,
                None => (0.25 + (-1.8 - s.vertical_speed) * 0.08).clamp(0.0, 1.0),
            };
            held_elevator = p;
            (p, th)
        } else {
            // Arrest the actual descent. A fixed pitch schedule left the hotter, faster
            // approaches descending much faster at the wheels than those at sea level.
            let sink = *flare_sink.get_or_insert((-s.vertical_speed).max(1.0));
            // The nose wheel hangs level with the main ones at 4.3 degrees nose up: level off just over the runway, hold
            // off until past that, then let it settle.
            settling |= s.pitch.degrees() >= 5.5;
            let target = if settling {
                0.35 + (sink - 0.35) * (agl / FLARE).clamp(0.0, 1.0)
            } else {
                sink * ((agl - 0.4) / (FLARE - 0.4)).clamp(-0.05, 1.0)
            };
            let err = -s.vertical_speed - target;
            held_elevator = (held_elevator + err * 0.16 * dt).clamp(-1.0, 1.0);
            ((held_elevator + err * 0.20 - s.body_rate[1] * 0.75).clamp(-1.0, 1.0), 0.0)
        };
        last_cas = r.calibrated_airspeed;
        if ground {
            assert_eq!(u.throttle.get(), 0.0, "{name}: touchdown under power");
            u.flaps = FlapLever::Up;
            braking = (braking + dt / 0.3).min(1.0);
        } else {
            braking = 0.0;
        }
        u = Controls { flaps: u.flaps, ..Controls::from_analog([pitch, roll, yaw, 0.0, throttle, braking]).unwrap() };
        tape.advance(&mut session, &u, 4);
        t += dt;
        if (ground && s.ground_speed < 0.5) || !matches!(s.status, simcore::sim::Status::Flying) {
            break;
        }
    }
    let end = session.snapshot();
    let (along, before, after, fraction) = fifty.expect("did not cross 50 ft");
    let td = end.touchdown.expect("no touchdown");
    // The distances are measurements. A strike, nose-first arrival or incomplete stop invalidates the trial.
    println!(
        "touchdown {name}: pitch {:.1} deg, sink {:.2} m/s, {:.1} kt over the ground",
        td.pitch.to_degrees(),
        td.sink_rate,
        td.ground_speed / KT
    );
    assert!(matches!(td.first, Wheel::Left | Wheel::Right) && end.c172.unwrap().strikes == 0, "{name}: invalid touchdown {td:?}");
    assert!(
        nose_down && end.contacts == 3 && end.ground_speed < 0.5 && matches!(end.status, simcore::sim::Status::Flying),
        "{name}: failed to stop"
    );
    assert!(td.sink_rate < 400.0 * FT / 60.0, "{name}: exceeds the normal landing sink limit");
    let roll = (end.runway_along - td.along) / FT;
    let total = (end.runway_along - along) / FT;
    let tick = Tape::tick(&session);
    let stop = || Term { field: "runway_along", tick, mul: 1.0, div: FT };
    tape.finish(&session);
    tape.reading(roll_item, roll, "sum", &[stop(), Term { field: "touchdown_along", tick, mul: -1.0, div: FT }]);
    tape.reading(
        total_item,
        total,
        "sum",
        &[
            stop(),
            Term { field: "runway_along", tick: before, mul: fraction - 1.0, div: FT },
            Term { field: "runway_along", tick: after, mul: -fraction, div: FT },
        ],
    );
    tape.save();
    (roll, total)
}

/// Part 60 1.e.1 (stopping, dry runway, wheel brakes): to 1,220 m, the smaller of +-61 m (200 ft) or +-10 %.
fn stopping_tolerance(published: f64) -> Tol {
    Tol::Abs((0.10 * published).min(200.0))
}

#[test]
fn short_field_landing_figure_5_10() {
    let table: [(f64, [(f64, f64); 3]); 3] = [
        (0.0, [(510.0, 1235.0), (550.0, 1295.0), (585.0, 1350.0)]),
        (4000.0, [(595.0, 1365.0), (635.0, 1430.0), (680.0, 1500.0)]),
        (8000.0, [(690.0, 1515.0), (740.0, 1595.0), (790.0, 1675.0)]),
    ];
    let src = |what: &str| {
        format!(
            "{POH} short-field landing distance (fig. 5-10 by its place in the section), p. 5-23 ({IMAGES}); {A2A} \
             1.e.1 ({what})"
        )
    };
    for (pa, cells) in table {
        for (oat, (roll, total)) in [0.0, 20.0, 40.0].into_iter().zip(cells) {
            let at = format!("{} {oat:.0} C, 2,400 lb", if pa == 0.0 { "S.L.".to_string() } else { format!("{pa:.0} ft") });
            let roll_item = format!("Short-field landing, roll from touchdown, {at}");
            let total_item = format!("Short-field landing distance from 50 ft, {at}");
            let (g, d) = flown_short_landing(pa, oat, &roll_item, &total_item);
            println!("RESULT landing {pa:.0} ft {oat:.0} C: roll {g:.0} ft, from 50 ft {d:.0} ft");
            row(&roll_item, roll, g, stopping_tolerance(roll), "ft", &src("smaller of +-200 ft or +-10 %"));
            row(
                &total_item,
                total,
                d,
                stopping_tolerance(total),
                "ft",
                &src("applied to the distance from 50 ft, which has no table A2A test of its own"),
            );
        }
    }
}

// ---- Airspeed calibration, figure 5-1; glide, figure 3-1 ------------------------------------------------------

#[test]
fn airspeed_calibration_figure_5_1() {
    // The model's tables (core/data/c172/airspeed.txt) were written from memory; this checks them against the page.
    let veh = vehicle();
    type Cells<'a> = &'a [(f64, f64)];
    let fig: [(f64, usize, Cells); 3] = [
        (
            0.0,
            0,
            &[
                (50.0, 56.0),
                (60.0, 62.0),
                (70.0, 70.0),
                (80.0, 79.0),
                (90.0, 89.0),
                (100.0, 98.0),
                (110.0, 107.0),
                (120.0, 117.0),
                (130.0, 126.0),
                (140.0, 135.0),
                (150.0, 145.0),
                (160.0, 154.0),
            ],
        ),
        (10.0, 1, &[(40.0, 49.0), (50.0, 55.0), (60.0, 62.0), (70.0, 70.0), (80.0, 79.0), (90.0, 89.0), (100.0, 98.0), (110.0, 108.0)]),
        (30.0, 2, &[(40.0, 47.0), (50.0, 53.0), (60.0, 61.0), (70.0, 70.0), (80.0, 80.0), (85.0, 84.0)]),
    ];
    let src = format!(
        "{POH} fig. 5-1, p. 5-8 ({IMAGES}), normal static source; no {A2A} test for the airspeed calibration: \
         tolerance CHOSEN, 1 kt (the figure's resolution)"
    );
    for (flaps, i, cells) in fig {
        let table = &veh.data.airspeed.tables[i].1;
        for &(kias, kcas) in cells {
            row(
                &format!(
                    "Airspeed calibration, flaps {}, {kias:.0} KIAS: KCAS",
                    if flaps == 0.0 { "up".to_string() } else { format!("{flaps:.0}") }
                ),
                kcas,
                table.linear(kias),
                Tol::Abs(1.0),
                "kt",
                &src,
            );
        }
    }
}

#[test]
fn maximum_glide_figure_3_1() {
    // Figure 3-1: 65 KIAS, propeller windmilling, flaps up, zero wind; the line runs from 0 to 12,000 ft over 18 nm
    // (1.5 nm per 1,000 ft): 18 x 6,076 / 12,000 = 9.11. Flown as `c172_validation.rs` flies it, 4,000 ft standard,
    // engine failed, the elevator holding 65 KIAS; the ratio is ground speed over rate of descent.
    let scenario = Scenario::parse(&format!("fail engine\n{GROSS}")).unwrap();
    let mut s = airborne_at(4000.0, &scenario, tas_for(65.0, 4000.0, 7.0));
    let dt = 4.0 / 120.0;
    let mut hold = SpeedHold::new(&s.snapshot());
    let (mut sink, mut ground, mut n) = (0.0, 0.0, 0);
    let steps = (75.0 / dt) as usize;
    for i in 0..steps {
        let x = s.snapshot();
        let p = hold.pitch(&x, 65.0, dt);
        let (roll, yaw) = level(&x);
        s.advance(&cockpit(p, roll, yaw, 0.0, 0.0, 2), 4).unwrap();
        if i > steps / 3 {
            sink -= x.vertical_speed;
            ground += x.ground_speed;
            n += 1;
        }
    }
    let r = s.snapshot().c172.unwrap();
    println!("RESULT glide 65 KIAS windmilling: {:.2}:1 at {:.0} rpm, {:.0} ft/min", ground / sink, r.rpm, sink / n as f64 / FT * 60.0);
    row(
        "Glide ratio, 65 KIAS, propeller windmilling, flaps up, 2,400 lb",
        9.11,
        ground / sink,
        Tol::Rel(5.0),
        ":1",
        &format!(
            "{POH} fig. 3-1, p. 3-11 ({IMAGES}): 1.5 nm per 1,000 ft; {A2A} 1.d.4 (idle descent, +-5 % of the rate of \
             descent at the held speed, the stricter of its two)"
        ),
    );
}
