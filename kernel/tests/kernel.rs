//! The kernel on its own: no aircraft, no Earth model, no pilot. A bare planet and two toy vehicles
//! are defined here to show that nothing else is needed to use it, and that a vehicle chooses its own controls.
#![allow(clippy::disallowed_methods)] // tests compare, they do not need bit-portability
use simkernel::body::{Inertia, MassProps, Motion, Wrench};
use simkernel::env::{Atmosphere, Env, Geodetic, Local, SurfaceProbe};
use simkernel::frames::{v, Body, Inertial, Rot, V};
use simkernel::num::Angle;
use simkernel::step::{fingerprint, step, Forces, Load, RigidBody};
use simkernel::time::{Dt, Tick, Time};

const MU: f64 = 3.986_004_418e14;
const RADIUS: f64 = 6_378_137.0;

/// A point mass with no air and no surface to hit.
struct Planet;
impl Env for Planet {
    fn gravity(&self, _: Time, pos: V<Inertial>) -> V<Inertial> {
        let r = pos.norm();
        pos * (-MU / (r * r * r))
    }
    fn atmosphere(&self, _: Time, _: V<Inertial>) -> Atmosphere {
        Atmosphere::Vacuum
    }
    fn surface(&self, _: Time, pos: V<Inertial>) -> SurfaceProbe {
        SurfaceProbe { depth: RADIUS - pos.norm(), normal: pos.unit().unwrap_or(v(0.0, 0.0, 1.0)), velocity: V::ZERO }
    }
    fn locate(&self, _: Time, pos: V<Inertial>) -> Local {
        Local {
            at: Geodetic::from_angles(Angle::ZERO, Angle::ZERO),
            altitude: pos.norm() - RADIUS,
            geoid: 0.0,
            ned: Rot::from_axes(v(1.0, 0.0, 0.0), v(0.0, 1.0, 0.0), v(0.0, 0.0, 1.0)),
            frame_velocity: V::ZERO,
            frame_spin: V::ZERO,
        }
    }
    fn place(&self, _: Time, _: Geodetic, altitude: f64) -> V<Inertial> {
        v(RADIUS + altitude, 0.0, 0.0)
    }
}

/// Deep space: nothing pulls, nothing to hit. For checking the variable-mass convention on its own.
struct Void;
impl Env for Void {
    fn gravity(&self, _: Time, _: V<Inertial>) -> V<Inertial> {
        V::ZERO
    }
    fn atmosphere(&self, _: Time, _: V<Inertial>) -> Atmosphere {
        Atmosphere::Vacuum
    }
    fn surface(&self, t: Time, pos: V<Inertial>) -> SurfaceProbe {
        SurfaceProbe { depth: -1e9, ..Planet.surface(t, pos) }
    }
    fn locate(&self, t: Time, pos: V<Inertial>) -> Local {
        Planet.locate(t, pos)
    }
    fn place(&self, t: Time, at: Geodetic, altitude: f64) -> V<Inertial> {
        Planet.place(t, at, altitude)
    }
}

/// A vehicle nothing pushes on. Its controls are the unit type: there is nothing to command.
struct Coasting;
impl Forces for Coasting {
    type Controls = ();
    type Stores = [f64; 0];
    fn mass(&self, _: &[f64; 0]) -> MassProps {
        MassProps { mass: 1000.0, inertia: Inertia::Principal(v(100.0, 100.0, 100.0)) }
    }
    fn load<E: Env>(&self, _: Time, _: &Motion, _: &[f64; 0], _: &(), _: &E) -> Load<[f64; 0]> {
        Load { wrench: Wrench::ZERO, flow: [] }
    }
}

/// A spacecraft with one engine that pushes along its direction of travel. Its control is the thrust, in newtons.
/// Its one store is propellant, kg, burned at thrust / (Isp g0); with the tank empty the engine stops.
struct Tug {
    dry: f64,
    exhaust_velocity: f64,
}
const TUG: Tug = Tug { dry: 600.0, exhaust_velocity: 3000.0 };
#[derive(Clone, Copy)]
struct Burn(f64);
impl Forces for Tug {
    type Controls = Burn;
    type Stores = [f64; 1];
    fn mass(&self, s: &[f64; 1]) -> MassProps {
        let m = self.dry + s[0];
        // A uniform sphere of 1 m radius whatever it holds: inertia scales with mass.
        MassProps { mass: m, inertia: Inertia::Principal(v(0.4 * m, 0.4 * m, 0.4 * m)) }
    }
    fn load<E: Env>(&self, _: Time, m: &Motion, s: &[f64; 1], burn: &Burn, _: &E) -> Load<[f64; 1]> {
        let thrust = if s[0] > 0.0 { burn.0 } else { 0.0 };
        let prograde: V<Body> = m.att.inverse().apply(m.vel.unit().unwrap_or(V::ZERO));
        Load { wrench: Wrench { force: prograde * thrust, moment: V::ZERO }, flow: [-thrust / self.exhaust_velocity] }
    }
}

/// Dumps propellant overboard with no thrust (an open valve pointing nowhere): mass changes, velocity must not.
struct Dump;
impl Forces for Dump {
    type Controls = ();
    type Stores = [f64; 1];
    fn mass(&self, s: &[f64; 1]) -> MassProps {
        TUG.mass(s)
    }
    fn load<E: Env>(&self, _: Time, _: &Motion, s: &[f64; 1], _: &(), _: &E) -> Load<[f64; 1]> {
        Load { wrench: Wrench::ZERO, flow: [if s[0] > 0.0 { -2.0 } else { 0.0 }] }
    }
}

fn level() -> Rot<Body, Inertial> {
    Rot::from_axes(v(1.0, 0.0, 0.0), v(0.0, 1.0, 0.0), v(0.0, 0.0, 1.0))
}

fn in_orbit(radius: f64) -> RigidBody<[f64; 0]> {
    RigidBody {
        tick: Tick(0),
        motion: Motion { pos: v(radius, 0.0, 0.0), vel: v(0.0, (MU / radius).sqrt(), 0.0), att: level(), omega: V::ZERO },
        stores: [],
        mass: Coasting.mass(&[]),
    }
}

fn tug_in_orbit(radius: f64, propellant: f64) -> RigidBody<[f64; 1]> {
    RigidBody {
        tick: Tick(0),
        motion: Motion { pos: v(radius, 0.0, 0.0), vel: v(0.0, (MU / radius).sqrt(), 0.0), att: level(), omega: V::ZERO },
        stores: [propellant],
        mass: TUG.mass(&[propellant]),
    }
}

/// One row of the validation table (`VALIDATION | item | reference | modelled | tolerance | outcome | source | @ at`),
/// collected by scripts/validation.mjs. The test's own assertion stays the gate; this line only reports.
#[track_caller]
fn row(item: &str, reference: f64, modelled: f64, tolerance: f64, unit: &str, source: &str) {
    let at = std::panic::Location::caller();
    let word = if (modelled - reference).abs() <= tolerance { "PASS" } else { "MISS" };
    println!(
        "VALIDATION | {item} | {reference:.6e} {unit} | {modelled:.6e} {unit} | {tolerance:e} {unit} | {word} | {source} | @ {}:{}",
        at.file(),
        at.line()
    );
}

#[test]
fn a_coasting_body_keeps_its_orbit_and_its_energy() {
    let r = RADIUS + 400_000.0;
    let energy = |m: &Motion| 0.5 * m.vel.dot(m.vel) - MU / m.pos.norm();
    let (dt, mut b) = (Dt::parse(1.0).unwrap(), in_orbit(r));
    let e0 = energy(&b.motion);
    let period = core::f64::consts::TAU * (r * r * r / MU).sqrt();
    for _ in 0..period as u64 {
        b = step(&Coasting, &Planet, &b, &(), dt).unwrap();
    }
    let drift = ((energy(&b.motion) - e0) / e0).abs();
    println!("One orbit with nothing but the kernel: energy drift {drift:.1e}, radius error {:.1e} m", (b.motion.pos.norm() - r).abs());
    let source = "Two-body motion: energy and a circular orbit's radius are constants (Kepler; vis-viva)";
    row("Kernel: relative energy drift over one 400 km circular orbit, 1 s steps", 0.0, drift, 1e-11, "", source);
    row("Kernel: radius error after one 400 km circular orbit", 0.0, (b.motion.pos.norm() - r).abs(), 0.01, "m", source);
    assert!(drift < 1e-11 && (b.motion.pos.norm() - r).abs() < 0.01);
}

#[test]
fn a_prograde_burn_raises_the_far_side_of_the_orbit_as_hohmann_says() {
    // The first burn of a Hohmann transfer from a 400 km orbit to 800 km: the far side should reach 800 km.
    let (r1, r2) = (RADIUS + 400_000.0, RADIUS + 800_000.0);
    let delta_v = (MU / r1).sqrt() * ((2.0 * r2 / (r1 + r2)).sqrt() - 1.0);
    let (dt, burn_seconds) = (Dt::parse(0.5).unwrap(), 20.0);
    // Size the burn with the rocket equation, so the tug's own mass loss is part of the check.
    let mut b = tug_in_orbit(r1, 400.0);
    let m1 = b.mass.mass * (-delta_v / TUG.exhaust_velocity).exp();
    let thrust = Burn((b.mass.mass - m1) * TUG.exhaust_velocity / burn_seconds);
    for _ in 0..(burn_seconds / dt.seconds()) as u64 {
        b = step(&TUG, &Planet, &b, &thrust, dt).unwrap();
    }
    let mut highest: f64 = 0.0;
    for _ in 0..12_000 {
        b = step(&TUG, &Planet, &b, &Burn(0.0), dt).unwrap();
        highest = highest.max(b.motion.pos.norm());
    }
    println!("Burn of {delta_v:.1} m/s from 400 km: far side reached {:.1} km, Hohmann says 800.0 km", (highest - RADIUS) / 1000.0);
    row(
        "Kernel: far side after the first Hohmann burn from 400 km (20 s finite burn)",
        800.0,
        (highest - RADIUS) / 1000.0,
        2.0,
        "km",
        "Hohmann transfer, vis-viva equation",
    );
    assert!((highest - r2).abs() < 2_000.0);
}

#[test]
fn the_same_inputs_give_the_same_fingerprint() {
    let run = || {
        (0..500).fold(tug_in_orbit(RADIUS + 400_000.0, 400.0), |b, _| step(&TUG, &Planet, &b, &Burn(3.0), Dt::parse(0.5).unwrap()).unwrap())
    };
    assert_eq!(fingerprint(&run()), fingerprint(&run()));
    assert_ne!(fingerprint(&run()), fingerprint(&tug_in_orbit(RADIUS + 400_000.0, 400.0)));
    // The stores are part of the fingerprint: same motion, different propellant, different print.
    let a = tug_in_orbit(RADIUS, 400.0);
    let b = RigidBody { stores: [399.0], ..a };
    assert_ne!(fingerprint(&a), fingerprint(&b));
}

#[test]
fn a_burn_in_free_space_gives_what_the_rocket_equation_says() {
    // Tsiolkovsky: dv = c ln(m0 / m1), with c the effective exhaust velocity. Constant thrust, all propellant burned.
    let dt = Dt::parse(0.01).unwrap();
    let mut b = tug_in_orbit(RADIUS, 400.0);
    b.motion.vel = v(0.0, 100.0, 0.0);
    let (m0, v0) = (b.mass.mass, b.motion.vel.norm());
    let thrust = Burn(4000.0); // 400 kg / (4000 N / 3000 m/s) = 300 s of burning
    for _ in 0..30_000 {
        b = step(&TUG, &Void, &b, &thrust, dt).unwrap();
        if b.stores[0] <= 1e-9 {
            break;
        }
    }
    let predicted = TUG.exhaust_velocity * (m0 / b.mass.mass).ln();
    let gained = b.motion.vel.norm() - v0;
    let error = (gained - predicted).abs() / predicted;
    println!(
        "Burn of {:.1} kg in free space: {:.4} m/s gained, rocket equation {:.4} m/s for the mass actually burned ({:.1e} relative)",
        m0 - b.mass.mass,
        gained,
        predicted,
        error
    );
    row(
        "Kernel: velocity gained burning 400 kg in free space, relative to the rocket equation",
        0.0,
        error,
        1e-9,
        "",
        "Tsiolkovsky rocket equation",
    );
    assert!(error < 1e-9, "variable-mass integration disagrees with the rocket equation by {error:e}");
    assert!((m0 - b.mass.mass - 400.0).abs() < 0.5);
}

#[test]
fn dumping_mass_without_thrust_changes_neither_velocity_nor_momentum_per_unit_mass() {
    // With thrust already containing the momentum of expelled mass, a mass flow with no force must leave the
    // velocity exactly as it was: adding v dm/dt would accelerate the body here.
    let dt = Dt::parse(0.1).unwrap();
    let mut b = tug_in_orbit(RADIUS, 400.0);
    b.motion.vel = v(10.0, 20.0, 30.0);
    let v0 = b.motion.vel;
    for _ in 0..3000 {
        b = step(&Dump, &Void, &b, &(), dt).unwrap();
    }
    println!("Dumped {:.1} kg with no thrust: velocity change {:.1e} m/s", 400.0 - b.stores[0], (b.motion.vel - v0).norm());
    row(
        "Kernel: velocity change dumping mass with no force",
        0.0,
        (b.motion.vel - v0).norm(),
        0.0,
        "m/s",
        "Newton's second law for a variable-mass body (momentum of the expelled mass is in the thrust)",
    );
    assert!(b.stores[0] < 1.0 && (b.motion.vel - v0).norm() == 0.0);
}

#[test]
fn a_product_of_inertia_couples_roll_and_yaw_and_conserves_angular_momentum() {
    // Torque-free: the angular momentum vector, in inertial axes, and the rotational energy are constants.
    struct Tumbler;
    impl Forces for Tumbler {
        type Controls = ();
        type Stores = [f64; 0];
        fn mass(&self, _: &[f64; 0]) -> MassProps {
            MassProps { mass: 50_000.0, inertia: Inertia::Symmetric { moments: v(3.0e5, 1.3e6, 1.6e6), xz: 2.6e4 } }
        }
        fn load<E: Env>(&self, _: Time, _: &Motion, _: &[f64; 0], _: &(), _: &E) -> Load<[f64; 0]> {
            Load { wrench: Wrench::ZERO, flow: [] }
        }
    }
    let (ix, iy, iz, ixz) = (3.0e5, 1.3e6, 1.6e6, 2.6e4);
    let h_body = |o: V<Body>| v::<Body, f64>(ix * o.x - ixz * o.z, iy * o.y, iz * o.z - ixz * o.x);
    let energy = |o: V<Body>| 0.5 * o.dot(h_body(o));
    let mut b = RigidBody { tick: Tick(0), motion: in_orbit(RADIUS).motion, stores: [], mass: Tumbler.mass(&[]) };
    b.motion.omega = v(0.3, 0.02, 0.0);
    let (h0, e0) = (b.motion.att.apply(h_body(b.motion.omega)), energy(b.motion.omega));
    let mut peak_r: f64 = 0.0;
    for _ in 0..2000 {
        b = step(&Tumbler, &Void, &b, &(), Dt::parse(0.01).unwrap()).unwrap();
        peak_r = peak_r.max(b.motion.omega.z.abs());
    }
    let dh = (b.motion.att.apply(h_body(b.motion.omega)) - h0).norm() / h0.norm();
    let de = ((energy(b.motion.omega) - e0) / e0).abs();
    println!("Torque-free tumble with Ixz: angular momentum drift {dh:.1e}, energy drift {de:.1e}, yaw rate reached {peak_r:.3} rad/s from pure roll");
    let source = "Euler's equations, torque-free: angular momentum (inertial axes) and rotational energy are constants";
    row("Kernel: angular momentum drift, torque-free tumble with Ixz, 20 s", 0.0, dh, 1e-9, "", source);
    row("Kernel: rotational energy drift, torque-free tumble with Ixz, 20 s", 0.0, de, 1e-9, "", source);
    assert!(dh < 1e-9 && de < 1e-9 && peak_r > 1e-3);
}
