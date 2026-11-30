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
