//! The brakes heat as they stop the aircraft and fade when hot (`c172::systems::brake_fade`). The checks are of energy
//! (what the discs hold is what the brakes took out of the aircraft's motion) and of the fade's effect on repeated
//! stops; no 172P brake-energy figure is public. Each prints a VALIDATION row.
#![allow(clippy::disallowed_methods)] // tests compare, they do not need bit-portability
mod common;
use common::*;
use simcore::c172::{self, systems};
use simcore::controls::Controls;
use simcore::world::Spawn;

fn row(name: &str, source: &str, expected: &str, got: String, pass: bool) {
    println!("VALIDATION | brakes | {name} | {source} | {expected} | {got} | {}", if pass { "PASS" } else { "FAIL" });
}

/// Throttle and both brakes; the wings level and the heading held by the rudder (`level`).
fn on_runway(s: &simcore::snapshot::Snapshot, throttle: f64, brake: f64) -> Controls {
    let (roll, yaw) = level(s);
    Controls::from_analog([0.0, roll, yaw, 0.0, throttle, brake]).unwrap()
}

struct Stop {
    /// Ground speed when the brakes went on, m/s; the distance to stop, m; the discs' rise after, K.
    speed: f64,
    distance: f64,
    rise: [f64; 2],
    /// The discs' heat gained over the stop, J, and the aircraft's kinetic energy at the start of it, J.
    heat: f64,
    kinetic: f64,
}

/// Accelerate at full throttle to `kias`, close the throttle and brake fully to a stop.
fn stop(
    veh: &c172::C172,
    env: &simcore::earth::Earth,
    anchor: &simcore::world::Anchor,
    mut s: c172::State,
    kias: f64,
) -> (Stop, c172::State) {
    let dt = 1.0 / HZ as f64;
    loop {
        let snap = look(veh, env, anchor, &s);
        if snap.indicated_airspeed >= kias * KT {
            break;
        }
        s = step(veh, env, &s, &on_runway(&snap, 1.0, 0.0));
    }
    let snap = look(veh, env, anchor, &s);
    let speed = snap.ground_speed;
    let kinetic = 0.5 * s.body.mass.mass * speed * speed;
    let before = s.discrete.systems.brakes;
    let mut distance = 0.0;
    let mut cooled = 0.0;
    loop {
        let snap = look(veh, env, anchor, &s);
        if snap.ground_speed < 0.3 {
            break;
        }
        distance += snap.ground_speed * dt;
        let tau = systems::BRAKE_COOLING / (1.0 + snap.true_airspeed / systems::BRAKE_COOLING_SPEED);
        cooled += (s.discrete.systems.brakes[0] + s.discrete.systems.brakes[1]) / tau * dt * systems::BRAKE_HEAT_CAPACITY;
        s = step(veh, env, &s, &on_runway(&snap, 0.0, 1.0));
    }
    let rise = s.discrete.systems.brakes;
    let heat = (rise[0] + rise[1] - before[0] - before[1]) * systems::BRAKE_HEAT_CAPACITY + cooled;
    (Stop { speed, distance, rise, heat, kinetic }, s)
}

#[test]
fn a_hard_stop_puts_most_of_the_aircrafts_energy_into_the_discs() {
    let veh = vehicle();
    let (env, anchor) = kffa();
    let s = spawn(&veh, &env, &anchor, Spawn::Parked);
    let (st, _) = stop(&veh, &env, &anchor, s, 55.0);
    let share = st.heat / st.kinetic;
    // The rest goes to rolling resistance, drag and the idling propeller's: a fifth at most here.
    let pass = (0.6..=1.0).contains(&share) && st.rise[0] > 50.0 && (st.rise[0] - st.rise[1]).abs() < 0.2 * st.rise[0];
    row(
        "maximum braking from 55 KIAS: the discs' heat over the aircraft's kinetic energy",
        "energy conservation",
        "0.6 to 1.0 (the rest to rolling, drag, propeller)",
        format!(
            "{share:.2} ({:.0} of {:.0} kJ); discs +{:.0}/+{:.0} K; {:.0} m from {:.1} kt",
            st.heat / 1e3,
            st.kinetic / 1e3,
            st.rise[0],
            st.rise[1],
            st.distance,
            st.speed / KT
        ),
        pass,
    );
    assert!(pass);
}

#[test]
fn repeated_hard_stops_fade_the_brakes_and_lengthen_the_stop() {
    let veh = vehicle();
    let (env, anchor) = kffa();
    let mut s = spawn(&veh, &env, &anchor, Spawn::Parked);
    let mut stops = Vec::new();
    for _ in 0..3 {
        let (st, next) = stop(&veh, &env, &anchor, s, 55.0);
        s = next;
        stops.push(st);
    }
    let (first, last) = (&stops[0], &stops[2]);
    let fade = systems::brake_fade(last.rise[0].max(last.rise[1]) - 0.0);
    let longer = last.distance / first.distance;
    let pass = longer > 1.15 && fade < 1.0;
    row(
        "three maximum-braking stops from 55 KIAS back to back",
        "brake fade (organic linings, ESTIMATE onset 250 K)",
        "the third stop longer than the first by more than 15 %",
        format!(
            "{:.0} m, {:.0} m, {:.0} m; discs at the end +{:.0} K (friction kept {:.0} %)",
            stops[0].distance,
            stops[1].distance,
            stops[2].distance,
            last.rise[0].max(last.rise[1]),
            fade * 100.0
        ),
        pass,
    );
    assert!(pass);
}

#[test]
fn a_hot_brake_cools_as_newton_says_and_returns_to_zero_words() {
    let veh = vehicle();
    let (env, anchor) = kffa();
    let s = spawn(&veh, &env, &anchor, Spawn::Parked);
    let (st, mut s) = stop(&veh, &env, &anchor, s, 40.0);
    // Brakes off at idle: the aircraft creeps, and the air past the disc cools it faster; Newton's law is integrated
    // along the airspeed it has.
    let neutral = Controls::from_analog([0.0, 0.0, 0.0, 0.0, 0.0, 0.0]).unwrap();
    let start = s.discrete.systems.brakes[0];
    let mut log_newton = 0.0;
    for _ in 0..(300 * HZ) {
        let tas = look(&veh, &env, &anchor, &s).true_airspeed;
        log_newton -= (1.0 + tas / systems::BRAKE_COOLING_SPEED) / systems::BRAKE_COOLING / HZ as f64;
        s = step(&veh, &env, &s, &neutral);
    }
    let ratio = s.discrete.systems.brakes[0] / start;
    let newton = f64::exp(log_newton);
    let pass = (ratio - newton).abs() < 0.03;
    row(
        "a stop from 40 KIAS, then 5 min parked",
        "Newton cooling, ESTIMATE 600 s still air, faster with the air past it",
        &format!("rise falls to {newton:.3} of itself"),
        format!("{ratio:.3} (+{:.0} K at the stop)", st.rise[0]),
        pass,
    );
    assert!(pass);
    // Nearly cold is cold: the state's words return to zero, so a parked aircraft's link stays short.
    let mut cold = s;
    cold.discrete.systems.brakes = [0.005; 2];
    let next = step(&veh, &env, &cold, &neutral);
    assert_eq!(next.discrete.systems.brakes, [0.0; 2]);
}
