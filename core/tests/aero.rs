//! The airframe's aerodynamics, checked against independent references.
//! Nothing here is an input to the model: the strips know only geometry and section data,
//! and these numbers are what falls out.
#![allow(clippy::disallowed_methods)] // tests compare, they do not need bit-portability
mod common;
use common::*;
use simcore::controls::Controls;
use simcore::frames::V;

fn within(name: &str, got: f64, reference: f64, tolerance: f64) {
    let off = (got - reference) / reference.abs();
    println!("  {name:<28} {got:>9.4}   reference {reference:>9.4}   {:+5.0}%", off * 100.0);
    assert!(off.abs() <= tolerance, "{name}: {got} is not within {:.0}% of {reference}", tolerance * 100.0);
}

#[test]
fn predicted_derivatives_match_published_values() {
    // References: JSBSim c172p.xml where it gives a constant, otherwise Roskam's Cessna 172 set.
    let veh = vehicle();
    let d = derivatives(&veh, 55.0, 0.03);
    println!("Stability derivatives that emerge from blade elements (per radian):");
    within("lift / alpha", d.lift_alpha, 5.0, 0.12);
    // Pitch stiffness is no longer checked against recalled values (Roskam -0.89, JSBSim -1.8, their mean -1.35): it
    // is identified from flight (NASA CR-168912 and TM-80163, `tests/ident.rs`), where CR-168912 alone, moved to this
    // centre of mass (44.6 in, 31.9 % MAC), would say about -0.13 and TM-80163's short periods ask for more.
    println!("  pitch / alpha {:>9.4}   (identified from flight; see tests/ident.rs)", d.pitch_alpha);
    within("pitch / pitch rate", d.pitch_q, -12.4, 0.25);
    // Sideslip and roll rate: NASA CR-168912 (flight, MMLE, the CL 0.30-0.38 runs' mean; Cn_beta moved from its 24 %
    // MAC to this 31.9 % by CY_beta's arm, -0.005). They replace recalled values (Roskam, JSBSim: -0.31, -0.0923,
    // 0.0587, -0.484). The yaw-rate rows stay recalled: flight's Cn_r (-0.137) is a known miss (tests/ident.rs).
    within("side / sideslip", d.side_beta, -0.456, 0.30);
    within("roll / sideslip", d.roll_beta, -0.0772, 0.30);
    within("yaw / sideslip", d.yaw_beta, 0.039, 0.30);
    within("roll / roll rate", d.roll_p, -0.612, 0.25);
    within("yaw / yaw rate", d.yaw_r, -0.0937, 0.30);
    within("roll / yaw rate", d.roll_r, 0.096, 0.40);
    println!("Control power (per radian of surface deflection):");
    within("pitch / elevator", -d.pitch_elevator / 0.44, -1.122, 0.25);
    within("roll / aileron", d.roll_aileron / 0.30, 0.178, 0.30);
    within("yaw / rudder", d.yaw_rudder / 0.30, 0.043, 0.30);
}

#[test]
fn separated_wake_cuts_dynamic_pressure_and_attached_flow_does_not() {
    use simcore::c172::aero::WingWake;
    use simcore::frames::v;
    let wake = WingWake { te: v(0.0, 0.0, 0.0), velocity: v(30.0, 0.0, 8.0), separated: 1.0, chord: 1.5 };
    let clear = WingWake { separated: 0.0, ..wake };
    // Attached: exactly free stream, wherever the tail sits.
    assert_eq!(clear.eta(v(-4.0, 0.0, -1.0)), 1.0);
    // On the sheet, a chord downstream of a fully separated wing, most of the dynamic pressure is gone.
    let z = -4.0 * (8.0 / 30.0);
    let on = wake.eta(v(-4.0, 0.0, z));
    assert!(on < 0.45, "centreline dynamic pressure ratio {on}");
    // A tail well below the sheet is back in free air.
    assert!(wake.eta(v(-4.0, 0.0, z + 4.0)) > 0.85);
    // Nothing upstream of the trailing edge is blanked.
    assert_eq!(wake.eta(v(1.0, 0.0, 0.0)), 1.0);
}

#[test]
fn symmetric_flow_produces_no_lateral_response() {
    // The airframe without its rigging (the rudder tab and aileron rigging are deliberate asymmetries).
    let mut veh = vehicle();
    for strip in &mut veh.strips {
        strip.rig = 0.0;
    }
    for alpha in [-0.05, 0.0, 0.1, 0.25] {
        let c = clean(&veh, 50.0, alpha);
        assert!(c.side.abs() < 1e-12 && c.roll.abs() < 1e-12 && c.yaw.abs() < 1e-12, "asymmetry at alpha {alpha}: {c:?}");
    }
    // Mirror the sideslip and the lateral response mirrors with it.
    let (l, r) = (coeffs(&veh, 50.0, 0.05, -0.1, V::ZERO, &Controls::NEUTRAL), coeffs(&veh, 50.0, 0.05, 0.1, V::ZERO, &Controls::NEUTRAL));
    assert!((l.roll + r.roll).abs() < 1e-12 && (l.yaw + r.yaw).abs() < 1e-12 && (l.lift - r.lift).abs() < 1e-12);
}

#[test]
fn level_flight_alpha_tracks_jsbsim() {
    // JSBSim c172p trimmed in level flight at 2300 lb (oracle/ref.json); calibrated airspeed, so the
    // same dynamic pressure as sea-level true airspeed here.
    // One constant was calibrated against this curve: the wing rigging datum. Its shape is predicted.
    let jsbsim = [(60.0, 9.51), (70.0, 5.62), (80.0, 3.89), (90.0, 2.37), (100.0, 1.27), (110.0, 0.45), (120.0, -0.18)];
    let veh = vehicle();
    println!("Level-flight angle of attack at 2300 lb:");
    for (kt, reference) in jsbsim {
        let (alpha, _) = level_trim(&veh, kt * KT, 2300.0 * LB);
        println!("  {kt:>4.0} kt   {:>5.2} deg   JSBSim {reference:>5.2} deg", alpha.to_degrees());
        assert!((alpha.to_degrees() - reference).abs() < 1.0);
    }
}

#[test]
fn calibrated_stall_speed_matches_handbook() {
    // Calibrated: wing section cl_max was chosen to land here. Handbook: 51 KCAS clean at 2400 lb.
    let veh = vehicle();
    let (cl, alpha) = cl_max(&veh);
    let vs =
        (2.0 * simcore::c172::mass::mass_props(&simcore::c172::mass::Loading::REFERENCE, [simcore::c172::mass::full_tank(); 2]).0.mass * G
            / (RHO * S * cl))
            .sqrt()
            / KT;
    println!("Clean stall: CLmax {cl:.2} at {:.1} deg body alpha, {vs:.1} kt (handbook 51 KCAS)", alpha.to_degrees());
    assert!((vs - 51.0).abs() < 2.0);
}

#[test]
fn ailerons_still_work_at_the_stall() {
    // Washout and elliptic loading stall the root first, so the tips keep flying.
    // This is a consequence of per-strip stall, not something entered as data.
    let veh = vehicle();
    let (_, alpha) = cl_max(&veh);
    let roll = |a: f64| derivatives(&veh, 30.0, a).roll_aileron;
    let (cruise, stalled) = (roll(0.05), roll(alpha + 0.02));
    println!("Aileron power at the stall: {:.0}% of cruise", stalled / cruise * 100.0);
    assert!(stalled > 0.5 * cruise);
}

/// The tailplane's effectiveness with power over its effectiveness without (R_t of NACA Report 941): the pitching
/// moment a small elevator movement makes with the propeller's jet over the tail, over the same without it, at
/// thrust coefficient `tc` = T / (rho V^2 D^2). The report takes the elevator's ratio as the stabilizer's for
/// full-span elevators (p. 409). Out of ground effect, 30 m/s, zero angle of attack.
fn tail_effectiveness_with_power(veh: &simcore::c172::C172, tc: f64) -> f64 {
    use simcore::c172::aero::{Flow, Slipstream};
    use simcore::c172::propeller;
    use simcore::frames::v;
    let speed = 30.0;
    let d = 2.0 * propeller::RADIUS;
    let thrust = tc * RHO * speed * speed * d * d;
    let still = Flow {
        density: RHO,
        velocity: v(speed, 0.0, 0.0),
        omega: V::ZERO,
        up: v(0.0, 0.0, -1.0),
        shear: V::ZERO,
        gust_gradient: [0.0; 3],
        height: 1.0e6,
        slipstream: None,
    };
    let jet = Slipstream::behind(veh.propeller.hub, propeller::slipstream(thrust, 0.0, RHO, speed), speed);
    let powered = Flow { slipstream: Some(jet), ..still };
    let moment = |flow: &Flow, pitch: f64| veh.airframe_wrench(flow, &analog(pitch, 0.0, 0.0, 0.0), [0.0; 2]).0.moment.y;
    let power = |flow: &Flow| moment(flow, 0.1) - moment(flow, -0.1);
    power(&powered) / power(&still)
}

#[test]
fn the_slipstream_on_the_tailplane_is_naca_report_941s() {
    // NACA Report 941 (Weil and Sleeman, 1949), eq. 5, p. 409: R_t = 1 + 2.1 T_c (D / b_t) (1 - |d_t| / D), a line
    // through wind-tunnel measurements on 27 powered models of single-engine tractor monoplanes; the dashed lines of
    // its fig. 10 (p. 410), which hold nearly all the points, are 0.1 either side. The tailplane's share of the jet's
    // dynamic pressure (`aero::TAIL_JET_RECOVERY`) is fitted to it, so these rows are a calibration.
    let veh = vehicle();
    let d = 2.0 * simcore::c172::propeller::RADIUS;
    let (span, above) = (3.45, 0.30);
    println!("Tailplane effectiveness with power (NACA Report 941 eq. 5):");
    for tc in [0.1, 0.2, 0.4, 0.7, 1.0] {
        let published = 1.0 + 2.1 * tc * (d / span) * (1.0 - above / d);
        let modelled = tail_effectiveness_with_power(&veh, tc);
        let pass = (modelled - published).abs() <= 0.1;
        println!(
            "VALIDATION | Tailplane effectiveness with power over without, T_c {tc:.1} | {published:.3} | {modelled:.3} | 0.1 | {} | NACA Report 941 eq. 5, fig. 10 | @ {}:{}",
            if pass { "CALIBRATION" } else { "CALIBRATION (off)" },
            file!(),
            line!()
        );
        assert!(pass, "R_t at T_c {tc}: {modelled} against {published}");
    }
}
