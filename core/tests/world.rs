//! The world model and the integrator, checked against physics that has closed-form answers.
#![allow(clippy::disallowed_methods)] // tests compare, they do not need bit-portability
mod common;
use common::*;
use simcore::controls::Controls;
use simcore::earth::Earth;
use simcore::env::{Atmosphere, Env, Geodetic, Local, SurfaceProbe};
use simcore::frames::{v, Inertial, Rot, V};
use simcore::sim::{step, State, Status};
use simcore::time::{Dt, Tick, Time};
use simcore::vehicle::{Inertia, MassProps, Motion, Vehicle};
use simcore::world::Spawn;

/// A second implementation of `Env`: a bare point mass with no surface and no air.
/// It exists to show the core does not know which world it is in.
struct PointMass;
impl Env for PointMass {
    fn gravity(&self, _: Time, pos: V<Inertial>) -> V<Inertial> {
        let r = pos.norm();
        pos * (-Earth::MU / (r * r * r))
    }
    fn atmosphere(&self, _: Time, _: V<Inertial>) -> Atmosphere {
        Atmosphere::Vacuum
    }
    fn surface(&self, _: Time, pos: V<Inertial>) -> SurfaceProbe {
        SurfaceProbe { depth: -pos.norm(), normal: v(0.0, 0.0, 1.0), velocity: V::ZERO }
    }
    fn locate(&self, t: Time, pos: V<Inertial>) -> Local {
        Earth::level(0.0).locate(t, pos)
    }
    fn place(&self, t: Time, at: Geodetic, altitude: f64) -> V<Inertial> {
        Earth::level(0.0).place(t, at, altitude)
    }
}

fn probe() -> Vehicle {
    Vehicle {
        name: "probe",
        loaded: MassProps { mass: 1000.0, inertia: Inertia::Principal(v(1.0, 1.0, 1.0)) },
        components: vec![],
        structure: vec![],
        eye: V::ZERO,
        rest_height: 0.0,
    }
}

fn orbiting(pos: V<Inertial>, vel: V<Inertial>) -> State {
    let att = Rot::from_axes(v(1.0, 0.0, 0.0), v(0.0, 1.0, 0.0), v(0.0, 0.0, 1.0));
    State { tick: Tick(0), motion: Motion { pos, vel, att, omega: V::ZERO }, mass: probe().loaded, status: Status::Flying }
}

#[test]
fn kepler_orbit_conserves_energy() {
    let r = Earth::A + 400_000.0;
    let speed = (Earth::MU / r).sqrt();
    let energy = |m: &Motion| 0.5 * m.vel.dot(m.vel) - Earth::MU / m.pos.norm();
    let mut s = orbiting(v(r, 0.0, 0.0), v(0.0, speed, 0.0));
    let e0 = energy(&s.motion);
    let period = core::f64::consts::TAU * (r * r * r / Earth::MU).sqrt();
    let dt = Dt::parse(1.0).unwrap();
    for _ in 0..period as u64 {
        s = step(&probe(), &PointMass, &s, &Controls::NEUTRAL, dt).unwrap();
    }
    let drift = ((energy(&s.motion) - e0) / e0).abs();
    println!("Kepler orbit: period {period:.0} s, energy drift {drift:.1e}, radius error {:.1e} m", (s.motion.pos.norm() - r).abs());
    assert!(drift < 1e-11);
    assert!((s.motion.pos.norm() - r).abs() < 0.01);
}

#[test]
fn oblate_earth_precesses_an_orbit_at_the_textbook_rate() {
    // J2 makes the orbital plane rotate: dOmega/dt = -1.5 n J2 (Re / a)^2 cos(i) for a circular orbit.
    let (r, incl) = (Earth::A + 500_000.0, 51.6_f64.to_radians());
    let speed = (Earth::MU / r).sqrt();
    let env = Earth::level(0.0);
    let mut s = orbiting(v(r, 0.0, 0.0), v(0.0, speed * incl.cos(), speed * incl.sin()));
    let node = |m: &Motion| {
        let h = m.pos.cross(m.vel);
        h.x.atan2(-h.y)
    };
    let n = (Earth::MU / (r * r * r)).sqrt();
    let orbits = 15.0;
    let seconds = (orbits * core::f64::consts::TAU / n) as u64;
    let start = node(&s.motion);
    let dt = Dt::parse(1.0).unwrap();
    for _ in 0..seconds {
        s = step(&probe(), &env, &s, &Controls::NEUTRAL, dt).unwrap();
    }
    let measured = (node(&s.motion) - start) / seconds as f64;
    let theory = -1.5 * n * Earth::J2 * (Earth::A / r).powi(2) * incl.cos();
    println!("Nodal regression: {:.3} deg/day, theory {:.3} deg/day", measured.to_degrees() * 86_400.0, theory.to_degrees() * 86_400.0);
    assert!(((measured - theory) / theory).abs() < 0.03);
}

#[test]
fn geodesy_round_trips() {
    let env = Earth::level(0.0);
    for (lat, lon, alt, secs) in
        [(36.0136, -75.6729, 3.5, 0.0), (-33.9, 151.2, 11_000.0, 5_000.0), (64.8, -147.7, 400_000.0, 86_400.0), (0.0, 0.0, 0.0, 123.4)]
    {
        let (at, t) = (Geodetic::parse(lat, lon).unwrap(), Time::at(Tick(0), Dt::parse(f64::max(secs, 1e-9)).unwrap(), 1.0));
        let back = env.locate(t, env.place(t, at, alt));
        assert!((back.at.lat().degrees() - lat).abs() < 1e-10 && (back.at.lon().degrees() - lon).abs() < 1e-10);
        assert!((back.altitude - alt).abs() < 1e-6, "altitude {} vs {alt}", back.altitude);
    }
}

#[test]
fn apparent_gravity_matches_the_wgs84_formula() {
    // Gravitation minus the centripetal term, along the local vertical, against Somigliana's normal gravity.
    let env = Earth::level(0.0);
    for lat in [0.0_f64, 36.0, 60.0, 89.0] {
        let t = Time::EPOCH;
        let pos = env.place(t, Geodetic::parse(lat, 10.0).unwrap(), 0.0);
        let local = env.locate(t, pos);
        let apparent = env.gravity(t, pos) - local.frame_spin.cross(local.frame_spin.cross(pos));
        let felt = local.ned.inverse().apply(apparent);
        let s2 = lat.to_radians().sin().powi(2);
        let somigliana = 9.780_325_335_9 * (1.0 + 0.001_931_852_652_41 * s2) / (1.0 - Earth::E2 * s2).sqrt();
        println!("Gravity at {lat:>4.0} deg: {:.5} m/s^2 down, {:.1e} sideways; WGS84 {:.5}", felt.z, felt.x.hypot(felt.y), somigliana);
        assert!((felt.z - somigliana).abs() < 2e-4);
        assert!(felt.x.hypot(felt.y) < 2e-4);
    }
}

#[test]
fn parked_aircraft_rides_the_rotating_earth() {
    let veh = vehicle();
    let (env, anchor) = kffa();
    let start = spawn_stopped(&veh, &env, &anchor, Spawn::Parked);
    // The spawn is level and the aircraft stands 0.65 deg nose-down on its struts: in the first ten seconds it pitches
    // about its wheels and the centre of mass, 1.15 m above them, goes 13 mm forward. After that it must not move.
    let settled = fly(&veh, &env, &anchor, start, 10.0, |_| Controls::NEUTRAL);
    let s = fly(&veh, &env, &anchor, settled, 20.0, |_| Controls::NEUTRAL);
    let (early, snap) = (look(&veh, &env, &anchor, &settled), look(&veh, &env, &anchor, &s));
    let carried = (s.body.motion.pos - start.body.motion.pos).norm();
    let crept = (snap.north - early.north).hypot(snap.east - early.east);
    println!(
        "Parked 30 s: carried {carried:.0} m through inertial space, moved {:.4} m over the ground settling on its struts and {:.2e} m in the 20 s after",
        snap.north.hypot(snap.east),
        crept
    );
    assert_eq!(s.status, Status::Flying);
    assert_eq!(snap.contacts, 3);
    assert!(carried > 10_000.0);
    assert!(snap.north.hypot(snap.east) < 0.03 && crept < 1.0e-5 && snap.ground_speed < 0.001);
}

#[test]
fn same_inputs_give_the_same_bits() {
    let veh = vehicle();
    let (env, anchor) = kffa();
    let run = || {
        fly(&veh, &env, &anchor, spawn(&veh, &env, &anchor, Spawn::Parked), 45.0, |s| {
            let pull = if s.indicated_airspeed > 28.0 { 0.25 } else { 0.0 };
            analog(pull, 0.1 * (s.agl * 0.37).sin(), 0.05, 1.0)
        })
    };
    let (a, b) = (run(), run());
    assert_eq!(a, b);
    assert_eq!(simcore::c172::fingerprint(&a), simcore::c172::fingerprint(&b));
}
