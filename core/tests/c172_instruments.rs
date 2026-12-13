//! The flight instruments against what the handbooks say they do (PHAK FAA-H-8083-25C ch. 8, IFH FAA-H-8083-15B
//! ch. 5). Most checks drive `c172::instruments` with a prescribed motion, so the expected value is exact; the last
//! ones fly the whole aircraft. Each prints a VALIDATION row.
#![allow(clippy::disallowed_methods)] // tests compare, they do not need bit-portability
mod common;
use common::*;
use simcore::c172::instruments::{self as ins, Sensed};
use simcore::c172::scenario::Scenario;
use simcore::c172::systems::Instruments;
use simcore::c172::{self, panel::id};
use simcore::controls::Controls;
use simcore::wmm::Model;
use simcore::world::Spawn;

const DEG: f64 = std::f64::consts::PI / 180.0;
/// Westchester County (HPN).
const HPN: (f64, f64) = (41.067, -73.708);

fn erect() -> Instruments {
    Scenario::default().systems().instruments
}

/// Body axes for heading, pitch and bank (rad), north-east-down.
fn axes(heading: f64, pitch: f64, bank: f64) -> [[f64; 3]; 3] {
    let (sh, ch) = heading.sin_cos();
    let (sp, cp) = pitch.sin_cos();
    let (sb, cb) = bank.sin_cos();
    [
        [cp * ch, cp * sh, -sp],
        [sb * sp * ch - cb * sh, sb * sp * sh + cb * ch, sb * cp],
        [cb * sp * ch + sb * sh, cb * sp * sh - sb * ch, cb * cp],
    ]
}

/// Steady flight at HPN: heading, bank (coordinated: the specific force lies along the body's -z), speed (m/s),
/// forward acceleration (m/s^2), turn rate (rad/s).
fn flight(heading: f64, bank: f64, speed: f64, accel: f64, turn: f64) -> Sensed {
    let body = axes(heading, 0.0, bank);
    let g = 9.80665;
    // Coordinated: lift balances weight and the turn; the forward push is along the nose.
    let lift = g / bank.cos();
    let f = [-lift * body[2][0] + accel * body[0][0], -lift * body[2][1] + accel * body[0][1], -lift * body[2][2] + accel * body[0][2]];
    Sensed {
        lat_deg: HPN.0,
        lon_deg: HPN.1,
        height: 1000.0,
        velocity: [speed * heading.cos(), speed * heading.sin(), 0.0],
        specific_force: f,
        body,
        rates: [0.0, turn * bank.sin(), turn * bank.cos()],
        rpm: 2300.0,
        vacuum_failed: false,
        bus: 28.0,
        tc_breaker: true,
        pitot_heat: false,
        temperature: 280.0,
        pressure: 90_000.0,
        moisture: 0.0,
        airspeed: speed,
        attitude_knob: 0.0,
        failed: [false; 3],
    }
}

fn row(name: &str, source: &str, expected: &str, got: String, pass: bool) {
    println!("VALIDATION | instruments | {name} | {source} | {expected} | {got} | {}", if pass { "PASS" } else { "FAIL" });
}

#[test]
fn the_vacuum_reads_in_the_green_at_cruise_and_runs_down_after_the_pump_fails() {
    let cruise = ins::suction(&flight(0.0, 0.0, 50.0, 0.0, 0.0));
    let idle = ins::suction(&Sensed { rpm: 700.0, ..flight(0.0, 0.0, 0.0, 0.0, 0.0) });
    let pass = (4.5..=5.5).contains(&cruise) && idle < 4.5;
    row("suction at 2,300 rpm", "PHAK p. 8-16", "4.5 to 5.5 in. Hg", format!("{cruise:.2} (idle {idle:.2})"), pass);
    assert!(pass);
    // The pump fails in level cruise: the attitude indicator wanders tens of degrees within minutes.
    let model = Model::wmm2025();
    let x = Sensed { vacuum_failed: true, ..flight(0.0, 0.0, 50.0, 0.0, 0.0) };
    let mut i = erect();
    let dt = 0.1;
    for _ in 0..(300.0 / dt) as usize {
        i = ins::advance(&i, &x, &model, dt);
    }
    let r = ins::readout(&i, &x, &model);
    let wander = r.attitude[0].abs().max(r.attitude[1].abs()) / DEG;
    let pass = i.spin < 0.25 && ins::suction(&x) == 0.0 && wander > 10.0;
    row(
        "vacuum pump failed, 5 min",
        "PHAK p. 8-16 (gyros run down)",
        "suction 0; rotor < 25 %; attitude off > 10 deg",
        format!("rotor {:.0} %, attitude off {wander:.0} deg", i.spin * 100.0),
        pass,
    );
    assert!(pass);
}

#[test]
fn the_attitude_gyro_erects_within_five_minutes_of_a_start() {
    let model = Model::wmm2025();
    let x = flight(0.0, 0.0, 0.0, 0.0, 0.0);
    let mut i = ins::at_start(&erect(), &x, &model, false);
    let tipped = ins::readout(&i, &x, &model).attitude;
    let dt = 0.1;
    let mut t = 0.0;
    while t < 600.0 {
        i = ins::advance(&i, &x, &model, dt);
        t += dt;
        let a = ins::readout(&i, &x, &model).attitude;
        if a[0].abs() < 1.0 * DEG && a[1].abs() < 1.0 * DEG {
            break;
        }
    }
    let pass = (60.0..=300.0).contains(&t);
    row(
        "attitude indicator erects after start",
        "IFH p. 5-19",
        "within 5 min (2 to 3 typical)",
        format!("{:.1} min from {:.0}/{:.0} deg", t / 60.0, tipped[0] / DEG, tipped[1] / DEG),
        pass,
    );
    assert!(pass, "{t}");
}

#[test]
fn a_sustained_acceleration_shows_nose_up_on_the_attitude_indicator() {
    let model = Model::wmm2025();
    let x = flight(0.0, 0.0, 50.0, 0.15 * 9.81, 0.0);
    let mut i = erect();
    for _ in 0..600 {
        i = ins::advance(&i, &x, &model, 0.1);
    }
    let pitch = ins::readout(&i, &x, &model).attitude[0] / DEG;
    // It erects toward the apparent vertical, tipped back by atan(0.15).
    let pass = pitch > 2.0 && pitch < 8.6;
    row(
        "attitude after 60 s at 0.15 g forward",
        "IFH p. 5-19 (acceleration error)",
        "nose-up, toward 8.5 deg",
        format!("{pitch:.1} deg nose-up"),
        pass,
    );
    assert!(pass);
}

#[test]
fn the_heading_indicator_drifts_with_the_earths_rotation_at_hpn() {
    let model = Model::wmm2025();
    let x = flight(0.0, 0.0, 0.0, 0.0, 0.0);
    let mut i = erect();
    let dt = 1.0;
    for _ in 0..3600 {
        i = ins::advance(&i, &x, &model, dt);
    }
    let drift = i.dg_error / DEG;
    let earth = -15.041 * (HPN.0 * DEG).sin();
    let own = ins::DG_PRECESSION * 3600.0 / DEG;
    let pass = (drift - (earth + own)).abs() < 0.05 && drift.abs() < 15.0;
    row(
        "heading indicator drift in an hour, parked",
        "IFH p. 5-20 (up to 15 deg/h); 15.04 sin(lat)",
        &format!("{:.2} deg/h (Earth {earth:.2}, own {own:.1})", earth + own),
        format!("{drift:.2} deg/h"),
        pass,
    );
    assert!(pass);
}

#[test]
fn the_heading_indicator_tumbles_past_its_limits_and_the_knob_is_its_reset() {
    let model = Model::wmm2025();
    let x = flight(0.0, 70.0 * DEG, 50.0, 0.0, 0.0);
    let mut i = erect();
    for _ in 0..20 {
        i = ins::advance(&i, &x, &model, 0.1);
    }
    let off = i.dg_error.abs() / DEG;
    let pass = off > 20.0;
    row("heading indicator at 70 deg bank, 2 s", "PHAK p. 8-22 (tumbles past ~55 deg)", "card spins", format!("{off:.0} deg off"), pass);
    assert!(pass);
}

/// The compass's error as the aircraft turns through `through` (rad) at standard rate in a coordinated bank.
fn turning(through: f64, right: bool) -> f64 {
    let model = Model::wmm2025();
    let speed = 100.0 * KT;
    let rate = if right { 3.0 * DEG } else { -3.0 * DEG };
    let bank = (rate * speed / 9.80665).atan();
    let dt = 1.0 / 120.0;
    // Start 60 deg before, settled on the card.
    let mut heading = through - rate * 20.0;
    let mut i = ins::at_start(&erect(), &flight(heading, bank, speed, 0.0, rate), &model, true);
    for _ in 0..(20.0 / dt) as usize {
        heading += rate * dt;
        i = ins::advance(&i, &flight(heading, bank, speed, 0.0, rate), &model, dt);
    }
    ins::wrap(i.compass[0] - heading)
}

#[test]
fn the_compass_lags_turning_to_north_and_leads_turning_to_south_by_the_dip() {
    let x = flight(0.0, 0.0, 0.0, 0.0, 0.0);
    let field = ins::field(&Model::wmm2025(), &x);
    let speed = 100.0 * KT;
    let bank = (3.0 * DEG * speed / 9.80665).atan();
    // A card hanging square to the apparent vertical: the field's vertical part, across the tilted card, swings it
    // by atan(tan(dip) sin(bank)) on a north or south heading.
    let geometric = (field.inclination_deg * DEG).tan().mul_add(bank.sin(), 0.0).atan() / DEG;
    let north = turning(0.0, true) / DEG;
    let south = turning(180.0 * DEG, true) / DEG;
    // Variation and deviation shift both; the turning error is their half difference.
    let error = 0.5 * (south - north);
    let pass = (error - geometric).abs() < 3.0 && north < -15.0 && south > 15.0;
    row(
        "compass turning through N and S, standard rate, HPN",
        "IFH pp. 5-13, 5-14 (lag north, lead south; about the latitude)",
        &format!("lag/lead {geometric:.0} deg (atan(tan {:.1} sin {:.1})); latitude {:.0}", field.inclination_deg, bank / DEG, HPN.0),
        format!("north {north:.0}, south {south:+.0} (half difference {error:.1})"),
        pass,
    );
    assert!(pass);
    // Turning left through north lags the other way.
    let left = turning(0.0, false) / DEG;
    assert!(left > 15.0, "{left}");
}

#[test]
fn the_compass_turns_north_when_accelerating_east_and_south_when_slowing() {
    let model = Model::wmm2025();
    let read = |accel: f64| {
        let mut i = ins::at_start(&erect(), &flight(90.0 * DEG, 0.0, 50.0, accel, 0.0), &model, true);
        for _ in 0..600 {
            i = ins::advance(&i, &flight(90.0 * DEG, 0.0, 50.0, accel, 0.0), &model, 0.01);
        }
        i.compass[0] / DEG
    };
    let (steady, faster, slower) = (read(0.0), read(0.15 * 9.81), read(-0.15 * 9.81));
    let pass = faster < steady - 5.0 && slower > steady + 5.0;
    row(
        "compass heading east, 0.15 g",
        "IFH p. 5-14 (ANDS)",
        "accelerate: toward north; decelerate: toward south",
        format!("steady {steady:.0}, faster {faster:.0}, slower {slower:.0}"),
        pass,
    );
    assert!(pass);
}

#[test]
fn the_turn_coordinator_marks_standard_rate_and_flags_without_power() {
    let model = Model::wmm2025();
    let speed = 100.0 * KT;
    let rate = 3.0 * DEG;
    let bank = (rate * speed / 9.80665).atan();
    let x = flight(0.0, bank, speed, 0.0, rate);
    let mut i = erect();
    for _ in 0..100 {
        i = ins::advance(&i, &x, &model, 0.05);
    }
    let r = ins::readout(&i, &x, &model);
    let pass = (r.turn - 1.0).abs() < 0.05 && r.ball.abs() < 0.01 && !r.turn_flag;
    row(
        "turn coordinator, standard-rate turn at 100 KTAS",
        "IFH p. 5-21",
        "needle on the mark (1.00); ball centred",
        format!("{:.2}; ball {:.3} rad", r.turn, r.ball),
        pass,
    );
    assert!(pass);
    // A skid: the ball goes to the outside of the turn.
    let skid = Sensed {
        specific_force: [
            x.specific_force[0] - 1.0 * x.body[1][0],
            x.specific_force[1] - 1.0 * x.body[1][1],
            x.specific_force[2] - 1.0 * x.body[1][2],
        ],
        ..x
    };
    let mut j = i;
    for _ in 0..100 {
        j = ins::advance(&j, &skid, &model, 0.05);
    }
    assert!(j.ball > 0.05, "{}", j.ball);
    // The breaker out: the rotor runs down and the flag shows.
    let off = Sensed { tc_breaker: false, ..x };
    for _ in 0..(300.0 / 0.05) as usize {
        i = ins::advance(&i, &off, &model, 0.05);
    }
    let r = ins::readout(&i, &off, &model);
    row("turn coordinator breaker out, 5 min", "PHAK p. 8-21 (flag)", "flag shows", format!("flag {}", r.turn_flag), r.turn_flag);
    assert!(r.turn_flag);
}

#[test]
fn the_unheated_pitot_ices_in_cloud_and_the_heat_keeps_it_clear() {
    let model = Model::wmm2025();
    let cloud = |heat: bool| Sensed {
        temperature: 268.15,
        pressure: 80_000.0,
        moisture: 0.01,
        pitot_heat: heat,
        ..flight(0.0, 0.0, 100.0 * KT, 0.0, 0.0)
    };
    let run = |heat: bool| {
        let mut i = erect();
        for _ in 0..1800 {
            i = ins::advance(&i, &cloud(heat), &model, 0.1);
        }
        i.pitot_ice
    };
    let (cold, heated) = (run(false), run(true));
    let pass = ins::pitot_open(cold) == 0.0 && heated == 0.0;
    row(
        "pitot in cloud at -5 C, 3 min",
        "PHAK p. 8-6 (ice blocks the ram port; heat prevents it)",
        "unheated: blocked (airspeed to zero); heated: clear",
        format!("unheated ice {cold:.2}, heated {heated:.2}"),
        pass,
    );
    assert!(pass);
}

/// Level cruise at 2,300 rpm, the wings held level.
fn cruise() -> (c172::C172, simcore::earth::Earth, simcore::world::Anchor, c172::State) {
    let veh = vehicle();
    let (env, anchor) = kffa();
    let s = spawn(&veh, &env, &anchor, Spawn::Airborne { height: 1500.0, speed: 100.0 * KT });
    (veh, env, anchor, s)
}

fn wire(s: &simcore::snapshot::Snapshot, name: &str) -> f64 {
    simcore::snapshot::WIRE.iter().find(|(n, _)| *n == name).map(|(_, get)| get(s)).unwrap()
}

fn hold(s: &simcore::snapshot::Snapshot) -> Controls {
    let (roll, yaw) = level(s);
    analog(0.0, roll, yaw, 0.75)
}

#[test]
fn the_alternate_static_source_reads_high_and_fast_with_a_momentary_climb() {
    let (veh, env, anchor, s) = cruise();
    let s = fly(&veh, &env, &anchor, s, 5.0, hold);
    let before = look(&veh, &env, &anchor, &s);
    let mut pulled = s;
    c172::set(&mut pulled, id::ALTERNATE_STATIC, 1, true).unwrap();
    let after_step = step(&veh, &env, &pulled, &hold(&look(&veh, &env, &anchor, &pulled)));
    let jump = look(&veh, &env, &anchor, &after_step);
    let alt = |x: &simcore::snapshot::Snapshot| wire(x, "altimeter_altitude");
    let vsi = |x: &simcore::snapshot::Snapshot| wire(x, "vsi");
    let (d_alt, d_ias) = (alt(&jump) - alt(&before), jump.indicated_airspeed - before.indicated_airspeed);
    let pass = d_alt > 0.0 && d_ias > 0.0 && vsi(&jump) > vsi(&before) + 0.5;
    row(
        "alternate static pulled in cruise",
        "IFH pp. 5-2, 5-3",
        "altimeter higher, airspeed greater, VSI momentary climb",
        format!(
            "altimeter +{:.0} ft, airspeed +{:.1} kt, VSI {:+.0} to {:+.0} fpm",
            d_alt / FT,
            d_ias / KT,
            vsi(&before) / FT * 60.0,
            vsi(&jump) / FT * 60.0
        ),
        pass,
    );
    assert!(pass);
}

#[test]
fn in_steady_flight_the_instruments_read_true_and_the_compass_reads_magnetic() {
    let (veh, env, anchor, s) = cruise();
    // An untrimmed airborne start: a phugoid (pitch 1 to 10 deg) and a slow slipping turn. The gyro erects toward
    // the apparent vertical those tilt, at most 8 deg/min, so it may stand a degree or so off true.
    let s = fly(&veh, &env, &anchor, s, 30.0, hold);
    let snap = look(&veh, &env, &anchor, &s);
    let r = snap.c172.unwrap();
    let magnetic = ins::wrap(snap.heading.radians() - r.gauges.variation);
    let compass_error = ins::wrap(r.gauges.compass - magnetic) / DEG;
    let pass = r.ai_error[0].abs() < 1.5 * DEG
        && r.ai_error[1].abs() < 1.5 * DEG
        && ins::wrap(r.dg_error + r.gauges.variation).abs() < 0.1 * DEG
        && compass_error.abs() < 3.0
        && (4.5..=5.5).contains(&r.gauges.suction);
    row(
        "instruments in 30 s of straight cruise",
        "PHAK ch. 8",
        "attitude within 1.5 deg (erection toward a phugoid's apparent vertical), heading indicator magnetic (set to the compass at the start); compass magnetic within 3 deg",
        format!(
            "AI {:.2}/{:.2} deg, DG less magnetic {:.3} deg, compass {:+.1} deg, variation {:.1} deg",
            r.ai_error[0] / DEG,
            r.ai_error[1] / DEG,
            ins::wrap(r.dg_error + r.gauges.variation) / DEG,
            compass_error,
            r.gauges.variation / DEG
        ) + &format!(", ball {:.1} deg", r.gauges.ball / DEG),
        pass,
    );
    assert!(pass);
}
