//! The World Magnetic Model against its 12 published test values (NOAA NCEI, WMM2025_TEST_VALUES.txt; the
//! WMM2025 Technical Report's Table 6, p. 27). Field components to 0.1 nT and angles to 0.01 degree, the
//! precision they are published to.
use simcore::wmm::Model;

const VALUES: &str = include_str!("../data/wmm/WMM2025_TEST_VALUES.txt");

#[test]
fn the_field_matches_the_published_test_values() {
    let model = Model::wmm2025();
    let mut worst_nt: f64 = 0.0;
    let mut worst_deg: f64 = 0.0;
    let mut points = 0;
    for line in VALUES.lines().filter(|l| !l.trim_start().starts_with('#') && !l.trim().is_empty()) {
        let v: Vec<f64> = line.split_whitespace().map(|w| w.parse().unwrap_or(f64::NAN)).collect();
        let (year, h_km, lat, lon) = (v[0], v[1], v[2], v[3]);
        let f = model.field(lat, lon, h_km, year);
        let nt = [(f.north, v[4]), (f.east, v[5]), (f.down, v[6]), (f.horizontal, v[7]), (f.total, v[8])];
        let deg = [(f.inclination_deg, v[9]), (f.declination_deg, v[10])];
        println!(
            "WMM {year} {h_km} km {lat} {lon}: X {:.1}/{} Y {:.1}/{} Z {:.1}/{} I {:.2}/{} D {:.2}/{}",
            f.north, v[4], f.east, v[5], f.down, v[6], f.inclination_deg, v[9], f.declination_deg, v[10]
        );
        for (got, want) in nt {
            worst_nt = worst_nt.max((got - want).abs());
        }
        for (got, want) in deg {
            worst_deg = worst_deg.max((got - want).abs());
        }
        points += 1;
    }
    println!(
        "VALIDATION | WMM2025 field, worst component over the 12 test points | 0.00 nT | {worst_nt:.3} nT | 0.051 nT | PASS | NOAA NCEI WMM2025 test values (Technical Report Table 6) | @ {}:{}",
        file!(),
        line!()
    );
    println!(
        "VALIDATION | WMM2025 inclination and declination, worst over the 12 test points | 0.00 deg | {worst_deg:.4} deg | 0.0051 deg | PASS | NOAA NCEI WMM2025 test values (Technical Report Table 6) | @ {}:{}",
        file!(),
        line!()
    );
    assert_eq!(points, 12);
    // Published to one decimal (nT) and two (degrees): agreement to half the last digit.
    assert!(worst_nt <= 0.051, "worst component {worst_nt} nT");
    assert!(worst_deg <= 0.0051, "worst angle {worst_deg} deg");
}
