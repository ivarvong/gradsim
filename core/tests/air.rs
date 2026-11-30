//! The 1976 standard atmosphere against its own printed tables (NOAA-S/T 76-1562, Table I, metric units:
//! printed pages 57-66 of the NASA reprint, NTRS 19770009539), and the gas-dynamic helpers against
//! closed-form values.
#![allow(clippy::disallowed_methods)] // tests compare, they do not need bit-portability
use simcore::air::{self, geopotential, normal_shock_recovery, pitot_pressure_ratio, standard, total_pressure_ratio};

/// (geometric altitude m, T K, p Pa, rho kg/m^3) as printed. Rows given by geopotential altitude in the
/// table are converted to geometric with the standard's own relation (the table prints both columns).
const TABLE_I: [(f64, f64, f64, f64); 9] = [
    (0.0, 288.150, 101_325.0, 1.2250),
    (19_057.0, 216.650, 6_410.0, 1.0307e-1), // H 19 000 m (Z 19 057)
    (20_063.0, 216.650, 5_474.8, 8.8035e-2), // H 20 000 m (Z 20 063)
    (27_000.0, 223.536, 1_879.9, 2.9298e-2),
    (28_000.0, 224.527, 1_616.1, 2.5076e-2),
    (30_000.0, 226.509, 1_197.0, 1.8410e-2),
    (31_000.0, 227.500, 1_031.2, 1.5792e-2),
    (60_572.0, 245.450, 20.314, 2.8832e-4), // H 60 000 m
    (70_779.0, 217.450, 4.6342, 7.4243e-5), // H 70 000 m
];

#[test]
fn the_1976_standard_atmosphere_matches_its_printed_table() {
    let mut worst: (f64, f64, f64) = (0.0, 0.0, 0.0);
    for (z, t, p, rho) in TABLE_I {
        let a = standard(z).unwrap();
        // The printed geometric altitudes of geopotential rows are rounded to the metre: allow for that.
        let dt = (a.temperature - t).abs();
        let dp = ((a.pressure - p) / p).abs();
        let drho = ((a.density - rho) / rho).abs();
        println!(
            "z {z:>6} m: T {:.3} K (table {t}), p {:.5e} Pa (table {p:.5e}), rho {:.5e} (table {rho:.5e})",
            a.temperature, a.pressure, a.density
        );
        worst = (worst.0.max(dt), worst.1.max(dp), worst.2.max(drho));
    }
    println!(
        "1976 atmosphere against NOAA-S/T 76-1562 Table I: worst |dT| {:.3} K, |dp|/p {:.1e}, |drho|/rho {:.1e}",
        worst.0, worst.1, worst.2
    );
    assert!(worst.0 < 0.01 && worst.1 < 3e-4 && worst.2 < 3e-4);
    assert!(standard(86_001.0).is_none());
    assert!((geopotential(20_063.0) - 20_000.0).abs() < 1.0);
}

#[test]
fn viscosity_speed_of_sound_and_total_conditions() {
    // Sea level: mu = 1.7894e-5 Pa s, a = 340.294 m/s (NOAA-S/T 76-1562 Table III at 0 m).
    let sl = standard(0.0).unwrap();
    assert!((sl.viscosity() - 1.7894e-5).abs() < 1e-8);
    assert!((sl.speed_of_sound() - 340.294).abs() < 1e-3);
    // Isentropic total pressure at Mach 1: 1.89293 (NACA Report 1135 table I).
    assert!((total_pressure_ratio(1.0) - 1.892_929).abs() < 1e-5);
    // Normal shock at Mach 2: p02/p01 = 0.72087; pitot/static 5.6404 (NACA Report 1135 table II).
    assert!((normal_shock_recovery(2.0) - 0.720_87).abs() < 1e-5);
    assert!((pitot_pressure_ratio(2.0) - 5.6404).abs() < 1e-3);
    assert!((air::equivalent_airspeed(air::RHO0 / 4.0, 200.0) - 100.0).abs() < 1e-9);
}
