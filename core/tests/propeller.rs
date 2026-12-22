//! The propeller against measurement: the 172P handbook's cruise table for the power it absorbs in flight, and NACA
//! TR 640's two-blade Clark Y propeller for the blade-element code and the stalled blade.
//!
//! What is fitted to what, so that no fitted number is counted as a pass:
//! - the blade's pitch datum to the mean of the handbook's thirty cruise points (CALIBRATION); the scatter about
//!   that mean is not fitted (PASS);
//! - nothing to TR 640 where its blades are attached (PASS);
//! - the stalled section (maximum lift and how long it is held) to TR 640's thrust where its blades are stalled
//!   (CALIBRATION), and the stalled drag to the 172's static rpm (`c172_validation.rs`), which leaves the power in
//!   TR 640's stalled range under the measurement by a declared amount.
#![allow(clippy::disallowed_methods)] // a validation: comparisons, not bit-portable state
mod common;
use common::*;
use simcore::air::Standard;
use simcore::c172::engine::RPM;
use simcore::c172::propeller::{Propeller, PITCH_DATUM_DEG};
use simcore::frames::v;
use simcore::sr71::table::Table;

#[track_caller] // the row names the line that declared it (scripts/validation.mjs links it)
fn row(item: &str, published: f64, modelled: f64, tolerance: f64, fitted: bool, source: &str) {
    let at = std::panic::Location::caller();
    let pass = (modelled - published).abs() <= tolerance;
    let word = match (fitted, pass) {
        (true, true) => "CALIBRATION",
        (true, false) => "CALIBRATION (off)",
        (false, true) => "PASS",
        (false, false) => "MISS",
    };
    println!("VALIDATION | {item} | {published:.4}  | {modelled:.4}  | {tolerance}  | {word} | {source} | @ {}:{}", at.file(), at.line());
    assert!(pass, "{item}: modelled {modelled} against {published} beyond {tolerance}");
}

/// The 172P handbook's cruise table, standard temperature column (figure 5-8, page 5-18; NTSB docket item 40478291,
/// `docs/sources/`): pressure altitude (ft), rpm, per cent of 160 bhp, KTAS.
const POH_CRUISE: [(f64, f64, f64, f64); 30] = [
    (2000.0, 2500.0, 76.0, 114.0),
    (2000.0, 2400.0, 69.0, 109.0),
    (2000.0, 2300.0, 62.0, 103.0),
    (2000.0, 2200.0, 55.0, 97.0),
    (2000.0, 2100.0, 50.0, 91.0),
    (4000.0, 2550.0, 76.0, 117.0),
    (4000.0, 2500.0, 73.0, 114.0),
    (4000.0, 2400.0, 65.0, 108.0),
    (4000.0, 2300.0, 59.0, 102.0),
    (4000.0, 2200.0, 54.0, 96.0),
    (4000.0, 2100.0, 48.0, 89.0),
    (6000.0, 2600.0, 77.0, 119.0),
    (6000.0, 2500.0, 69.0, 113.0),
    (6000.0, 2400.0, 63.0, 107.0),
    (6000.0, 2300.0, 57.0, 101.0),
    (6000.0, 2200.0, 52.0, 95.0),
    (6000.0, 2100.0, 47.0, 88.0),
    (8000.0, 2650.0, 77.0, 121.0),
    (8000.0, 2600.0, 73.0, 118.0),
    (8000.0, 2500.0, 66.0, 112.0),
    (8000.0, 2400.0, 60.0, 106.0),
    (8000.0, 2300.0, 55.0, 100.0),
    (8000.0, 2200.0, 50.0, 93.0),
    (10000.0, 2600.0, 70.0, 117.0),
    (10000.0, 2500.0, 64.0, 111.0),
    (10000.0, 2400.0, 58.0, 105.0),
    (10000.0, 2300.0, 53.0, 98.0),
    (10000.0, 2200.0, 49.0, 91.0),
    (12000.0, 2550.0, 64.0, 112.0),
    (12000.0, 2500.0, 61.0, 109.0),
];

/// At each row of the handbook's cruise table (its rpm, true airspeed and height) the propeller's shaft power over
/// the power the handbook gives there, less one: mean and root mean square.
#[test]
fn the_power_absorbed_at_the_handbooks_cruise_points() {
    let veh = vehicle();
    let st = Standard::new();
    let (mut sum, mut squares) = (0.0, 0.0);
    for (ft, rpm, percent, ktas) in POH_CRUISE {
        let h = ft * FT;
        let (p, t) = (st.pressure_at(h), st.temperature_at(h));
        let rho = p / (287.052_87 * t);
        let sound = (1.4 * 287.052_87 * t).sqrt();
        let w = rpm / RPM;
        let out = veh.propeller.evaluate(w, rho, sound, v(ktas * KT, 0.0, 0.0));
        let ratio = out.torque * w / (percent / 100.0 * 160.0 * 745.699_9) - 1.0;
        sum += ratio;
        squares += ratio * ratio;
    }
    let n = POH_CRUISE.len() as f64;
    let (mean, rms) = (sum / n, (squares / n).sqrt());
    let src = "C172P POH fig. 5-8, p. 5-18 (NTSB docket item 40478291)";
    row("Propeller shaft power over the handbook's at its 30 cruise points, mean (pitch datum fitted)", 1.0, 1.0 + mean, 0.02, true, src);
    row("The same, root-mean-square scatter over the 30 points", 0.0, rms, 0.05, false, src);
}

/// NACA TR 640's two-blade Clark Y propeller 5868-9 (figure 2: blade width b/D and pitch p/D against r/R, read from
/// the chart), set to `setting` degrees at 0.75 R, as a `Propeller` of the model's radius (the coefficients do not
/// depend on size). The model adds the 172's pitch datum to every blade table, so it is taken off here.
fn tr640_propeller(setting: f64) -> Propeller {
    let width =
        [(0.2, 0.045), (0.3, 0.060), (0.4, 0.069), (0.5, 0.075), (0.6, 0.0725), (0.7, 0.066), (0.8, 0.056), (0.9, 0.041), (1.0, 0.025)];
    let pitch = [(0.2, 0.50), (0.3, 0.58), (0.4, 0.63), (0.5, 0.64), (0.6, 0.64), (0.7, 0.64), (0.8, 0.64), (0.9, 0.64), (1.0, 0.64)];
    let pi = core::f64::consts::PI;
    let at75 = (0.64f64 / (pi * 0.75)).atan().to_degrees();
    let chord: Vec<(f64, f64)> = width.iter().map(|(x, b)| (*x, 2.0 * b)).collect();
    let beta: Vec<(f64, f64)> =
        pitch.iter().map(|(x, p): &(f64, f64)| (*x, (p / (pi * x)).atan().to_degrees() + setting - at75 - PITCH_DATUM_DEG)).collect();
    Propeller { chord: Table::new(&chord).unwrap(), beta_deg: Table::new(&beta).unwrap(), hub: v(0.0, 0.0, 0.0) }
}

/// Thrust and power coefficients at advance ratio `j`. The tunnel ran its 10 ft propellers at up to 1,000 rpm, a
/// tip Mach number of 0.47; the model's 75 in at 1,600 rpm has the same tip speed.
fn coefficients(prop: &Propeller, j: f64) -> (f64, f64) {
    let (rho, sound) = (1.225, 340.3);
    let w = 1600.0 / RPM;
    let n = w / (2.0 * core::f64::consts::PI);
    let d: f64 = 75.0 * 0.0254;
    let out = prop.evaluate(w, rho, sound, v(j * n * d, 0.0, 0.0));
    (out.thrust / (rho * n * n * d.powi(4)), out.torque * w / (rho * n * n * n * d.powi(5)))
}

/// TR 640 figures 8 (C_T) and 6 (C_P), propeller 5868-9, read from the charts' solid (measured) curves: blade angle
/// at 0.75 R, then (J, C_T, C_P). `ATTACHED` are points above each curve's knee; `STALLED` below it.
type Chart = [(f64, [(f64, f64, f64); 2]); 3];
const ATTACHED: Chart = [
    (15.0, [(0.4, 0.062, 0.037), (0.6, 0.032, 0.026)]),
    (20.0, [(0.6, 0.068, 0.054), (0.8, 0.037, 0.036)]),
    (25.0, [(0.8, 0.072, 0.068), (1.0, 0.042, 0.045)]),
];
const STALLED: Chart = [
    (15.0, [(0.2, 0.088, 0.041), (0.2, 0.088, 0.041)]),
    (20.0, [(0.2, 0.104, 0.064), (0.4, 0.095, 0.060)]),
    (25.0, [(0.4, 0.106, 0.089), (0.6, 0.098, 0.082)]),
];

/// The worst difference from the chart in thrust coefficient, then the worst in power coefficient as a fraction.
fn worst(points: &Chart) -> (f64, f64) {
    let (mut thrust, mut power) = (0.0f64, 0.0f64);
    for (setting, at) in points {
        let prop = tr640_propeller(*setting);
        for (j, ct, cp) in at {
            let (mt, mp) = coefficients(&prop, *j);
            println!("RESULT TR 640 {setting} deg J {j}: C_T {mt:.4} ({ct}), C_P {mp:.4} ({cp})");
            thrust = thrust.max((mt - ct).abs());
            power = power.max((mp / cp - 1.0).abs());
        }
    }
    (thrust, power)
}

#[test]
fn the_blade_element_code_against_a_measured_propeller() {
    let src = "NACA TR 640 figs 2, 6, 8 (propeller 5868-9, Clark Y, 2 blades; charts read to about 0.002)";
    let (thrust, power) = worst(&ATTACHED);
    row("TR 640 propeller at 15, 20, 25 deg, blades attached: worst error in C_T (nothing fitted)", 0.0, thrust, 0.005, false, src);
    row("The same: worst error in C_P, as a fraction (nothing fitted)", 0.0, power, 0.10, false, src);
    let (thrust, power) = worst(&STALLED);
    row("TR 640 propeller, blades stalled: worst error in C_T (section c_l max and plateau fitted)", 0.0, thrust, 0.008, true, src);
    // The stalled drag is fitted to the 172's static rpm instead, and that leaves this short: declared.
    row("The same: worst error in C_P, as a fraction (stalled drag fitted to the 172's static rpm)", 0.0, power, 0.10, true, src);
}

/// Chen's static pull on a 172 was 465 lbf (the propeller's comment gives the aircraft). The model's static thrust
/// at the full-throttle static rpm is a prediction: neither it nor the rpm at which it is evaluated is fitted to it.
#[test]
fn static_thrust_coefficient() {
    let veh = vehicle();
    let (rho, sound) = (1.225, 340.3);
    let w = 2360.0 / RPM;
    let out = veh.propeller.evaluate(w, rho, sound, v(0.0, 0.0, 0.0));
    println!("RESULT static at 2360 rpm: thrust {:.0} lbf, shaft power {:.1} bhp", out.thrust / 4.448_22, out.torque * w / 745.699_9);
    row(
        "Static thrust at 2,360 rpm, sea level, lbf",
        465.0,
        out.thrust / 4.448_22,
        70.0,
        false,
        "Chen's static pull on a 172 (ZS-MWL, O-320, McCauley 1C160), as cited in propeller.rs; unverified here",
    );
}

/// The model's maximum section lift falls with Mach number at 1.6 per unit (`propeller::CL_MAX_MACH`, NACA TN 1044:
/// wings in flight). Full-scale propellers measured in the static and take-off range show almost none of that: NACA
/// TR 684 (Hartman and Biermann 1940) figs. 5 and 6, propeller at 17.5 deg, static C_T 0.100 at tip Mach 0.35 and
/// about 0.102 at 0.68; TR 639 figs. 9 and 10, C_T at J 0.2 the same from 628 to 942 ft/s tip speed. A declared
/// row: the penalty is what holds the 172's static thrust coefficient near 0.095 (without it 0.116 at 1,600 rpm),
/// so removing it needs the stalled section refitted with it; printed, not asserted, so the choice is visible.
#[test]
fn static_thrust_against_tip_mach() {
    let prop = tr640_propeller(17.5);
    let d: f64 = 75.0 * 0.0254;
    let static_ct = |tip_mach: f64| {
        let (rho, sound) = (1.225, 340.3);
        let n = tip_mach * sound / (core::f64::consts::PI * d);
        let w = n * 2.0 * core::f64::consts::PI;
        prop.evaluate(w, rho, sound, v(0.0, 0.0, 0.0)).thrust / (rho * n * n * d.powi(4))
    };
    let (low, high) = (static_ct(0.35), static_ct(0.68));
    let ratio = high / low;
    let published = 0.102 / 0.100;
    println!(
        "VALIDATION | Static C_T at tip Mach 0.68 over 0.35, a 17.5 deg two-blade Clark Y propeller (model {low:.4} and {high:.4}) | {published:.4}  | {ratio:.4}  | 0.05  | {} | NACA TR 684 figs. 5, 6 (page images); TR 639 figs. 9, 10: no Mach loss in the take-off range; the model's TN 1044 penalty (wings) is a declared choice | @ {}:{}",
        if (ratio - published).abs() <= 0.05 { "PASS" } else { "MISS" }, file!(), line!()
    );
}

/// The take-off range, J 0 to 0.5: the 172's propeller at its static rpm and at TR 640's tip speed, and TR 640's
/// 15, 17.5 and 20 deg propellers, thrust and power coefficients (printed; NACA TR 640 figs. 6 and 8 and TR 684 figs.
/// 5 and 6 give the measured shapes: C_T falls about 9 % from J 0 to 0.4 at 20 deg and 30 % at 15 deg, C_P falls).
#[test]
fn takeoff_range_coefficients() {
    let veh = vehicle();
    let d: f64 = 75.0 * 0.0254;
    let at = |prop: &Propeller, rpm: f64, j: f64| {
        let (rho, sound) = (1.225, 340.3);
        let w = rpm / RPM;
        let n = w / (2.0 * core::f64::consts::PI);
        let out = prop.evaluate(w, rho, sound, v(j * n * d, 0.0, 0.0));
        (out.thrust / (rho * n * n * d.powi(4)), out.torque * w / (rho * n * n * n * d.powi(5)))
    };
    let props = [
        ("172, 2,336 rpm", veh.propeller.clone(), 2336.0),
        ("172, 1,600 rpm", veh.propeller.clone(), 1600.0),
        ("TR 640 15 deg", tr640_propeller(15.0), 1600.0),
        ("TR 640 17.5 deg", tr640_propeller(17.5), 1600.0),
        ("TR 640 20 deg", tr640_propeller(20.0), 1600.0),
    ];
    for (name, prop, rpm) in props {
        let line: Vec<String> = [0.0, 0.1, 0.2, 0.3, 0.4, 0.5]
            .iter()
            .map(|&j| {
                let (ct, cp) = at(&prop, rpm, j);
                format!("J {j:.1}: {ct:.4} {cp:.4}")
            })
            .collect();
        println!("TAKEOFF RANGE | {name} | C_T C_P | {}", line.join(" | "));
    }
}
