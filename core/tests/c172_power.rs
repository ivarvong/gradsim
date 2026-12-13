//! Power available against power required: the accounting behind the take-off, climb and top-speed rows of
//! `c172_validation.rs`. Prints, does not judge (the validation table judges).
//! - Engine and propeller in equilibrium (shaft torque = propeller torque) at full throttle against true airspeed, at
//!   sea level and 8,000 ft, full rich and leaned for best power: rpm, brake power, thrust, propeller efficiency.
//! - Full-throttle brake power against height at 2,400 rpm and 2,700 rpm.
//! - The airframe's drag polar (no propeller, no slipstream): CD0, span efficiency, (L/D)max.
#![allow(clippy::disallowed_methods)] // a diagnostic: comparisons, not bit-portable state
mod common;
use common::*;
use simcore::air::Standard;
use simcore::c172::engine::{Intake, RPM};
use simcore::controls::Controls;
use simcore::frames::v;

pub struct Equilibrium {
    pub rpm: f64,
    pub power: f64,
    pub thrust: f64,
    pub torque: f64,
}

fn controls(mixture: f64) -> Controls {
    let base = Controls::from_analog([0.0, 0.0, 0.0, 0.0, 1.0, 0.0]).unwrap();
    let mut w = base.wire();
    let at = simcore::controls::NAMES.iter().position(|n| *n == "mixture").unwrap();
    w[at] = (mixture * 1000.0) as i32;
    Controls::parse(w).unwrap()
}

/// The crankshaft speed where the engine's shaft torque equals the propeller's, at true airspeed `tas` (m/s) and
/// height `h` (m, standard day), by bisection.
pub fn equilibrium(h: f64, tas: f64, mixture: f64) -> Equilibrium {
    let veh = vehicle();
    let st = Standard::new();
    let (p, t) = (st.pressure_at(h), st.temperature_at(h));
    let rho = p / (287.052_87 * t);
    let sound = (1.4 * 287.052_87 * t).sqrt();
    let intake = Intake {
        pressure: p,
        temperature: t,
        qbar: 0.5 * rho * tas * tas,
        fuel: true,
        failed: false,
        ice: 0.0,
        condition: simcore::c172::engine::Condition::NORMAL,
    };
    let u = controls(mixture);
    let net = |w: f64| {
        let e = veh.data.engine.evaluate(w, &u, &intake);
        let pr = veh.propeller.evaluate(w, rho, sound, v(tas, 0.0, 0.0));
        (e.shaft_torque() - pr.torque, e, pr)
    };
    let (mut lo, mut hi) = (300.0 / RPM, 3500.0 / RPM);
    for _ in 0..60 {
        let mid = 0.5 * (lo + hi);
        if net(mid).0 > 0.0 {
            lo = mid
        } else {
            hi = mid
        }
    }
    let w = 0.5 * (lo + hi);
    let (_, e, pr) = net(w);
    Equilibrium { rpm: w * RPM, power: e.brake_power, thrust: pr.thrust, torque: pr.torque }
}

pub fn best_power(h: f64, tas: f64) -> (Equilibrium, f64) {
    (0..=30)
        .map(|k| 1.0 - k as f64 * 0.02)
        .map(|m| (equilibrium(h, tas, m), m))
        .fold(None, |b: Option<(Equilibrium, f64)>, x| match b {
            Some(bb) if bb.0.thrust >= x.0.thrust => Some(bb),
            _ => Some(x),
        })
        .unwrap()
}

#[test]
fn power_available() {
    let hp = 745.7;
    for (label, h) in [("sea level", 0.0), ("8,000 ft", 8000.0 * FT)] {
        println!("ACCOUNT {label}, full throttle: kt | rpm rich | bhp rich | rpm best | bhp best | thrust lbf | eta");
        for kt in [0.0, 30.0, 55.0, 76.0, 100.0, 123.0] {
            let tas = kt * KT;
            let rich = equilibrium(h, tas, 1.0);
            let (best, m) = best_power(h, tas);
            let eta = if best.power > 0.0 { best.thrust * tas / best.power } else { 0.0 };
            println!(
                "ACCOUNT {kt:5.0} | {:5.0} | {:5.1} | {:5.0} | {:5.1} (mix {m:.2}) | {:5.0} | {eta:.3}",
                rich.rpm,
                rich.power / hp,
                best.rpm,
                best.power / hp,
                best.thrust / 4.448_22
            );
        }
    }
}

#[test]
fn drag_polar() {
    let veh = vehicle();
    let pts: Vec<(f64, f64)> = (-4..=10).map(|d| clean(&veh, 50.0, (d as f64).to_radians())).map(|c| (c.lift, c.drag)).collect();
    // Least squares CD = CD0 + k CL^2 over CL 0.2..1.0.
    let use_pts: Vec<_> = pts.iter().filter(|(cl, _)| *cl > 0.2 && *cl < 1.0).collect();
    let n = use_pts.len() as f64;
    let (sx, sy, sxx, sxy) = use_pts.iter().fold((0.0, 0.0, 0.0, 0.0), |a, (cl, cd)| {
        let x = cl * cl;
        (a.0 + x, a.1 + cd, a.2 + x * x, a.3 + x * cd)
    });
    let k = (n * sxy - sx * sy) / (n * sxx - sx * sx);
    let cd0 = (sy - k * sx) / n;
    let aspect = 36.0_f64.powi(2) / 174.0;
    let e = 1.0 / (core::f64::consts::PI * aspect * k);
    let ld = 0.5 / (cd0 * k).sqrt();
    println!("POLAR CD0 {cd0:.4}, k {k:.4} (e {e:.2} at A {aspect:.2}), (L/D)max {ld:.1} at CL {:.2}", (cd0 / k).sqrt());
    for (cl, cd) in &pts {
        println!("POLAR CL {cl:.3} CD {cd:.4}");
    }
}

#[test]
fn power_lapse_with_height() {
    let veh = vehicle();
    let st = Standard::new();
    let hp = 745.7;
    for rpm in [2400.0, 2700.0] {
        let w = rpm / RPM;
        for ft in [0.0, 4000.0, 8000.0, 12000.0] {
            let h = ft * FT;
            let (p, t) = (st.pressure_at(h), st.temperature_at(h));
            let intake = Intake {
                pressure: p,
                temperature: t,
                qbar: 0.0,
                fuel: true,
                failed: false,
                ice: 0.0,
                condition: simcore::c172::engine::Condition::NORMAL,
            };
            let best =
                (0..=30).map(|k| veh.data.engine.evaluate(w, &controls(1.0 - k as f64 * 0.02), &intake).brake_power).fold(0.0, f64::max);
            let rich = veh.data.engine.evaluate(w, &controls(1.0), &intake).brake_power;
            let sigma = p / t / (101_325.0 / 288.15);
            let gagg = (sigma - 0.117) / 0.883;
            let sl = {
                let i0 = Intake {
                    pressure: 101_325.0,
                    temperature: 288.15,
                    qbar: 0.0,
                    fuel: true,
                    failed: false,
                    ice: 0.0,
                    condition: simcore::c172::engine::Condition::NORMAL,
                };
                (0..=30).map(|k| veh.data.engine.evaluate(w, &controls(1.0 - k as f64 * 0.02), &i0).brake_power).fold(0.0, f64::max)
            };
            println!(
                "LAPSE {rpm:.0} rpm {ft:6.0} ft: best {:5.1} bhp ({:.3} of S.L.), rich {:5.1} bhp; Gagg-Farrar {:.3}",
                best / hp,
                best / sl,
                rich / hp,
                gagg
            );
        }
    }
}

/// The propeller's thrust and power coefficients against advance ratio at 2,300 rpm, sea level, beside NACA Report
/// 640's propeller 5868-9 (Clark Y, 2 blades), figure 8, read by eye at 20 deg (0.75 R). This blade's chord-line
/// angle is 22.4 deg at 0.75 R, so the 20 deg column is the nearest and not a match to interpolate to.
#[test]
fn propeller_coefficients() {
    let veh = vehicle();
    let (rho, sound) = (1.225, 340.3);
    let n = 2300.0 / 60.0;
    let d = 1.905;
    // NACA TR 640 fig. 8, C_T at 20 deg (0.75 R), by eye.
    let naca_ct = [(0.0, 0.104), (0.2, 0.104), (0.4, 0.095), (0.6, 0.065), (0.8, 0.035)];
    for (j, c20) in naca_ct {
        let v = j * n * d;
        let p = veh.propeller.evaluate(2.0 * core::f64::consts::PI * n, rho, sound, simkernel::frames::v(v, 0.0, 0.0));
        let ct = p.thrust / (rho * n * n * d.powi(4));
        let cp = p.torque * 2.0 * core::f64::consts::PI * n / (rho * n.powi(3) * d.powi(5));
        println!("PROP J {j:.1}: C_T {ct:.4} (NACA 640 at 20 deg {c20:.3}), C_P {cp:.4}");
    }
}

#[test]
fn engine_constants() {
    let e = &vehicle().data.engine;
    println!("ENGINE a0 {:.4} (from the 160 hp rating), back-flow k {:.2}", e.a0, e.backflow);
}

/// Spin diagnostic 1: how far past the stall full up elevator can hold the wing, power off, at the reference c.g.
/// and at the spin test's Utility loading (c.g. 39.7 in, 4.9 in forward of the reference 44.6 in): Cm against
/// alpha with the stick fully back, and the tailplane strips' angle of attack and separation.
#[test]
fn elevator_authority_at_high_alpha() {
    let veh = vehicle();
    let full_aft = analog(1.0, 0.0, 0.0, 0.0);
    let forward = 4.9 * 0.0254;
    for deg in [8.0_f64, 12.0, 16.0, 20.0, 25.0, 30.0, 40.0] {
        let a = deg.to_radians();
        let c = coeffs(&veh, 30.0, a, 0.0, simcore::frames::V::ZERO, &full_aft);
        // Normal force coefficient (body -z): moves the moment to a c.g. `forward` ahead of the reference.
        let cn = c.lift * a.cos() + c.drag * a.sin();
        let cm_utility = c.pitch - cn * forward / C;
        let flow = simcore::c172::aero::Flow {
            density: RHO,
            velocity: v(30.0 * a.cos(), 0.0, 30.0 * a.sin()),
            omega: simcore::frames::V::ZERO,
            up: v(0.0, 0.0, -1.0),
            shear: simcore::frames::V::ZERO,
            gust_gradient: [0.0; 3],
            height: 1.0e6,
            slipstream: None,
        };
        let (_, states, _) = veh.airframe_wrench(&flow, &full_aft, [0.0; 2]);
        let tail: Vec<String> =
            states.iter().skip(12).take(2).map(|s| format!("{:.1}/{:+.2}", s.alpha.to_degrees(), s.beyond_stall)).collect();
        println!(
            "SPIN1 alpha {deg:4.0}: CL {:.2} CD {:.2} Cm(ref) {:+.3} Cm(utility) {:+.3}; tail alpha/beyond {:?}",
            c.lift, c.drag, c.pitch, cm_utility, tail
        );
    }
}

/// Cruise at 66 % power (105.6 bhp), 8,000 ft standard, mixture at best power, 2,400 lb: a row of the 172P
/// handbook's cruise table (figure 5-8, page 5-18, NTSB docket item 40478291): 2,500 rpm, 112 KTAS with speed
/// fairings. The fuselage's drag area is CALIBRATED to the speed; the rpm at which the propeller absorbs that power
/// at that speed is then a check of the pitch datum. (The handbook's 77 % at 8,000 ft is more than the engine model
/// has there: see the README's known defects.)
#[test]
fn cruise_at_66_percent() {
    use simcore::c172::scenario::Scenario;
    use simcore::num::Angle;
    use simcore::session::Session;
    use simcore::snapshot::Provenance;
    use simcore::terrain::Terrain;
    use simcore::world::Spawn;
    let veh = vehicle();
    let st = Standard::new();
    let h = 8000.0 * FT;
    let (p, t) = (st.pressure_at(h), st.temperature_at(h));
    let rho = p / (287.052_87 * t);
    let lever = ((1.2 / (simcore::c172::engine::FULL_RICH * (simcore::air::RHO0 / rho).sqrt())) - 0.4) / 0.6;
    let (_, anchor) = kffa();
    let how = Spawn::airborne(h, 110.0 * KT).unwrap();
    let mut s = Session::c172(
        Terrain::Level { elevation: 3.54 },
        anchor.at,
        Angle::from_degrees(0.0),
        how,
        &Scenario::default(),
        HZ,
        Provenance::Integrated,
    )
    .unwrap();
    let target_h = s.snapshot().agl;
    let dt = 4.0 / 120.0;
    let (mut integral, mut throttle, mut sum, mut rpm, mut n) = (0.1, 0.8_f64, 0.0, 0.0, 0);
    let steps = (300.0 / dt) as usize;
    for i in 0..steps {
        let x = s.snapshot();
        let intake = Intake {
            pressure: p,
            temperature: t,
            qbar: 0.5 * rho * x.true_airspeed.powi(2),
            fuel: true,
            failed: false,
            ice: 0.0,
            condition: simcore::c172::engine::Condition::NORMAL,
        };
        let mut u = analog(0.0, 0.0, 0.0, throttle);
        u.mixture = Controls::from_analog([0.0, 0.0, 0.0, 0.0, lever, 0.0]).unwrap().throttle;
        let bhp = veh.data.engine.evaluate(x.c172.unwrap().rpm / RPM, &u, &intake).brake_power / 745.7;
        throttle = (throttle + (105.6 - bhp) * dt * 0.002).clamp(0.0, 1.0);
        let err = target_h - x.agl;
        integral = (integral + err * dt * 0.0004).clamp(-1.0, 1.0);
        let pitch = (err * 0.004 - x.vertical_speed * 0.05 + integral - x.body_rate[1] * 0.5).clamp(-1.0, 1.0);
        let (roll, yaw) = level(&x);
        let mut c = Controls::from_analog([pitch, roll, yaw, 0.0, throttle, 0.0]).unwrap();
        c.mixture = u.mixture;
        s.advance(&c, 4).unwrap();
        if i > steps * 2 / 3 {
            sum += x.true_airspeed / KT;
            rpm += x.c172.unwrap().rpm;
            n += 1;
        }
        if i == steps - 1 {
            let ktas = sum / n as f64;
            println!(
                "CRUISE 66 % (bhp {bhp:.1}), 8,000 ft standard: {ktas:.1} KTAS at {:.0} rpm, height error {:.0} ft",
                rpm / n as f64,
                err / FT
            );
            assert!((bhp - 105.6).abs() < 0.5, "the engine did not hold 66 %: {bhp:.1} bhp");
            assert!((ktas / 112.0 - 1.0).abs() <= 0.015, "66 % cruise {ktas:.1} KTAS is not within 1.5 % of the handbook's 112 KTAS");
            let turning = rpm / n as f64;
            assert!((turning / 2500.0 - 1.0).abs() <= 0.02, "66 % cruise at {turning:.0} rpm, not within 2 % of the handbook's 2,500");
            assert!(err.abs() / FT < 50.0, "the cruise was not level");
            let src = "C172P POH fig. 5-8, p. 5-18 (NTSB docket item 40478291)";
            println!(
                "VALIDATION | Cruise at 66 % power (105.6 bhp), 8,000 ft standard (KTAS; fuselage drag fitted) | 112.00 kt | {ktas:.2} kt | 1.5 % | CALIBRATION | {src} | @ {}:{}",
                file!(),
                line!()
            );
            println!("VALIDATION | The same cruise: rpm | 2500.00 rpm | {turning:.2} rpm | 2 % | PASS | {src} | @ {}:{}", file!(), line!());
        }
    }
}
