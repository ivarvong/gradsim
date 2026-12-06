//! The orbit sandbox: a coast keeps its circle, a Hohmann burn raises the far side, a replay matches.
use simcore::orbit::{self, Axis, Burn};

#[test]
fn a_circular_coast_holds_its_radius_and_replays() {
    let alt = 400_000.0;
    let start = orbit::spawn(alt, orbit::circular_speed(alt), 0.0, 400.0).unwrap();
    let energy = orbit::readout(&start).energy;
    let radius = orbit::readout(&start).radius;
    let period = std::f64::consts::TAU * simcore::num::sqrt(radius * radius * radius / orbit::MU);
    let steps = period.round() as u64;
    let end = orbit::step_n(&start, Burn::COAST, steps).unwrap();
    let got = orbit::readout(&end);
    let drift = ((got.energy - energy) / energy).abs();
    let radius_error = (got.radius - (orbit::RADIUS + alt)).abs();
    println!("orbit coast: {steps} steps of {} s, energy drift {drift:.3e}, radius error {radius_error:.3e} m", orbit::DT_SECONDS);
    assert!(drift < 1e-8, "{drift}");
    assert!(radius_error < 1.0, "{radius_error}");
    let again = orbit::replay(&start, &[(steps, Burn::COAST)]).unwrap();
    assert_eq!(orbit::fingerprint_of(&end), orbit::fingerprint_of(&again));
    assert_ne!(orbit::fingerprint_of(&start), orbit::fingerprint_of(&end));
}

#[test]
fn a_hohmann_burn_raises_the_far_side() {
    let (alt1, alt2) = (400_000.0, 800_000.0);
    let start = orbit::spawn(alt1, orbit::circular_speed(alt1), 0.0, 400.0).unwrap();
    let thrust = orbit::hohmann_thrust(alt1, alt2, 400.0, 20.0);
    let burn = Burn { thrust_n: thrust, axis: Axis::Prograde };
    let mut sandbox = orbit::step_n(&start, burn, 20).unwrap();
    let mut highest = 0.0_f64;
    for _ in 0..8_000 {
        sandbox = orbit::step_n(&sandbox, Burn::COAST, 1).unwrap();
        highest = highest.max(orbit::readout(&sandbox).radius);
    }
    let reached = (highest - orbit::RADIUS) / 1000.0;
    println!("orbit hohmann: {thrust:.1} N for 20 s, far side {reached:.2} km (800 km asked)");
    assert!((highest - (orbit::RADIUS + alt2)).abs() < 5_000.0, "{reached}");
    let replayed = orbit::replay(&start, &[(20, burn), (8_000, Burn::COAST)]).unwrap();
    assert_eq!(orbit::fingerprint_of(&sandbox), orbit::fingerprint_of(&replayed));
}

#[test]
fn a_bad_spawn_is_refused() {
    assert!(matches!(orbit::spawn(f64::NAN, 1.0, 0.0, 0.0), Err(orbit::OrbitError::NotFinite)));
    assert!(matches!(orbit::spawn(-10.0, 1.0, 0.0, 0.0), Err(orbit::OrbitError::Altitude)));
    assert!(matches!(orbit::spawn(400_000.0, -1.0, 0.0, 0.0), Err(orbit::OrbitError::Speed)));
    assert!(matches!(orbit::spawn(400_000.0, 100.0, 120.0, 0.0), Err(orbit::OrbitError::FlightPath)));
    assert!(matches!(orbit::parse_burn(-1.0, 1), Err(orbit::OrbitError::Thrust)));
    assert!(matches!(orbit::parse_burn(1.0, 9), Err(orbit::OrbitError::Axis)));
}

/// Free space: no gravity, no air, no ground. The rocket equation is exact here.
struct FreeSpace;

impl simcore::env::Env for FreeSpace {
    fn gravity(
        &self,
        _: simcore::time::Time,
        _: simcore::frames::V<simcore::frames::Inertial>,
    ) -> simcore::frames::V<simcore::frames::Inertial> {
        simcore::frames::V::ZERO
    }
    fn atmosphere(&self, _: simcore::time::Time, _: simcore::frames::V<simcore::frames::Inertial>) -> simcore::env::Atmosphere {
        simcore::env::Atmosphere::Vacuum
    }
    fn surface(&self, t: simcore::time::Time, pos: simcore::frames::V<simcore::frames::Inertial>) -> simcore::env::SurfaceProbe {
        orbit::PointMass.surface(t, pos)
    }
    fn locate(&self, t: simcore::time::Time, pos: simcore::frames::V<simcore::frames::Inertial>) -> simcore::env::Local {
        orbit::PointMass.locate(t, pos)
    }
    fn place(&self, t: simcore::time::Time, at: simcore::env::Geodetic, altitude: f64) -> simcore::frames::V<simcore::frames::Inertial> {
        orbit::PointMass.place(t, at, altitude)
    }
}

#[test]
fn a_burn_to_an_empty_tank_stops_at_dry_mass_and_matches_the_rocket_equation() {
    // 7 kN empties 400 kg in 171.43 s: inside tick 172, not on a tick boundary.
    let (propellant, thrust) = (400.0, 7_000.0);
    let burn = Burn { thrust_n: thrust, axis: Axis::Prograde };
    let empties = propellant * orbit::EXHAUST_VELOCITY / thrust;
    assert!(empties.fract() > 0.1 && empties.fract() < 0.9, "{empties}");
    let ideal = orbit::EXHAUST_VELOCITY * simcore::num::ln((orbit::DRY_KG + propellant) / orbit::DRY_KG);

    // In free space, from rest relative to the start speed: the speed gained is the rocket equation's.
    let start = orbit::spawn(400_000.0, 100.0, 0.0, propellant).unwrap();
    let mut body = start.body;
    for tick in 0..200 {
        body = orbit::advance(&FreeSpace, &body, &burn, start.dt).unwrap();
        assert!(body.stores[0] >= 0.0, "tick {tick}: propellant {}", body.stores[0]);
        assert!(body.mass.mass >= orbit::DRY_KG, "tick {tick}: mass {}", body.mass.mass);
        assert_eq!(body.mass.mass, orbit::DRY_KG + body.stores[0], "tick {tick}");
    }
    assert_eq!(body.stores[0], 0.0);
    assert_eq!(body.mass.mass, orbit::DRY_KG);
    assert_eq!(body.tick.0, 200);
    let gained = body.motion.vel.norm() - 100.0;
    println!(
        "orbit depletion: {thrust} N empties {propellant} kg at {empties:.3} s; gained {gained:.6} m/s against the rocket equation's {ideal:.6} ({:.1e} relative)",
        ((gained - ideal) / ideal).abs()
    );
    assert!(((gained - ideal) / ideal).abs() < 1e-9, "{gained} against {ideal}");

    // In orbit: never below dry mass at any tick, the tank ends exactly empty, an engine left on after that is a
    // coast to the bit, and the replay matches.
    let start = orbit::spawn(400_000.0, orbit::circular_speed(400_000.0), 0.0, propellant).unwrap();
    let mut sandbox = start;
    let mut least = f64::INFINITY;
    for _ in 0..180 {
        sandbox = orbit::step_n(&sandbox, burn, 1).unwrap();
        least = least.min(orbit::readout(&sandbox).propellant);
        assert!(orbit::readout(&sandbox).mass >= orbit::DRY_KG);
    }
    assert_eq!(least, 0.0);
    assert_eq!(orbit::readout(&sandbox).mass, orbit::DRY_KG);
    let on = orbit::step_n(&sandbox, burn, 500).unwrap();
    let off = orbit::step_n(&sandbox, Burn::COAST, 500).unwrap();
    assert_eq!(orbit::fingerprint_of(&on), orbit::fingerprint_of(&off));
    let replayed = orbit::replay(&start, &[(180, burn), (500, Burn::COAST)]).unwrap();
    assert_eq!(orbit::fingerprint_of(&off), orbit::fingerprint_of(&replayed));

    // The case seen in the page: a tank that a whole tick would overdraw. 0.22 kg below empty before the fix.
    let small = orbit::spawn(400_000.0, orbit::circular_speed(400_000.0), 0.0, 1.0).unwrap();
    let after = orbit::step_n(&small, Burn { thrust_n: 3_660.0, axis: Axis::Prograde }, 1).unwrap();
    assert_eq!(orbit::readout(&after).propellant, 0.0);
}
