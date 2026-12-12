//! The O-320-D2J against the 172P's handbook and the engine's operator's manual: the cruise table's fuel flows at the
//! recommended lean mixture, and the engine's temperatures and pressures in cruise.
#![allow(clippy::disallowed_methods)] // tests compare, they do not need bit-portability
mod common;
use common::*;
use simcore::air::{self, Standard};
use simcore::c172::engine::{Condition, EngineOutput, Intake, RPM};
use simcore::controls::Controls;

#[derive(Clone, Copy, PartialEq)]
enum Expect {
    Pass,
    Calibration,
    /// A known miss: the row is reported, and the test fails if it starts to pass (update the README then).
    Miss,
}

fn check(item: &str, published: f64, modelled: f64, tolerance: f64, relative: bool, expect: Expect, unit: &str, source: &str) {
    let error = if relative { (modelled - published).abs() / published.abs() } else { (modelled - published).abs() };
    let pass = error <= tolerance;
    let tol = if relative { format!("{:.0} %", tolerance * 100.0) } else { format!("{tolerance} {unit}") };
    let word = match (expect, pass) {
        (Expect::Calibration, true) => "CALIBRATION",
        (Expect::Calibration, false) => "CALIBRATION (off)",
        (_, true) => "PASS",
        (_, false) => "MISS",
    };
    println!("VALIDATION | {item} | {published:.2} {unit} | {modelled:.2} {unit} | {tol} | {word} | {source}");
    match expect {
        Expect::Pass | Expect::Calibration => assert!(pass, "{item}: modelled {modelled} against {published} beyond {tol}"),
        Expect::Miss => assert!(!pass, "{item} now passes: update the README table and declare it a pass"),
    }
}

fn controls(throttle: f64, mixture: f64) -> Controls {
    let mut u = analog(0.0, 0.0, 0.0, throttle);
    u.mixture = Controls::from_analog([0.0, 0.0, 0.0, 0.0, mixture, 0.0]).unwrap().throttle;
    u
}

const GPH: f64 = 3600.0 / simcore::c172::mass::GALLON_KG;

/// POH fig. 5-8 (172P, 2400 lb, recommended lean mixture, speed fairings): pressure altitude (ft), rpm, then for 20 C
/// below standard, standard and 20 C above: percent of 160 hp, KTAS, gal/h (`None` where the table has a dash).
type Cell = Option<(f64, f64, f64)>;
const TABLE: [(f64, f64, [Cell; 3]); 32] = [
    (2000.0, 2500.0, [None, Some((76.0, 114.0, 8.5)), Some((72.0, 114.0, 8.1))]),
    (2000.0, 2400.0, [Some((72.0, 110.0, 8.1)), Some((69.0, 109.0, 7.7)), Some((65.0, 108.0, 7.3))]),
    (2000.0, 2300.0, [Some((65.0, 104.0, 7.3)), Some((62.0, 103.0, 6.9)), Some((59.0, 102.0, 6.6))]),
    (2000.0, 2200.0, [Some((58.0, 99.0, 6.6)), Some((55.0, 97.0, 6.3)), Some((53.0, 96.0, 6.1))]),
    (2000.0, 2100.0, [Some((52.0, 92.0, 6.0)), Some((50.0, 91.0, 5.8)), Some((48.0, 89.0, 5.7))]),
    (4000.0, 2550.0, [None, Some((76.0, 117.0, 8.5)), Some((72.0, 116.0, 8.1))]),
    (4000.0, 2500.0, [Some((77.0, 115.0, 8.6)), Some((73.0, 114.0, 8.1)), Some((69.0, 113.0, 7.7))]),
    (4000.0, 2400.0, [Some((69.0, 109.0, 7.8)), Some((65.0, 108.0, 7.3)), Some((62.0, 107.0, 7.0))]),
    (4000.0, 2300.0, [Some((62.0, 104.0, 7.0)), Some((59.0, 102.0, 6.6)), Some((57.0, 101.0, 6.4))]),
    (4000.0, 2200.0, [Some((56.0, 98.0, 6.3)), Some((54.0, 96.0, 6.1)), Some((51.0, 94.0, 5.9))]),
    (4000.0, 2100.0, [Some((51.0, 91.0, 5.8)), Some((48.0, 89.0, 5.7)), Some((47.0, 88.0, 5.5))]),
    (6000.0, 2600.0, [None, Some((77.0, 119.0, 8.6)), Some((72.0, 118.0, 8.1))]),
    (6000.0, 2500.0, [Some((73.0, 114.0, 8.2)), Some((69.0, 113.0, 7.8)), Some((66.0, 112.0, 7.4))]),
    (6000.0, 2400.0, [Some((66.0, 108.0, 7.4)), Some((63.0, 107.0, 7.0)), Some((60.0, 106.0, 6.7))]),
    (6000.0, 2300.0, [Some((60.0, 103.0, 6.7)), Some((57.0, 101.0, 6.4)), Some((55.0, 99.0, 6.2))]),
    (6000.0, 2200.0, [Some((54.0, 96.0, 6.1)), Some((52.0, 95.0, 5.9)), Some((50.0, 92.0, 5.8))]),
    (6000.0, 2100.0, [Some((49.0, 90.0, 5.7)), Some((47.0, 88.0, 5.5)), Some((46.0, 86.0, 5.5))]),
    (8000.0, 2650.0, [None, Some((77.0, 121.0, 8.6)), Some((73.0, 120.0, 8.1))]),
    (8000.0, 2600.0, [Some((77.0, 119.0, 8.7)), Some((73.0, 118.0, 8.2)), Some((69.0, 117.0, 7.8))]),
    (8000.0, 2500.0, [Some((70.0, 113.0, 7.8)), Some((66.0, 112.0, 7.4)), Some((63.0, 111.0, 7.1))]),
    (8000.0, 2400.0, [Some((63.0, 108.0, 7.1)), Some((60.0, 106.0, 6.7)), Some((58.0, 104.0, 6.5))]),
    (8000.0, 2300.0, [Some((57.0, 101.0, 6.4)), Some((55.0, 100.0, 6.2)), Some((53.0, 97.0, 6.0))]),
    (8000.0, 2200.0, [Some((52.0, 95.0, 6.0)), Some((50.0, 93.0, 5.8)), Some((49.0, 91.0, 5.7))]),
    (10000.0, 2600.0, [Some((74.0, 118.0, 8.3)), Some((70.0, 117.0, 7.8)), Some((66.0, 115.0, 7.4))]),
    (10000.0, 2500.0, [Some((67.0, 112.0, 7.5)), Some((64.0, 111.0, 7.1)), Some((61.0, 109.0, 6.8))]),
    (10000.0, 2400.0, [Some((61.0, 106.0, 6.8)), Some((58.0, 105.0, 6.5)), Some((56.0, 102.0, 6.3))]),
    (10000.0, 2300.0, [Some((55.0, 100.0, 6.3)), Some((53.0, 98.0, 6.0)), Some((51.0, 96.0, 5.9))]),
    (10000.0, 2200.0, [Some((50.0, 93.0, 5.8)), Some((49.0, 91.0, 5.7)), Some((47.0, 89.0, 5.6))]),
    (12000.0, 2550.0, [Some((67.0, 114.0, 7.5)), Some((64.0, 112.0, 7.1)), Some((61.0, 111.0, 6.9))]),
    (12000.0, 2500.0, [Some((64.0, 111.0, 7.2)), Some((61.0, 109.0, 6.8)), Some((59.0, 107.0, 6.6))]),
    (12000.0, 2400.0, [Some((59.0, 105.0, 6.6)), Some((56.0, 103.0, 6.3)), Some((54.0, 100.0, 6.1))]),
    (12000.0, 2300.0, [Some((53.0, 98.0, 6.1)), Some((51.0, 96.0, 5.9)), Some((50.0, 94.0, 5.8))]),
];

/// At this point, the engine with the throttle set for `hp`, as the mixture lever moves: (lever, output) where the
/// power is reachable.
fn sweep(intake: &Intake, rpm: f64, hp: f64) -> Vec<(f64, EngineOutput)> {
    let veh = vehicle();
    let e = &veh.data.engine;
    let w = rpm / RPM;
    (0..=400)
        .filter_map(|k| {
            let m = 0.2 + 0.8 * k as f64 / 400.0;
            if e.evaluate(w, &controls(1.0, m), intake).brake_power / 745.7 < hp {
                return None;
            }
            let (mut lo, mut hi) = (0.0, 1.0);
            for _ in 0..40 {
                let mid = 0.5 * (lo + hi);
                if e.evaluate(w, &controls(mid, m), intake).brake_power / 745.7 < hp {
                    lo = mid
                } else {
                    hi = mid
                }
            }
            Some((m, e.evaluate(w, &controls(0.5 * (lo + hi), m), intake)))
        })
        .collect()
}

/// The fuel flow (gal/h) at the POH's recommended lean mixture: the lever leaned to peak EGT, then enriched until the
/// EGT is `rich_of_peak` kelvin below the peak. `None` when the power cannot be made.
fn recommended_lean(intake: &Intake, rpm: f64, hp: f64, rich_of_peak: f64) -> Option<(f64, f64, f64)> {
    let runs = sweep(intake, rpm, hp);
    let (peak_at, peak) = runs.iter().enumerate().max_by(|a, b| a.1 .1.egt.total_cmp(&b.1 .1.egt))?;
    let target = peak.1.egt - rich_of_peak;
    // Richer: a larger lever. The first lever past the peak whose EGT falls to the target.
    let rich = runs[peak_at..].windows(2).find(|w| w[0].1.egt >= target && w[1].1.egt < target)?;
    let f = (rich[0].1.egt - target) / (rich[0].1.egt - rich[1].1.egt);
    let flow = rich[0].1.fuel_flow + f * (rich[1].1.fuel_flow - rich[0].1.fuel_flow);
    let phi = rich[0].1.phi + f * (rich[1].1.phi - rich[0].1.phi);
    Some((flow * GPH, phi, peak.1.fuel_flow * GPH))
}

#[test]
fn the_cruise_table_fuel_flows_at_the_recommended_lean_mixture() {
    let st = Standard::new();
    let mut errors: [Vec<f64>; 3] = Default::default();
    let mut at_peak: [Vec<f64>; 3] = Default::default();
    let mut unreachable = 0;
    let mut worst: [(f64, String); 3] = Default::default();
    for (ft, rpm, cells) in TABLE.iter() {
        let h = ft * FT;
        let p = st.pressure_at(h);
        for (col, cell) in cells.iter().enumerate() {
            let Some((percent, ktas, gph)) = cell else { continue };
            let t = st.temperature_at(h) + [-20.0, 0.0, 20.0][col];
            let rho = p / (air::R * t);
            let v = ktas * KT;
            let intake = Intake {
                pressure: p,
                temperature: t,
                qbar: 0.5 * rho * v * v,
                fuel: true,
                failed: false,
                ice: 0.0,
                condition: Condition::NORMAL,
            };
            let hp = 160.0 * percent / 100.0;
            // Recommended lean: 50 F (27.8 K) rich of peak EGT (POH sec. 4, Cruise; recalled).
            let got = recommended_lean(&intake, *rpm, hp, 50.0 / 1.8);
            let Some((flow, phi, peak)) = got else {
                println!("CRUISE {ft:>6.0} ft {rpm:.0} rpm col {col}: {percent:.0} % not reachable at full throttle");
                unreachable += 1;
                continue;
            };
            let err = (flow - gph) / gph;
            println!(
                "CRUISE {ft:>6.0} ft {rpm:.0} rpm {:+3.0} C: {percent:.0} % | POH {gph:.1} gal/h | model {flow:.2} (phi {phi:.3}; at peak EGT {peak:.2}) | {:+.1} %",
                [-20.0, 0.0, 20.0][col],
                err * 100.0
            );
            if err.abs() > worst[col].0.abs() {
                worst[col] = (err, format!("{ft:.0} ft {rpm:.0} rpm"));
            }
            errors[col].push(err);
            at_peak[col].push((peak - gph) / gph);
        }
    }
    let cells: usize = TABLE.iter().map(|r| r.2.iter().flatten().count()).sum();
    // The cells whose power the engine cannot make at full throttle (the altitude lapse; README, known defect 7).
    check(
        &format!("Cruise table cells whose power the engine makes at full throttle, of {cells}"),
        cells as f64,
        (cells - unreachable) as f64,
        0.0,
        false,
        Expect::Miss,
        "",
        "POH 172P fig. 5-8 p. 5-18 (docs/sources)",
    );
    for (col, name) in ["20 C below standard", "standard temperature", "20 C above standard"].iter().enumerate() {
        let e = &errors[col];
        let mean = e.iter().sum::<f64>() / e.len() as f64;
        let peak = at_peak[col].iter().sum::<f64>() / e.len() as f64;
        println!(
            "CRUISE SUMMARY {name}: {} cells, mean {:+.1} % at 50 F rich of peak, {:+.1} % at peak EGT, worst {:+.1} % at {}",
            e.len(),
            mean * 100.0,
            peak * 100.0,
            worst[col].0 * 100.0,
            worst[col].1
        );
        check(
            &format!("Cruise fuel flow at the table's power and rpm, leaned 50 F rich of peak EGT, {name}: mean over {} cells", e.len()),
            0.0,
            mean * 100.0,
            8.0,
            false,
            Expect::Miss,
            "%",
            "POH 172P fig. 5-8 p. 5-18 (docs/sources); recommended lean 50 F rich of peak EGT (POH sec. 4, recalled)",
        );
    }
}
