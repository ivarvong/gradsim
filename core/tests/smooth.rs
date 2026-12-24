//! The strip aerodynamics are C1: every section's lift and drag coefficients have a continuous first derivative in
//! the angle of attack, the control deflection, the lift slope (ground effect, a parameter) and the stall data, over
//! the whole circle of angles; and the derivative the dual numbers carry is the derivative of the value.
//!
//! Until 12 December 2026 they were not: Viterna's post-stall lift was replaced by the flat plate below a sine of
//! 1e-3 (`sa > 1e-3`), the separated branch changed sign where the angle crossed zero lift, the stall angle was a hard
//! `min`, and the wake and the post-stall centre of pressure switched on at a separated fraction of 1e-3. Each was a
//! jump the logistic stall gate weighed in at a few parts in a million, enough to break the trim between 29.9 and 31.1
//! m/s (HANDOFF, known defect 6). `trim_is_continuous_across_the_old_failure_bands` holds that.
#![allow(clippy::disallowed_methods)] // tests compare, they do not need bit-portability
mod common;
use common::*;
use simcore::c172::aero::{ground_effect, Section};
use simcore::c172::data::FlapIncrement;
use simcore::c172::trim::{trim, Condition};
use simkernel::dual::Dual;

/// Value and dual derivative of (cl, cd) along one direction of (alpha, hinge, loading, sigma).
fn along(s: &Section, x: [f64; 4], dir: [f64; 4], flap: &FlapIncrement) -> ([f64; 2], [f64; 2]) {
    let d = |i: usize| Dual::<1> { v: x[i], d: [dir[i]] };
    let (cl, cd, _) = s.lift::<Dual<1>>().coefficients(d(0), d(1), d(2), d(3), flap);
    ([cl.v, cd.v], [cl.d[0], cd.d[0]])
}

#[test]
fn every_section_is_c1_and_its_dual_derivative_is_the_slope() {
    let veh = vehicle();
    let flaps = [FlapIncrement::NONE, veh.data.flaps.at(10.0), veh.data.flaps.at(30.0)];
    let mut worst_fd = (0.0_f64, String::new());
    let mut worst_jump = (0.0_f64, String::new());
    let mut refined = 0.0_f64;
    let h = 1.0e-3;
    for (k, strip) in veh.strips.iter().enumerate() {
        for (f, flap) in flaps.iter().enumerate() {
            if f > 0 && strip.flap.is_none() {
                continue;
            }
            let flap = strip.flap.map_or(FlapIncrement::NONE, |(_, share)| flap.over(share));
            for hinge in [-0.12, 0.0, 0.12] {
                for sigma in [0.0, 0.2] {
                    for dir in [[1.0, 0.0, 0.0, 0.0], [0.0, 1.0, 0.0, 0.0], [0.0, 0.0, 1.0, 0.0], [0.0, 0.0, 0.0, 1.0]] {
                        // Ground effect starts at zero (it cannot be negative): the derivative there is one-sided.
                        if sigma == 0.0 && dir[3] != 0.0 {
                            continue;
                        }
                        let mut last: Option<[f64; 2]> = None;
                        let n = (2.0 * core::f64::consts::PI / h) as usize;
                        for i in 0..n {
                            let alpha = -core::f64::consts::PI + 1e-3 + i as f64 * h;
                            let x = [alpha, hinge, strip.loading, sigma];
                            let (_, d) = along(&strip.section, x, dir, &flap);
                            // The dual against a central difference along the same direction.
                            let e = 1e-6;
                            let p = |s: f64| along(&strip.section, core::array::from_fn(|j| x[j] + s * e * dir[j]), dir, &flap).0;
                            let (hi, lo) = (p(1.0), p(-1.0));
                            for c in 0..2 {
                                let fd = (hi[c] - lo[c]) / (2.0 * e);
                                let err = (fd - d[c]).abs() / (1.0 + d[c].abs());
                                if err > worst_fd.0 {
                                    worst_fd = (err, format!("strip {k} flap {f} hinge {hinge} sigma {sigma} dir {dir:?} alpha {alpha:.4} coeff {c}: dual {} fd {fd}", d[c]));
                                }
                            }
                            // Continuity of the derivative: its change over one step, against a bound on the second
                            // derivative of the stall gate (sharpness^2 / 10 at most, times the lift at the stall).
                            if let Some(prev) = last {
                                for c in 0..2 {
                                    let jump = (d[c] - prev[c]).abs();
                                    if jump > worst_jump.0 {
                                        // The same change over a step ten times shorter: a continuous derivative's
                                        // change shrinks with the step, a jump does not.
                                        let fine = (along(&strip.section, [alpha - h / 10.0, hinge, strip.loading, sigma], dir, &flap).1
                                            [c]
                                            - d[c])
                                            .abs();
                                        worst_jump = (jump, format!("strip {k} flap {f} hinge {hinge} sigma {sigma} dir {dir:?} alpha {alpha:.4} coeff {c}: {} -> {} (over a tenth of the step: {fine:.3})", prev[c], d[c]));
                                        refined = refined.max(fine / jump);
                                    }
                                }
                            }
                            last = Some(d);
                        }
                    }
                }
            }
        }
    }
    println!("SMOOTH | worst dual against difference (relative): {:.2e} at {}", worst_fd.0, worst_fd.1);
    println!("SMOOTH | worst change of the derivative over {h} rad: {:.3} at {}", worst_jump.0, worst_jump.1);
    assert!(worst_fd.0 < 1e-5, "dual and difference disagree");
    // A step of the derivative over 1e-3 rad. The gate's slope is at most sharpness/4 = 30 per rad times a lift of
    // about 2, so the derivative may change by about (sharpness^2/10) * 2 * h = 3 per step at the stall (3.02 since the wing
    // loses more of its lift there: `aero::POST_STALL_LIFT`); a jump in
    // the derivative itself would be a step of order one that does not shrink with h.
    assert!(worst_jump.0 < 3.5, "the derivative jumps");
    println!(
        "SMOOTH | at the largest changes, a tenth of the step changes the derivative by at most {refined:.3} of the full step's change"
    );
    assert!(refined < 0.3, "a change of the derivative that does not shrink with the step");
}

#[test]
fn ground_effect_is_c1_in_height() {
    let h = 1e-5;
    let mut worst = 0.0_f64;
    let slope = |x: f64| (ground_effect(x + 1e-7) - ground_effect(x - 1e-7)) / 2e-7;
    let mut last = slope(0.01);
    let mut x = 0.01;
    while x < 1.0 {
        x += h;
        let s = slope(x);
        worst = worst.max((s - last).abs());
        last = s;
    }
    println!("SMOOTH | ground effect: worst change of slope over {h} of h/b: {worst:.2e}");
    assert!(worst < 1e-2);
}

#[test]
fn trim_is_continuous_across_the_old_failure_bands() {
    let (veh, env, anchor) = (vehicle(), kffa().0, kffa().1);
    let s = spawn(&veh, &env, &anchor, simcore::world::Spawn::Airborne { height: 900.0, speed: 30.0 });
    let mut failures = Vec::new();
    let mut elevators = Vec::new();
    // Below 29.5 m/s at idle (and 25 with power) the trim needs more lift than the wing has: past the stall the
    // trim is not expected to solve. It was 29 while the wing let go two degrees later than NASA's flights show.
    let mut v = 29.0;
    while v <= 60.0 + 1e-9 {
        for (name, cond) in [("level", Condition::level(v)), ("idle", Condition::glide(v)), ("full", Condition::climb(v, 1.0))] {
            if name == "idle" && v < 29.5 {
                continue;
            }
            match trim(&veh, &env, &s, &simcore::controls::Controls::NEUTRAL, &cond, dt()) {
                Ok(t) => elevators.push((name, v, t.inputs.trim)),
                Err(e) => failures.push(format!("{name} {v:.3}: {e:?}")),
            }
        }
        v += if (29.5..31.5).contains(&v) { 0.025 } else { 0.5 };
    }
    // Second differences of the trimmed elevator against speed, within each power setting, on the fine grid.
    let mut worst = 0.0_f64;
    for name in ["level", "idle", "full"] {
        let e: Vec<(f64, f64)> = elevators.iter().filter(|x| x.0 == name && (29.5..31.5).contains(&x.1)).map(|x| (x.1, x.2)).collect();
        for w in e.windows(3) {
            worst = worst.max((w[2].1 - 2.0 * w[1].1 + w[0].1).abs());
        }
    }
    println!(
        "SMOOTH | trims {} ok, {} failed; worst second difference of the trim lever over 0.025 m/s, 29.5-31.5 m/s: {worst:.2e}",
        elevators.len(),
        failures.len()
    );
    for f in &failures {
        println!("SMOOTH | trim failed: {f}");
    }
    assert!(failures.iter().all(|f| f.contains("Saturated")), "trims that fail other than at a control stop");
    assert!(worst < 1e-4);
}
