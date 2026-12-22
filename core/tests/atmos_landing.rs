//! Landings in the day's air (`wx` lines): a steady crosswind, a gusty crosswind in turbulence over three seeds, and a
//! microburst on short final. The pilot is the wing-low landing of c172_validation.rs (`flown_landing`), copied so
//! the scenario can carry `wx` lines.
#![allow(clippy::disallowed_methods)] // tests compare, they do not need bit-portability
mod common;
use common::*;
use simcore::atmos::parse_scenario;
use simcore::c172::scenario::Scenario;
use simcore::env::Env;
use simcore::num::Angle;
use simcore::session::Session;
use simcore::snapshot::Provenance;
use simcore::terrain::Terrain;
use simcore::world::Spawn;

fn row(item: &str, published: f64, modelled: f64, tol: f64, unit: &str, source: &str) -> bool {
    let pass = (modelled - published).abs() <= tol;
    println!(
        "| {item} | {published:.2} {unit} | {modelled:.2} {unit} | {tol:.2} {unit} | {} | {source} |",
        if pass { "PASS" } else { "**MISS**" }
    );
    pass
}

struct Landing {
    touchdown: Option<simcore::snapshot::TouchdownTerms>,
    status: simcore::sim::Status,
    strikes: u32,
    /// Largest |F-factor| met on the way down (Bowles 1990: F = (dWx/dt)/g - w/V, wind along the path and its
    /// vertical part, from Env at the aircraft), and the lowest IAS below 300 ft, kt.
    f_peak: f64,
    ias_min: f64,
}

fn session(scenario: &Scenario, height: f64, speed: f64) -> Session {
    let (_, anchor) = kffa();
    let how = Spawn::airborne(height, speed).unwrap();
    Session::c172(Terrain::Level { elevation: 3.54 }, anchor.at, Angle::from_degrees(0.0), how, scenario, HZ, Provenance::Integrated)
        .unwrap()
}

/// c172_validation.rs `flown_landing`, flaps 30, braking 0.8, with the F-factor and the IAS recorded.
fn flown_landing(scenario: &Scenario, into_wind: f64, approach_kt: f64) -> Landing {
    let mut session = session(scenario, 61.0, 65.0 * KT);
    let start = session.snapshot();
    let mut u = analog(0.0, 0.0, 0.0, 0.25);
    u.flaps = simcore::controls::FlapLever::ALL[3];
    let dt = 4.0 / 120.0;
    let (mut t, mut integral, mut stop_from) = (0.0_f64, 0.0_f64, None::<f64>);
    let (mut yaw_integral, mut track_integral, mut held_elevator) = (0.0_f64, 0.0_f64, 0.0_f64);
    let mut flare_from: Option<f64> = None;
    let mut last_cas = start.c172.unwrap().calibrated_airspeed;
    let (mut f_peak, mut ias_min) = (0.0_f64, f64::INFINITY);
    let mut history: Vec<(f64, f64, f64, f64)> = Vec::new();
    while t < 150.0 {
        let s = session.snapshot();
        let r = s.c172.unwrap();
        let ias = r.indicated_airspeed;
        let ground = s.contacts > 0;
        let agl = s.agl - 1.12;
        // The air the aircraft is in: along-track and vertical wind, for the F-factor.
        {
            let (_, earth, st, _) = session.c172_parts().unwrap();
            let time = simcore::time::Time::at(st.tick(), session.dt(), 0.0);
            let local = earth.locate(time, st.body.motion.pos);
            let w = local.ned.inverse().apply(earth.wind(time, st.body.motion.pos));
            let along = w.x * s.ground_track.cos() + w.y * s.ground_track.sin();
            // F averaged over the last 500 m of path (the FAA's alerting F is averaged over about 1 km; the approach
            // here is about 1 km long): (change of tailwind / time) / g + mean downdraft / V. F > 0 costs energy.
            if !ground && s.true_airspeed > 10.0 {
                let travelled = history.last().map_or(0.0, |h: &(f64, f64, f64, f64)| h.0) + s.ground_speed * dt;
                history.push((travelled, t, along, w.z / s.true_airspeed));
                if let Some(k) = history.iter().rposition(|h| travelled - h.0 >= 500.0) {
                    let (_, t0, a0, _) = history[k];
                    let n = (history.len() - k) as f64;
                    let mean_w = history[k..].iter().map(|h| h.3).sum::<f64>() / n;
                    f_peak = f_peak.max((along - a0) / (t - t0) / 9.80665 + mean_w);
                }
            }
        }
        if std::env::var("ATMOS_TRACE").is_ok() && (t * 30.0).round() as i64 % 15 == 0 {
            println!(
                "trace t {t:.1} along {:.0} agl {agl:.1} vs {:.2} ias {:.1} pitch {:.1} roll {:.1} ground {ground}",
                s.runway_along,
                s.vertical_speed,
                ias / KT,
                s.pitch.degrees(),
                s.roll.degrees()
            );
        }
        if !ground && agl < 300.0 * FT {
            ias_min = ias_min.min(ias / KT);
        }
        let across = s.runway_across;
        let drift = s.ground_speed * (s.ground_track - 0.0).sin();
        let heading_error = ((s.heading.radians() + core::f64::consts::PI).rem_euclid(core::f64::consts::TAU)) - core::f64::consts::PI;
        if !ground {
            yaw_integral += heading_error * dt;
            track_integral += (across * 0.02 + drift * 0.1) * dt;
        }
        let bank_target = (-across * 0.03 - drift * 0.25 - track_integral * 0.3).clamp(-0.35, 0.35);
        let roll = if ground {
            (-s.roll.radians() * 2.0 - s.body_rate[0] * 0.5 + into_wind * (1.0 - ias / (60.0 * KT)).clamp(0.3, 1.0)).clamp(-1.0, 1.0)
        } else {
            ((bank_target - s.roll.radians()) * 2.5 - s.body_rate[0] * 0.6).clamp(-1.0, 1.0)
        };
        let yaw = if ground {
            (-heading_error * 3.0 - across * 0.05 - s.body_rate[2] * 1.0).clamp(-1.0, 1.0)
        } else {
            // Dampen yaw through the flare without winding up the rudder against a sustained slip.
            (-heading_error * 6.0 - yaw_integral * 0.5 - s.body_rate[2] * 2.5).clamp(-1.0, 1.0)
        };
        let (pitch, throttle) = if ground {
            (((0.02 - s.pitch.radians()) * 2.0 - s.body_rate[1] * 0.8 + held_elevator * 0.5).clamp(-1.0, 1.0), 0.0)
        } else if agl > 7.0 && flare_from.is_none() {
            let target = approach_kt * KT;
            integral += (ias - target) * dt * 0.03;
            let trend = (r.calibrated_airspeed - last_cas) / dt;
            // Airspeed by elevator, within an attitude a pilot flies near the ground (-6 to +7 deg): a gust is not chased
            // into a dive.
            let limit = (-0.105 - s.pitch.radians()).max(0.0) * 6.0 - (s.pitch.radians() - 0.12).max(0.0) * 6.0;
            let p = ((ias - target) * 0.06 + integral + trend * 0.4 - s.body_rate[1] * 0.5 + 0.15 + limit).clamp(-1.0, 1.0);
            let th = (0.25 + (-1.8 - s.vertical_speed) * 0.08).clamp(0.0, 1.0);
            held_elevator = p;
            (p, th)
        } else {
            // Flare by sink rate (a pilot's eye on the closing rate, not a fixed attitude schedule): the sink eases
            // from about 2 m/s at 7 m to 0.3 m/s at the wheels; the nose rises to stop the sink, never above 12 deg;
            // the power is off and comes in only to arrest a sink twice the target (a gust's loss).
            flare_from.get_or_insert(s.pitch.radians());
            let sink_target = -(0.3 + 0.25 * agl.max(0.0));
            let err = s.vertical_speed - sink_target;
            let pitch_target = (s.pitch.radians() - err * 0.06).clamp(-0.02, 0.21);
            held_elevator = (held_elevator + (pitch_target - s.pitch.radians()) * 1.5 * dt).clamp(-1.0, 1.0);
            let p = (held_elevator + (pitch_target - s.pitch.radians()) * 2.5 - s.body_rate[1] * 0.8).clamp(-1.0, 1.0);
            let th = if s.vertical_speed < 2.0 * sink_target { 0.4 } else { 0.0 };
            (p, th)
        };
        last_cas = r.calibrated_airspeed;
        if ground && stop_from.is_none() {
            stop_from = Some(t);
        }
        let braking = if ground && stop_from.is_some_and(|f| t - f > 1.0) { 0.8 } else { 0.0 };
        u.pitch = analog(pitch, 0.0, 0.0, 0.0).pitch;
        u.roll = analog(0.0, roll, 0.0, 0.0).roll;
        u.yaw = analog(0.0, 0.0, yaw, 0.0).yaw;
        u.throttle = analog(0.0, 0.0, 0.0, throttle).throttle;
        let b = simcore::controls::Controls::from_analog([0.0, 0.0, 0.0, 0.0, 0.0, braking]).unwrap();
        (u.brake_left, u.brake_right) = (b.brake_left, b.brake_right);
        session.advance(&u, 4).unwrap();
        t += dt;
        if (ground && s.ground_speed < 0.5) || !matches!(s.status, simcore::sim::Status::Flying) {
            break;
        }
    }
    let end = session.snapshot();
    Landing { touchdown: end.touchdown, status: end.status, strikes: end.c172.unwrap().strikes, f_peak, ias_min }
}

const FIELD: &str = "load 340 0 0 0\nwx station 4 1013.2 15.0 5.0 90 15\nwx level 300 13.0 4.0 90 18\nwx level 1500 5.0 -5.0 100 22";

fn normal(name: &str, l: &Landing) -> bool {
    let src = "AFH ch. 9; criteria CHOSEN as c172_validation.rs (a normal arrival)";
    let Some(td) = l.touchdown else {
        println!("{name}: no touchdown, status {:?}", l.status);
        return false;
    };
    println!(
        "{name}: status {:?} strikes {} sink {:.0} ft/min across {:.2} m crab {:.1} deg drift {:.2} m/s; IAS min {:.1} kt; F peak {:.3}",
        l.status,
        l.strikes,
        td.sink_rate / FT * 60.0,
        td.across,
        td.crab.to_degrees(),
        td.drift,
        l.ias_min,
        l.f_peak
    );
    let mut ok = matches!(l.status, simcore::sim::Status::Flying) && l.strikes == 0;
    ok &= row(&format!("{name}: sink rate at touchdown under 400 ft/min"), 0.0, td.sink_rate / FT * 60.0, 400.0, "ft/min", src);
    ok &= row(&format!("{name}: on the centreline within 3 m"), 0.0, td.across, 3.0, "m", src);
    ok &= row(&format!("{name}: crab at touchdown within 3 deg"), 0.0, td.crab.to_degrees(), 3.0, "deg", src);
    ok
}

#[test]
fn a_wx_crosswind_landing_matches_the_older_wind_directives() {
    // The same 15 kt crosswind by `wx` lines and by the older `wind` lines: both land normally, and alike.
    let wx = flown_landing(&parse_scenario(FIELD).unwrap(), 1.0, 65.0);
    let old = flown_landing(&Scenario::parse("wind surface 90 15\nwind 1000 90 18").unwrap(), 1.0, 65.0);
    assert!(normal("wx crosswind 090/15", &wx));
    assert!(normal("older wind lines 090/15", &old));
    let (a, b) = (wx.touchdown.unwrap(), old.touchdown.unwrap());
    let src = "the older wind directives (c172 scenario), the same wind";
    assert!(row(
        "Crosswind 090/15 by wx lines against wind lines: crab at touchdown",
        b.crab.to_degrees(),
        a.crab.to_degrees(),
        1.0,
        "deg",
        src
    ));
    assert!(row(
        "Crosswind 090/15 by wx lines against wind lines: sink at touchdown",
        b.sink_rate / FT * 60.0,
        a.sink_rate / FT * 60.0,
        60.0,
        "ft/min",
        src
    ));
}

/// RECORDED, not asserted: what the scripted pilot does in a gusty crosswind. Its approach chases airspeed with the
/// elevator (attitude-bounded) and flares by sink rate; it has no gust technique beyond half the gust factor added to
/// the approach speed (AFH ch. 9). The air's part is checked elsewhere (spectra, RMS); this is the pilot's limit.
#[test]
fn gusty_crosswind_in_turbulence_over_three_seeds() {
    let mut landed = 0;
    let mut flying = 0;
    for seed in std::env::var("ATMOS_SEEDS").map_or(vec![1, 2, 3], |s| s.split(',').map(|x| x.parse().unwrap()).collect()) {
        let text = format!("{FIELD}\nwx gust 25\nwx turbulence {seed} auto");
        let l = flown_landing(&parse_scenario(&text).unwrap(), 1.0, 70.0);
        landed += normal(&format!("gusty crosswind 090/15G25, turbulence seed {seed}"), &l) as i32;
        flying += matches!(l.status, simcore::sim::Status::Flying) as i32;
        assert!(l.touchdown.is_some(), "it reaches the runway");
    }
    println!(
        "| Gusty crosswind 090/15G25 kt in auto turbulence, scripted pilot at 70 KIAS: normal landings / no crash, of 3 seeds | none published | {landed} / {flying} | — | RECORDED | AFH ch. 9; POH 15 kt demonstrated crosswind (recalled) |"
    );
}

#[test]
fn a_microburst_on_short_final() {
    // A 12 m/s microburst (Vicroy), fully developed (start -60 s), 600 m past the start along the approach: the scripted
    // pilot does not go around. The F-factor met (Bowles 1990: F = (dWx/dt)/g - w/V; the FAA's alerting threshold is
    // 0.105 averaged over about 1 km, here over 500 m) and what it did to the landing.
    let text = format!("{FIELD}\nwx microburst 600 0 12 700 40 -60");
    let l = flown_landing(&parse_scenario(&text).unwrap(), 1.0, 65.0);
    let calm = flown_landing(&parse_scenario(FIELD).unwrap(), 1.0, 65.0);
    let (td, tc) = (l.touchdown.unwrap(), calm.touchdown.unwrap());
    println!(
        "microburst: status {:?}, F peak {:.3} (no burst {:.3}), touchdown {:.0} m along at {:.0} ft/min (no burst {:.0} m, {:.0} ft/min)",
        l.status,
        l.f_peak,
        calm.f_peak,
        td.along,
        td.sink_rate / FT * 60.0,
        tc.along,
        tc.sink_rate / FT * 60.0
    );
    let src = "Bowles 1990 (NASA TM-102665) F-factor; FAA alerting threshold 0.105 (1 km average)";
    assert!(row("Microburst 12 m/s on final: peak F-factor (500 m average) of the order of the alert", 0.105, l.f_peak, 0.05, "", src));
    assert!(row("Microburst 12 m/s on final: no shear without it", 0.0, calm.f_peak, 0.01, "", src));
    assert!(row(
        "Microburst 12 m/s on final: touchdown short of the no-burst touchdown by",
        300.0,
        tc.along - td.along,
        200.0,
        "m",
        "energy: an F of 0.1 for 15 s costs about 15 m/s of energy speed"
    ));
}
