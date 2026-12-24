//! The stalled airframe against NASA's rotary-balance tests of a model with the 172's own shape: CR-3097 (Bihrle and
//! Hultberg, 1979, NTRS 19790021974), a 1/6.5-scale "high-wing model B" with an NACA 2412 wing of the 172's span, area,
//! taper and washout, its tailplane's span and incidence and its elevator's travel; and CR-3098 (NTRS 19790024992), the
//! same model with a low wing, for the elevator held up. Moments are about 0.25 c. Read by eye from the page images
//! (Cm and Cl to about 0.01, Cn to 0.002), the two directions of rotation averaged. `aero.rs` is fitted to them, so they
//! are calibrations. Below 18 deg the model stalls early at its Reynolds number of 120,000 and is not compared.
//! Run with `--nocapture` for the tables.
#![allow(clippy::disallowed_methods)] // tests compare, they do not need bit-portability
mod common;
use common::*;
use simcore::c172::aero::{Flow, Plane};
use simcore::c172::C172;
use simcore::controls::Controls;
use simcore::frames::{v, Body, V};

/// Angle of attack, deg; pitching moment with controls neutral (fig. A3), without the horizontal tail (A63); what 23 deg
/// of down elevator adds (A21 less A15) and 28 deg of up (CR-3098, A15 less A9); normal force (A4) and axial force (A6).
const STATIC: [[f64; 7]; 7] = [
    [20.0, -0.486, -0.082, -0.18, 0.355, 0.90, 0.17],
    [25.0, -0.500, -0.090, -0.17, 0.32, 0.96, 0.17],
    [30.0, -0.493, -0.108, -0.20, 0.28, 1.03, 0.18],
    [35.0, -0.544, -0.120, -0.21, 0.305, 1.10, 0.18],
    [40.0, -0.645, -0.142, -0.185, 0.32, 1.20, 0.17],
    [45.0, -0.712, -0.155, -0.165, 0.33, 1.26, 0.13],
    [50.0, -0.809, -0.195, -0.155, 0.345, 1.33, 0.12],
];
/// Up to 25 deg the small model's normal and axial force are not the airplane's: at a Reynolds number of 120,000 it has lost
/// its lift (CL 0.79 at 20 deg) where a full-scale high-wing single of the same proportions still holds its maximum. NASA TN
/// D-7149 (NTRS 19730016341) fig. 44(a), propeller at no thrust, flaps up, in the 30 by 60 ft tunnel: alpha, CL, CD. Those are
/// compared instead; from 30 deg on, where a separated wing no longer minds, CR-3097's.
const FULL_SCALE: [[f64; 3]; 4] = [[16.0, 1.51, 0.19], [18.0, 1.52, 0.25], [20.0, 1.53, 0.32], [24.0, 1.18, 0.53]];
/// With 10 deg of sideslip, the change of the rolling moment from none (figs. A8 less A2) and of the yawing moment (A7 less A1).
const SLIPPED: [[f64; 3]; 5] =
    [[18.0, -0.015, 0.011], [20.0, -0.015, 0.011], [25.0, -0.013, 0.010], [30.0, -0.012, 0.010], [35.0, -0.012, 0.011]];
/// The same elevator below the stall, 8 to 14 deg, where neither changes with angle of attack: 23 down, 28 up.
const ATTACHED: (f64, f64) = (-0.355, 0.37);

/// Omega b / 2V of the columns below, and at each angle of attack the change from no rotation of Cl (fig. A2), Cn (A1)
/// and Cm (A3, A15).
const OMEGA: [f64; 4] = [0.2, 0.4, 0.6, 0.8];
type Rates = [f64; 4];
const TURNING: [(f64, Rates, Rates, Rates); 8] = [
    (20.0, [0.004, -0.028, -0.105, -0.205], [0.0, -0.013, -0.025, -0.034], [0.0, 0.0, -0.04, -0.13]),
    (25.0, [0.0, -0.022, -0.078, -0.175], [-0.003, -0.010, -0.026, -0.038], [-0.02, -0.08, -0.13, -0.25]),
    (30.0, [-0.008, -0.027, -0.068, -0.125], [-0.002, -0.003, -0.009, -0.019], [-0.02, -0.09, -0.21, -0.35]),
    (35.0, [-0.009, -0.027, -0.064, -0.11], [-0.001, -0.003, -0.010, -0.022], [-0.03, -0.11, -0.24, -0.39]),
    (40.0, [-0.006, -0.025, -0.060, -0.095], [0.0, -0.003, -0.011, -0.026], [-0.03, -0.12, -0.25, -0.43]),
    (45.0, [-0.005, -0.022, -0.058, -0.085], [0.002, -0.003, -0.012, -0.029], [-0.03, -0.11, -0.25, -0.44]),
    (50.0, [-0.003, -0.018, -0.050, -0.080], [0.003, -0.002, -0.012, -0.032], [-0.03, -0.13, -0.28, -0.46]),
    (60.0, [0.0, -0.012, -0.035, -0.055], [0.005, 0.0, -0.013, -0.038], [-0.05, -0.15, -0.28, -0.43]),
];

const SPEED: f64 = 40.0;
/// 0.25 c is 4.1 in ahead of the reference centre of mass (station 44.59 in; the chord's leading edge at 25.8).
const QUARTER_CHORD: f64 = 0.104;

struct Six {
    normal: f64,
    axial: f64,
    roll: f64,
    pitch: f64,
    yaw: f64,
}

/// The airframe at rest on the balance with the wind `beta` deg from the right.
fn slipped(veh: &C172, alpha: f64, beta: f64) -> Six {
    let (b, (s, c)) = (beta.to_radians(), alpha.to_radians().sin_cos());
    on_balance(veh, v(SPEED * c * b.cos(), SPEED * b.sin(), SPEED * s * b.cos()), V::ZERO, &Controls::NEUTRAL)
}

/// The airframe turning at `turn` = Omega b / 2V about the wind, no sideslip, as on the balance.
fn balance(veh: &C172, alpha: f64, turn: f64, u: &Controls) -> Six {
    let (s, c) = alpha.to_radians().sin_cos();
    let omega: V<Body> = v(c, 0.0, s) * (turn * 2.0 * SPEED / B);
    on_balance(veh, v(SPEED * c, 0.0, SPEED * s), omega, u)
}

fn on_balance(veh: &C172, velocity: V<Body>, omega: V<Body>, u: &Controls) -> Six {
    let flow = Flow {
        density: RHO,
        velocity,
        omega,
        up: v(0.0, 0.0, -1.0),
        shear: V::ZERO,
        gust_gradient: [0.0; 3],
        height: 1.0e6,
        slipstream: None,
    };
    let (w, _, _) = veh.airframe_wrench_about(&flow, u, [0.0; 2], v(QUARTER_CHORD, 0.0, 0.0));
    let qs = 0.5 * RHO * SPEED * SPEED * S;
    Six {
        normal: -w.force.z / qs,
        axial: -w.force.x / qs,
        roll: w.moment.x / (qs * B),
        pitch: w.moment.y / (qs * C),
        yaw: w.moment.z / (qs * B),
    }
}

fn rms(errors: &[f64]) -> f64 {
    (errors.iter().map(|e| e * e).sum::<f64>() / errors.len() as f64).sqrt()
}

#[track_caller]
fn calibrated(item: &str, published: f64, modelled: f64, tolerance: f64, figure: &str) {
    let at = std::panic::Location::caller();
    let word = if (modelled - published).abs() <= tolerance { "CALIBRATION" } else { "CALIBRATION (off)" };
    println!("VALIDATION | {item} | {published:.3} | {modelled:.3} | {tolerance} | {word} | {figure} | @ {}:{}", at.file(), at.line());
    assert!((modelled - published).abs() <= tolerance, "{item}: {modelled} against {published}");
}

const CR3097: &str = "NASA CR-3097 (NTRS 19790021974), 1/6.5-scale model of the 172's shape";

#[test]
fn the_stalled_airframe_at_rest() {
    let veh = vehicle();
    let mut tailless = vehicle();
    tailless.strips.retain(|s| !matches!(s.plane, Plane::Tailplane { .. }));
    let n = Controls::NEUTRAL;
    let (up, down) = (analog(1.0, 0.0, 0.0, 0.0), analog(-1.0, 0.0, 0.0, 0.0));
    let mut errors: [Vec<f64>; 6] = Default::default();
    println!("alpha | Cm: model, NASA | without the tail | 23 deg down adds | 28 deg up adds | CN | CA");
    for [a, cm, off, d, u, cn, ca] in STATIC {
        let (c, t) = (balance(&veh, a, 0.0, &n), balance(&tailless, a, 0.0, &n));
        let (cd, cu) = (balance(&veh, a, 0.0, &down).pitch - c.pitch, balance(&veh, a, 0.0, &up).pitch - c.pitch);
        println!(
            "{a:>4} | {:+.3} {cm:+.3} | {:+.3} {off:+.3} | {cd:+.3} {d:+.3} | {cu:+.3} {u:+.3} | {:.2} {cn:.2} | {:+.2} {ca:+.2}",
            c.pitch, t.pitch, c.normal, c.axial
        );
        for (k, x) in [c.pitch - cm, t.pitch - off, cd - d, cu - u, c.normal - cn, c.axial - ca].into_iter().enumerate() {
            if k < 4 || a >= 30.0 {
                errors[k].push(x);
            }
        }
        if a == 20.0 || a == 30.0 || a == 40.0 {
            let src = |fig: &str| format!("{CR3097}, {fig}");
            calibrated(&format!("Stalled airframe, {a:.0} deg: pitching moment, controls neutral"), cm, c.pitch, 0.08, &src("fig. A3"));
            calibrated(
                &format!("Stalled airframe, {a:.0} deg: what full up elevator adds to the pitching moment"),
                u,
                cu,
                0.08,
                "NASA CR-3098 (NTRS 19790024992), figs. A15 less A9: the same model, low wing",
            );
        }
    }
    let r: Vec<f64> = errors.iter().map(|e| rms(e)).collect();
    println!(
        "RESULT model B at rest, rms: Cm {:.3}, tail off {:.3}, down {:.3}, up {:.3}, CN {:.3}, CA {:.3}",
        r[0], r[1], r[2], r[3], r[4], r[5]
    );
    for (what, got, limit) in
        [("Cm", r[0], 0.06), ("tail off", r[1], 0.04), ("down", r[2], 0.07), ("up", r[3], 0.05), ("CN", r[4], 0.16), ("CA", r[5], 0.12)]
    {
        assert!(got < limit, "{what}: rms {got}");
    }
}

/// The wing's lift over the top and past it, full scale: the maximum is flat for several degrees and then falls by a quarter.
#[test]
fn the_top_of_the_lift_curve_is_the_full_scale_tunnels() {
    let veh = vehicle();
    for [a, cl, cd] in FULL_SCALE {
        let b = balance(&veh, a, 0.0, &Controls::NEUTRAL);
        let (s, c) = a.to_radians().sin_cos();
        let (lift, drag) = (b.normal * c - b.axial * s, b.normal * s + b.axial * c);
        let src = "NASA TN D-7149 (NTRS 19730016341), full-scale tunnel, a high-wing single of the 172's proportions, fig. 44(a)";
        calibrated(&format!("Lift coefficient at {a:.0} deg, full scale"), cl, lift, 0.20, src);
        // Not fitted, and high through the stall: the spins need the share of suction the stalled wing loses.
        let item = format!("Drag coefficient at {a:.0} deg, full scale");
        let word = if (drag - cd).abs() <= 0.06 { "PASS" } else { "MISS" };
        println!("VALIDATION | {item} | {cd:.3} | {drag:.3} | 0.06 | {word} | {src} | @ {}:{}", file!(), line!());
        assert!((drag - cd).abs() <= 0.15, "{item}: {drag} against {cd}");
    }
}

/// Past the stall a sideslip still lifts the low wing and still turns the nose into the wind.
#[test]
fn the_stalled_airframe_in_a_sideslip() {
    let veh = vehicle();
    for [a, roll, yaw] in SLIPPED {
        let side = |b: f64| slipped(&veh, a, b);
        let (hi, lo) = (side(10.0), side(-10.0));
        let (cl, cn) = ((hi.roll - lo.roll) / 2.0, (hi.yaw - lo.yaw) / 2.0);
        println!("RESULT slipped 10 deg at {a:.0}: Cl {cl:+.4} ({roll:+.3}), Cn {cn:+.4} ({yaw:+.3})");
        calibrated(
            &format!("Stalled, {a:.0} deg, 10 deg of sideslip: rolling moment"),
            roll,
            cl,
            0.006,
            &format!("{CR3097}, figs. A8 less A2"),
        );
        calibrated(
            &format!("Stalled, {a:.0} deg, 10 deg of sideslip: yawing moment"),
            yaw,
            cn,
            0.006,
            &format!("{CR3097}, figs. A7 less A1"),
        );
    }
}

#[test]
fn the_elevator_at_full_travel_below_the_stall() {
    let veh = vehicle();
    for a in [8.0, 11.0, 14.0] {
        let c = balance(&veh, a, 0.0, &Controls::NEUTRAL).pitch;
        let d = balance(&veh, a, 0.0, &analog(-1.0, 0.0, 0.0, 0.0)).pitch - c;
        let u = balance(&veh, a, 0.0, &analog(1.0, 0.0, 0.0, 0.0)).pitch - c;
        println!("RESULT elevator at {a} deg: 23 down {d:+.3}, 28 up {u:+.3}");
        if a == 11.0 {
            calibrated(
                "Elevator 23 deg down, below the stall: pitching moment",
                ATTACHED.0,
                d,
                0.02,
                &format!("{CR3097}, figs. A21 less A15"),
            );
            calibrated(
                "Elevator 28 deg up, below the stall: pitching moment",
                ATTACHED.1,
                u,
                0.02,
                "NASA CR-3098 (NTRS 19790024992), figs. A15 less A9: the same model, low wing",
            );
        }
        assert!((d - ATTACHED.0).abs() < 0.03 && (u - ATTACHED.1).abs() < 0.03);
    }
}

#[test]
fn the_stalled_airframe_turning() {
    let veh = vehicle();
    let n = Controls::NEUTRAL;
    let mut errors: [Vec<f64>; 3] = Default::default();
    for (a, cl, cn, cm) in TURNING {
        let still = balance(&veh, a, 0.0, &n);
        let mut line = format!("{a:>4} |");
        for (k, w) in OMEGA.into_iter().enumerate() {
            // The mean of the two directions, as the readings are: the model's own asymmetry (rigging) drops out.
            let (r, l) = (balance(&veh, a, w, &n), balance(&veh, a, -w, &n));
            let got = [0.5 * (r.roll - l.roll), 0.5 * (r.yaw - l.yaw), 0.5 * (r.pitch + l.pitch) - still.pitch];
            line += &format!(" {w}: Cl {:+.3} {:+.3} Cn {:+.4} {:+.4} Cm {:+.2} {:+.2} |", got[0], cl[k], got[1], cn[k], got[2], cm[k]);
            for (e, x) in errors.iter_mut().zip([got[0] - cl[k], got[1] - cn[k], got[2] - cm[k]]) {
                e.push(x);
            }
            if w == 0.4 && a == 25.0 {
                calibrated("Spinning, 25 deg, Omega b / 2V 0.4: rolling moment", cl[k], got[0], 0.03, &format!("{CR3097}, fig. A2"));
                calibrated("Spinning, 25 deg, Omega b / 2V 0.4: yawing moment", cn[k], got[1], 0.02, &format!("{CR3097}, fig. A1"));
                calibrated("Spinning, 25 deg, Omega b / 2V 0.4: pitching moment", cm[k], got[2], 0.05, &format!("{CR3097}, fig. A15"));
            }
        }
        println!("{line}");
    }
    let r: Vec<f64> = errors.iter().map(|e| rms(e)).collect();
    println!("RESULT model B turning, rms: Cl {:.3}, Cn {:.4}, Cm {:.3}", r[0], r[1], r[2]);
    assert!(r[0] < 0.03 && r[1] < 0.015 && r[2] < 0.05, "{r:?}");
}
