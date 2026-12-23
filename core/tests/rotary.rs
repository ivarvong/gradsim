//! The airframe at spin angles against rotary-balance data: NASA CR-3101 (Bihrle, Barnhart and Pantason, 1979), a
//! 1/5-scale single-engine high-wing model (model A) on the Langley spin tunnel's rotary balance, basic configuration,
//! controls neutral, no sideslip (figs. A1-A3, read from the page images in the lab notebook). Model A is not a 172:
//! these rows report, they do not assert. They are what `aero::Slice` (the fuselage's viscous crossflow) was built
//! against; the stalled wing and tail are fitted to model B of the same series, which is a 172 (`model_b.rs`).
//! Run with `--nocapture` for the SPIN and DECOMP lines.
#![allow(clippy::disallowed_methods)] // tests compare, they do not need bit-portability
mod common;
use common::*;
use simcore::controls::Controls;
use simcore::frames::v;

/// NASA CR-3101 model A (1/5-scale high-wing single), basic configuration, delta 0, beta 0, read from figs. A1 and A3:
/// (alpha deg, Cm at Omega 0, Cn at Omega b / 2V = 0.2, 0.4, 0.6, 0.8).
const CR3101: [(f64, f64, [f64; 4]); 8] = [
    (30.0, -0.44, [-0.020, -0.026, -0.031, -0.037]),
    (35.0, -0.52, [-0.022, -0.033, -0.038, -0.048]),
    (40.0, -0.61, [-0.022, -0.037, -0.049, -0.063]),
    (45.0, -0.71, [-0.024, -0.040, -0.053, -0.070]),
    (50.0, -0.79, [-0.024, -0.040, -0.056, -0.075]),
    (60.0, -0.88, [-0.020, -0.038, -0.048, -0.052]),
    (70.0, -1.05, [-0.010, -0.017, -0.024, -0.032]),
    (90.0, -1.18, [0.004, 0.005, -0.004, -0.030]),
];

#[test]
fn against_nasa_cr_3101_model_a() {
    let veh = vehicle();
    let speed = 30.0;
    for (a, cm_ref, cn_ref) in CR3101 {
        let alpha = a.to_radians();
        let c0 = coeffs(&veh, speed, alpha, 0.0, v(0.0, 0.0, 0.0), &Controls::NEUTRAL);
        print!(
            "SPIN | alpha {a:>4.0} | Cm {:+.3} (CR-3101 {cm_ref:+.2}) CN {:+.3} | Cn at Ob/2V",
            c0.pitch,
            c0.lift * alpha.cos() + c0.drag * alpha.sin()
        );
        for (k, w) in [0.2, 0.4, 0.6, 0.8].iter().enumerate() {
            let omega = w * 2.0 * speed / B;
            let c = coeffs(&veh, speed, alpha, 0.0, v(omega * alpha.cos(), 0.0, omega * alpha.sin()), &Controls::NEUTRAL);
            print!(" {w}: {:+.3} ({:+.3}) Cm {:+.3} Cl {:+.3} |", c.yaw, cn_ref[k], c.pitch, c.roll);
        }
        println!();
    }
}

#[test]
fn by_component() {
    use simcore::c172::aero::Plane;
    let full = vehicle();
    let mut nofus = vehicle();
    nofus.fuselage.munk_volume = 0.0;
    nofus.fuselage.munk_upwash = 0.0;
    nofus.fuselage.munk_yaw = 0.0;
    nofus.fuselage.side_area = 0.0;
    nofus.fuselage.drag_area = v(0.0, 0.0, 0.0);
    let mut notail = vehicle();
    notail.strips.retain(|s| !matches!(s.plane, Plane::Tailplane { .. }));
    let mut nofin = vehicle();
    nofin.strips.retain(|s| !matches!(s.plane, Plane::Fin));
    let speed = 30.0;
    for a in [30.0_f64, 45.0, 60.0, 90.0] {
        let alpha = a.to_radians();
        let om = 0.6 * 2.0 * speed / B;
        let w = v(om * alpha.cos(), 0.0, om * alpha.sin());
        let f = |veh: &simcore::c172::C172| {
            let c0 = coeffs(veh, speed, alpha, 0.0, v(0.0, 0.0, 0.0), &Controls::NEUTRAL);
            let c1 = coeffs(veh, speed, alpha, 0.0, w, &Controls::NEUTRAL);
            (c0.pitch, c1.yaw)
        };
        let (a0, a1) = f(&full);
        let (b0, b1) = f(&nofus);
        let (c0, c1) = f(&notail);
        let (d0, d1) = f(&nofin);
        println!(
            "DECOMP | alpha {a:.0} | Cm total {a0:+.3}: fuselage {:+.3} tailplane {:+.3} fin {:+.3} rest {:+.3} | Cn(0.6) total {a1:+.3}: fuselage {:+.3} tailplane {:+.3} fin {:+.3} rest {:+.3}",
            a0 - b0, a0 - c0, a0 - d0, a0 - (a0 - b0) - (a0 - c0) - (a0 - d0),
            a1 - b1, a1 - c1, a1 - d1, a1 - (a1 - b1) - (a1 - c1) - (a1 - d1)
        );
    }
}
