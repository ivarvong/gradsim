//! The aircraft's motion, bit for bit, through flights that exercise the systems: the guard that a systems change
//! leaves the flying alone where it means to. Each flight's hash covers the rigid body and the integrated stores only
//! (position, velocity, attitude, rates, mass, inertia, crankshaft speed, fuel, tyre deflections), not the discrete
//! state, so adding systems state does not move it and a change in how the aircraft moves does.
//!
//! `base` holds the hashes on main 806b850 (core a21aadbe), before the systems branch; `now` this branch's. A flight
//! whose hash differs from main's has its reason beside it.
mod common;
use common::*;
use simcore::c172::scenario::Scenario;
use simcore::c172::{self, State};
use simcore::controls::{Controls, FlapLever, FuelSelector, Lever, Magnetos};
use simcore::earth::Earth;
use simcore::world::{Anchor, Spawn};

fn body_hash(s: &State) -> u64 {
    simkernel::step::fingerprint_with(&s.body, core::iter::empty())
}

fn with(u: Controls, f: impl FnOnce(&mut Controls)) -> Controls {
    let mut u = u;
    f(&mut u);
    u
}

fn mixture(raw: i32) -> Lever {
    let mut w = Controls::NEUTRAL.wire();
    w[8] = raw;
    Controls::parse(w).unwrap().mixture
}

fn session(scenario: &str, how: Spawn) -> (simcore::c172::C172, Earth, Anchor, State) {
    let veh = vehicle();
    let sc = Scenario::parse(scenario).unwrap();
    let (env, anchor) = kffa();
    let env = env.on_day(sc.day).with_wind(sc.wind.clone());
    let anchor = Anchor::on_ground(&env, anchor.at, anchor.heading);
    let s = c172::spawn(&veh, &env, &anchor, how, &sc);
    (veh, env, anchor, s)
}

/// Run-up, take-off and climb from rest, default scenario.
fn take_off() -> State {
    let (veh, env, anchor, s) = session("", Spawn::Parked);
    let s = fly(&veh, &env, &anchor, s, 8.0, |_| analog(0.0, 0.0, 0.0, 0.0));
    let s = fly(&veh, &env, &anchor, s, 6.0, |_| with(analog(0.0, 0.0, 0.0, 0.5), |u| u.magnetos = Magnetos::Left));
    let s = fly(&veh, &env, &anchor, s, 4.0, |_| with(analog(0.0, 0.0, 0.0, 0.5), |u| u.carb_heat = Lever::FULL));
    fly(&veh, &env, &anchor, s, 50.0, |snap| {
        let (roll, yaw) = level(snap);
        let kias = snap.indicated_airspeed / KT;
        let pitch = if kias < 55.0 { 0.0 } else { (0.14 - snap.pitch.radians()) * 2.0 - snap.body_rate[1] * 0.5 };
        analog(pitch.clamp(-1.0, 1.0), roll, yaw, 1.0)
    })
}

/// In the air with weather: turbulence, gusts and a wind, the flaps, mixture, carburettor heat, magnetos and the
/// fuel selector worked.
fn weather(icing: bool) -> State {
    let text =
        "wind surface 250 12\nwind 3000 280 25\ngusts 20 7\nturbulence 42 moderate".to_string() + if icing { "\ncarb_icing" } else { "" };
    let text = text.as_str();
    let (veh, env, anchor, s) = session(text, Spawn::airborne(900.0, 50.0).unwrap());
    fly(&veh, &env, &anchor, s, 90.0, |snap| {
        let t = snap.tick as f64 / HZ as f64;
        let (roll, yaw) = level(snap);
        let pitch = (0.03 - snap.pitch.radians()) * 2.0 - snap.body_rate[1] * 0.5;
        let mut u = analog(pitch.clamp(-1.0, 1.0), roll, yaw, 0.7);
        u.flaps = if (20.0..50.0).contains(&t) { FlapLever::Twenty } else { FlapLever::Up };
        u.mixture = mixture(if t > 30.0 { 800 } else { 1000 });
        u.carb_heat = if (60.0..70.0).contains(&t) { Lever::FULL } else { Lever::OFF };
        u.fuel_selector = if t > 40.0 { FuelSelector::Left } else { FuelSelector::Both };
        u
    })
}

/// Parked at idle, the flaps run down and up (the flap motor on the bus at idle).
fn idle_flaps() -> State {
    let (veh, env, anchor, s) = session("", Spawn::Parked);
    fly(&veh, &env, &anchor, s, 30.0, |snap| {
        let t = snap.tick as f64 / HZ as f64;
        let mut u = analog(0.0, 0.0, 0.0, 0.0);
        u.flaps = if t < 15.0 { FlapLever::Thirty } else { FlapLever::Up };
        u
    })
}

/// Engine stopped, started with the key, then idling.
fn start() -> State {
    let (veh, env, anchor, s) = session("engine stopped", Spawn::Parked);
    let s = fly(&veh, &env, &anchor, s, 3.0, |_| with(analog(0.0, 0.0, 0.0, 0.1), |u| u.magnetos = Magnetos::Start));
    fly(&veh, &env, &anchor, s, 20.0, |_| analog(0.0, 0.0, 0.0, 0.1))
}

/// Scheduled failures in flight: alternator, vacuum, static, then the engine.
fn failures() -> State {
    let text = "fail alternator at 5\nfail vacuum at 0\nfail static at 20\nfail engine at 40";
    let (veh, env, anchor, s) = session(text, Spawn::airborne(900.0, 50.0).unwrap());
    fly(&veh, &env, &anchor, s, 70.0, |snap| {
        let (roll, yaw) = level(snap);
        let pitch = (0.02 - snap.pitch.radians()) * 2.0 - snap.body_rate[1] * 0.5;
        analog(pitch.clamp(-1.0, 1.0), roll, yaw, 0.7)
    })
}

#[test]
fn the_motion_through_the_systems_flights() {
    let got = [
        ("take_off", body_hash(&take_off())),
        ("weather", body_hash(&weather(true))),
        ("start", body_hash(&start())),
        ("failures", body_hash(&failures())),
        ("weather_dry", body_hash(&weather(false))),
        ("idle_flaps", body_hash(&idle_flaps())),
    ];
    // On main 806b850 (core a21aadbe), before any systems change.
    let base = [
        0x0bc1_912a_041a_639b_u64,
        0xea12_c1a8_86bf_74a2,
        0x25f9_1890_0f63_84bf,
        0x9b68_1e92_b38c_ac46,
        0xfddb_14ff_1488_e7cf,
        0xbede_ab9b_ad93_b735,
    ];
    for ((name, h), b) in got.iter().zip(base) {
        println!("BASELINE {name} {h:016x} (main {b:016x}){}", if *h == b { "" } else { " MOVED" });
    }
    // This branch's motion. Where it differs from main the reason is the systems' physics, each said here and in the
    // README ("Systems: what moved the motion"); every other flight is main's to the bit.
    // - weather: carburettor ice is grown from the air's moisture (`carb_icing` is saturated air), not at a fixed rate;
    //   the same flight in dry air (weather_dry) is main's to the bit.
    // - start: the starter is fed by the battery (its voltage sags under the cranking current) and a cold engine's
    //   fuel wets its intake (`powerplant`): the crank and the catch differ.
    // - idle_flaps: at idle the alternator gives about 13 A, less than the loads and the flap motor's 10 A; the bus
    //   falls to the battery's voltage and the motor runs slower (the handbook's low-voltage light at low rpm).
    // - every flight, since the engine was re-anchored: the rating and the 13.7 gal/h are Lycoming's full-rich figures
    //   (60297-30 fig. 3-5), the air flow has the sqrt(T) volumetric term, and the full-rich mixture (1.36, was 1.45)
    //   is fitted to the 172P cruise table's fuel flows. Before that, take_off, failures and weather_dry were main's
    //   to the bit, weather 437bb4e3ed1490c6, start 4505a3be99313b8b, idle_flaps f8251c6e094f5b20.
    // - weather, start, idle_flaps, since the environment hands the aircraft the air's temperature (Atmosphere::Gas
    //   `temperature`) instead of a^2 / (gamma R) from the speed of sound: in this dry air the two differ in the last
    //   bits only (the square root's rounding), and these flights' engine slow states (a cold engine's heads, the
    //   intake's moisture at saturation, the idle EGT) start from it. Shown by putting the old expression back in
    //   `ambient_temperature` alone: all six return to the hashes before (2c90e526288f1e72, e648acfdcb7a0bda,
    //   181c9e428e8fcfd9). In humid air the two differ by the virtual-temperature excess (2.7 K at Td 20.6 C).
    // - every flight, at the integration merge of fd-frontier (96d029f): its identified aerodynamics (the flight
    //   dynamics agent's, not this branch's). Before it: d623fc2978ffef43, b100c3879bd76ae5, 96e3b0f8c4f4a993,
    //   17aead5f30b3ee56, 1bbe9907c64faaa8, 0624343ddb58613c. The atmos merge after it moved none.
    // - start and idle_flaps, since the DME joined the avionics bus (1.0 A, ESTIMATE): in these two the bus is below
    //   the regulator's voltage (cranking; the alternator short at idle), so another load moves it. Shown by setting
    //   the DME's current to zero alone: both return to a7fc7ebb6ee875e0 and aa70d56b204fd70f.
    // - all six flights now run the combined airframe and systems, including convected slipstream
    //   and revised high-angle aerodynamics. Both change the resulting motion.
    // - the three flights that start on the ground, since the aircraft stands 5 degrees nose up (the nose leg reaches
    //   0.125 m lower and the propeller tip sits 11 3/4 in off the runway: docs/c172-photogrammetry.md). Before it:
    //   bb2ddc2c8138964f, 4ff724a6cc0d73a9, c3f8a8654bf4ec98. The three that start in the air did not move.
    // - every flight, since the elevator has the 172P's own travel and the stalled airframe is fitted to NASA's
    //   rotary-balance tests of its shape (`tests/model_b.rs`): the wheel's gearing is a little finer or coarser at any
    //   deflection. Before it: b57de49e80e98ea5, 49edd338205651ea, 18401bc5c79ca11e, 2a7dd7c7c6367b24, 4a51a9db8d977e4d,
    //   4cf95e1317caffea.
    // - every flight, since the stall, the propeller's jet and the inertia follow the 172 NASA flew (`tests/flight_172.rs`,
    //   docs/c172-pilot-physics.md). Before it: e82bd3270d851797, 1a775f49d82bc602, 6375e3508b6c6fe3,
    //   f13b614b7fedd2d4, 257b6ebaf7af35ab, 14e475bbb80e60b1.
    let now = [
        0x3728_74a3_c44b_f9d4_u64,
        0x1035_1dc2_d334_db4a,
        0x0061_158f_80f9_86da,
        0xd177_660b_eeda_065d,
        0x957b_39d2_d3df_e17c,
        0xcebf_e89e_ebd4_27ef,
    ];
    assert_eq!(got.map(|g| g.1), now);
}
