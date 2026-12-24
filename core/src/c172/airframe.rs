//! The Cessna 172P's airframe as data: lifting strips, fuselage, propeller, gear, structure points.
//!
//! Sources. Reference geometry, mass and inertia: JSBSim `c172p.xml` (wing 174 ft^2, span 35.8 ft,
//! chord 4.9 ft, tail arm 15.7 ft, Ixx/Iyy/Izz
//! 948/1346/1967 slug ft^2, aero reference 2.2 in aft and 22.9 in above the CG, eye point).
//! Planform taper, washout and dihedral: Cessna 172 type data (NACA 2412, +1.5 deg root to
//! -1.5 deg tip, 1.73 deg dihedral). Lift slopes: Helmbold's finite-wing formula.
//! Wing-fuselage interference of a high wing is represented as extra effective dihedral (DATCOM estimate).
//! Tail surfaces: areas from Jane's All the World's Aircraft 1977-78 (secondary: horizontal tail 36.09 ft^2,
//! tailplane 21.56 and elevators 14.53; fin 11.24 and rudder 7.43 ft^2); horizontal tail span 135.14 in and
//! stabilizer incidence -3 deg 30 min from the Cessna 172 service manual 1977-86, D2065-3-13, fig. 1-1 (primary).
//! JSBSim's 21.9 ft^2 is the tailplane's area alone.
//! Calibrated against performance, and labelled so in the tests: wing `cl_max`, the wing rigging
//! datum (+1 deg), fuselage `drag_area.x`, propeller curve. Identified from flight (NASA CR-168912, TM-80163;
//! `tests/ident.rs`): the tail's efficiency, the elevator's effect, the fuselage's side force and Munk volumes.
use super::aero::{helmbold, Fuselage, Hinge, Plane, Section, Side, Slice, Strip, Wash};
use super::aero::{
    ELEVATOR_HELD_LOADING, ELEVATOR_HELD_UNLOADING, POST_STALL_LIFT, POST_STALL_LIFT_TAIL, WING_PLATE, WING_STALL_SHARPNESS,
};
use crate::frames::{v, Body, V};
use crate::num::{self, Angle};
use crate::vehicle::{Braking, GearLeg, Part, Steering, Tread, Tyre};
use core::f64::consts::PI;

pub const WING_AREA: f64 = 16.17;
pub const WING_SPAN: f64 = 10.91;
/// The mean aerodynamic chord, 58.8 in.
pub const MEAN_CHORD: f64 = 1.494;
/// 135.14 in (service manual D2065-3-13, fig. 1-1).
const TAIL_SPAN: f64 = 135.14 * 0.0254;
const FT2: f64 = 0.3048 * 0.3048;
// IDENTIFIED jointly from NASA TM-80163's modes (Langley's 172, 1,025 kg at 28.8 % MAC) and NASA CR-168912's
// derivatives (KU's 172M, 2,098 lb at 24 % MAC), `tests/ident.rs::identify_against_both_flight_sets_jointly`, every
// value within its prior; one condition of each set held out. The two sets disagree on static stiffness: alone,
// CR-168912's Cm_alpha (-0.51 at CL 0.35) puts the neutral point near 35 % MAC, ahead of the certified aft limit
// (47.3 in, 36.6 % MAC), and TM-80163's short periods need a stiffer airplane; the joint fit leaves both 2-5 sigma off
// (lab notebook, section 6). Fitted with the fuselage's crossflow slices in place (`aero::Slice`). On the sourced tail
// arm and fin planform the joint fit asks TAIL_EFFICIENCY x 1.08 (adopted: 0.745 -> 0.806, which also keeps Cm_q,
// arm squared, from falling with the 10 % shorter arm) and DOWNWASH x 1.13 (inside its prior, not adopted: with it the
// nose wheel lifts at a walk under full power and stick aft) (lab notebook, section 10).
/// The tailplane's lift relative to its strips' (dynamic-pressure ratio and carry-over at the tail): 0.81 +- 0.09.
const TAIL_EFFICIENCY: f64 = 0.806;
/// The elevator's lift per radian over the tailplane's per radian of angle of attack. IDENTIFIED from NASA
/// CR-168912's Cm_delta_e, -0.98 in flight: 0.512 at a tail efficiency of 0.875 and an arm of 4.79 m, scaled so the
/// elevator's moment (efficiency x effect x arm) stays that one; 0.617 at 0.806 and 4.316 m. Thin-aerofoil theory gives
/// 0.75 for the 40 % elevator chord, 14.53 of 36.09 ft^2.
const ELEVATOR_EFFECT: f64 = 0.512 * 0.875 * 4.79 / (TAIL_EFFICIENCY * TAIL_ARM);
/// The elevator's travel, trailing edge up and down: 28 and 23 deg (type certificate data sheet 3A12, 172P). It was 25.2 deg
/// both ways, with an effect linear to the stops (`aero::ELEVATOR_LINEAR_TO`).
pub const ELEVATOR_UP: f64 = 28.0 * PI / 180.0;
pub const ELEVATOR_DOWN: f64 = 23.0 * PI / 180.0;
/// The wing's roll damping relative to lifting-line theory's relief: 0.92 +- 0.06, from NASA CR-168912's Cl_p alone
/// (-0.58 to -0.66, measured directly). TM-80163's roll-mode times to half ask 0.70-0.76, but they rest on that
/// airplane's roll inertia, which was not measured; the joint fit holds this value (`tests/ident.rs`).
const WING_ROLL_RELIEF: f64 = 0.92;
/// The fin's lift relative to its strips': 0.86 +- 0.06 (DATCOM's sidewash and dynamic-pressure factor for a high
/// wing, eta (1 + d sigma / d beta), comes to about 0.78).
const FIN_EFFICIENCY: f64 = 0.86;
/// The downwash at the tail relative to lifting-line theory's 2 CL / (pi A): 1.17 +- 0.18.
const DOWNWASH: f64 = 1.17;
/// The wing's effective dihedral beyond the geometric 1.73 deg: the high wing's interference with the fuselage.
/// IDENTIFIED (NASA CR-168912's Cl_beta, with the joint fit above): 1.14 +- 0.25 deg; DATCOM's estimate was 2.4.
const INTERFERENCE_DIHEDRAL: f64 = 1.14;
const WING_AT: (f64, f64) = (-0.056, -0.58);
/// The tailplane's mean-aerodynamic-chord quarter point behind the reference centre of mass (station 44.59 in), m.
/// NASA TM-80163 table I: tail length 4.36 m from its centre of mass at 28.8 % MAC (station 42.83 in), so station
/// 214.5 in; the 1976 service manual's fig. 1-2 and the 172P handbook's fig. 1-1, scaled, put it at 210.4 to 214.3
/// (lab notebook, section 10). It was 4.79 m (unsourced), 11 % long.
const TAIL_ARM: f64 = (214.5 - 44.59) * 0.0254;
/// The fin's planform from the same drawings, taken to the fuselage centre line as DATCOM takes a fin (section
/// 5.3.1.1): at the tailcone's top (7.5 in above the centre line) the chord is 56 in, at the tip rib 48.25 in above it
/// 31 in, leading edge swept 38 deg and trailing edge 15 deg, so 60 in at the centre line; the quarter-chord line runs
/// from station 202.75 at the centre line to 241.5 at the tip (35 deg). 17.6 ft^2 to the centre line (Jane's 18.67
/// with the tip cap).
const FIN_ROOT_CHORD: f64 = 60.0 * 0.0254;
const FIN_TIP_CHORD: f64 = 31.0 * 0.0254;
const FIN_HEIGHT: f64 = 55.75 * 0.0254;
const FIN_ROOT_Z: f64 = -0.25 + 7.5 * 0.0254;
const FIN_QUARTER_CHORD: (f64, f64) = (202.75, 241.5);
/// The fin's effective aspect ratio over its geometric one (span from the centre line): the end-plating of the
/// fuselage and the tailplane at its root. ESTIMATE, DATCOM 5.3.1.1 (body effect about 1.5 for a fin span of 2.8
/// body radii at the tail; the low tailplane adds little). FIN_EFFICIENCY is identified with it in place.
const FIN_END_PLATE: f64 = 1.5;
/// The fuselage drag area inside the slipstream (`aero::Fuselage::scrub_area`), m^2. ESTIMATE: the cowling,
/// windshield, cabin and nose gear, about half the airframe's non-lifting drag area (the main gear legs, wheels and
/// the wing struts' outer parts lie outside the jet's 0.67 m contracted radius).
const SCRUB_AREA: f64 = 0.18;
/// The wake's path from the wing's quarter chord to the tailplane's, m (the downwash lag's distance).
pub const WAKE_TRAVEL: f64 = TAIL_ARM + WING_AT.0;
/// Rigging: the rudder's ground-adjustable trim tab and the ailerons' rigging, as fixed angle-of-attack changes on the
/// fin's and the ailerons' strips, rad. CALIBRATED: zero rudder and aileron in level cruise at 2450 rpm (106 KIAS, sea
/// level), as a mechanic rigs the aircraft; without them the model needed 10 % right rudder and 2 % right aileron there.
const RUDDER_TAB: f64 = -0.0156;
const AILERON_RIG: f64 = 0.00237;

/// The flap's inboard and outboard ends, m from the centreline: from the wing's root rib at wing station 23.62 in
/// (the fuselage side) to 46.1 % of the semi-span, where the aileron begins. FROM TABULATED 172 DIMENSIONS (flap
/// area 21.2 ft^2, flap span to 46.1 %, wing stations 23.62 to 208 in, as design summaries of the 172 list them),
/// UNVERIFIED against the manufacturer's maintenance manual (chapter 6, dimensions and areas); neither the type
/// certificate data sheet nor the handbook pages in `docs/sources` give the flap's span. No lift is carried across
/// the fuselage for the flap (DATCOM's span factor K_b for a flap from 11 % to 46 % of the semi-span is about 0.42;
/// the covered strips' share of the elliptic loading here is the same). Until 6 December 2026 the flap was on the
/// four inboard strips whole: the centreline to 67 % of the semi-span, 72 % of the wing's area.
/// Checked against the handbook's flapped stall speed (README, known defect 4): 47.6 KCAS flown at flaps 30 against
/// 46, where the wider flap gave 44.1; with the flap carried across the cabin it would be 46.9.
const FLAP_SPAN: (f64, f64) = (23.62 * 0.0254, 0.461 * WING_SPAN / 2.0);

/// Lifting-line relief of antisymmetric loading; see `Surface::roll_relief`.
fn roll_relief(aspect: f64) -> f64 {
    (aspect + 2.0) / (aspect + 4.0)
}

/// Scale strip loadings so the surface as a whole keeps its lift slope.
fn normalised(mut strips: Vec<Strip>) -> Vec<Strip> {
    let area: f64 = strips.iter().map(|s| s.area).sum();
    let loaded: f64 = strips.iter().map(|s| s.area * s.loading).sum();
    for s in &mut strips {
        s.loading *= area / loaded;
    }
    strips
}

fn wing() -> Vec<Strip> {
    const STRIPS: usize = 6;
    let half = WING_SPAN / 2.0;
    let aspect = WING_SPAN * WING_SPAN / WING_AREA;
    let section = Section {
        lift_slope: helmbold(aspect),
        aspect,
        slope_factor: 1.0,
        zero_lift_alpha: Angle::from_degrees(-2.1).radians(),
        // A strip's own maximum, where it is half separated. CALIBRATED with the sharpness to the least speeds flown at idle:
        // NASA TP-1636 fig. 23(b), 47.5 KCAS at 950 kg, and the handbook's figure 5-3. The angle limit stands clear of it.
        cl_max: 2.00,
        max_alpha: 0.48,
        stall_sharpness: WING_STALL_SHARPNESS,
        drag_min: 0.008,
        induced: 1.0 / (PI * 0.8 * aspect),
        moment: -0.05,
        post_stall: POST_STALL_LIFT,
        plate: WING_PLATE,
        held: (0.0, 0.0),
    };
    // Constant 1.63 m chord inboard, tapering to 1.13 m at the tip.
    let chord_at = |y: f64| {
        if y < 2.6 {
            1.63
        } else {
            1.63 - (y - 2.6) / (half - 2.6) * 0.50
        }
    };
    let dihedral = Angle::from_degrees(1.73);
    // Geometric dihedral plus the high wing's interference; orients the normals only.
    let effective = Angle::from_degrees(1.73 + INTERFERENCE_DIHEDRAL);
    let mean_chord = WING_AREA / WING_SPAN;
    let mut strips = Vec::new();
    for side in [Side::Left, Side::Right] {
        let sign = match side {
            Side::Left => -1.0,
            Side::Right => 1.0,
        };
        for i in 0..STRIPS {
            let width = half / STRIPS as f64;
            let y = (i as f64 + 0.5) * width;
            let eta = y / half;
            let incidence = Angle::from_degrees(2.5 - 3.0 * eta);
            let chord = chord_at(y);
            strips.push(Strip {
                at: v(WING_AT.0, sign * y, WING_AT.1 - y * dihedral.tan()),
                chord_dir: v(incidence.cos(), 0.0, -incidence.sin()),
                normal: v(
                    -effective.cos() * incidence.sin(),
                    -sign * effective.sin() * incidence.cos(),
                    -effective.cos() * incidence.cos(),
                ),
                area: width * chord,
                chord,
                loading: num::sqrt(1.0 - eta * eta) * mean_chord / chord,
                roll_relief: WING_ROLL_RELIEF * roll_relief(aspect),
                section,
                // Ailerons span roughly the outer 40%.
                hinge: if eta > 0.6 { Hinge::Aileron { effect: 0.40 * roll_relief(aspect), travel: 0.30, side } } else { Hinge::Fixed },
                wash: Wash::Free,
                plane: Plane::Wing { span: WING_SPAN },
                // The single-slotted flap, by the part of this strip's span it covers.
                flap: {
                    let (inner, outer) = (y - 0.5 * width, y + 0.5 * width);
                    let covered = (outer.min(FLAP_SPAN.1) - inner.max(FLAP_SPAN.0)).max(0.0) / width;
                    if covered > 0.0 {
                        Some((side, covered))
                    } else {
                        None
                    }
                },
                rig: if eta > 0.6 { -sign * AILERON_RIG } else { 0.0 },
            });
        }
    }
    normalised(strips)
}

fn tailplane() -> Vec<Strip> {
    const STRIPS: usize = 2;
    // 36.09 ft^2 (Jane's): tailplane and elevators.
    let (area, span) = (36.09 * FT2, TAIL_SPAN);
    let aspect = span * span / area;
    let section = Section {
        lift_slope: 0.9 * TAIL_EFFICIENCY * helmbold(aspect),
        aspect,
        slope_factor: 0.9 * TAIL_EFFICIENCY,
        zero_lift_alpha: 0.0,
        cl_max: 1.2,
        max_alpha: 0.30,
        stall_sharpness: 40.0,
        drag_min: 0.009,
        induced: 1.0 / (PI * 0.8 * aspect),
        moment: 0.0,
        post_stall: POST_STALL_LIFT_TAIL,
        plate: 1.0,
        held: (ELEVATOR_HELD_UNLOADING, ELEVATOR_HELD_LOADING),
    };
    let wing_aspect = WING_SPAN * WING_SPAN / WING_AREA;
    // -3 deg 30 min (service manual D2065-3-13, fig. 1-1).
    let incidence = Angle::from_degrees(-3.5);
    let chord = area / span;
    let mut strips = Vec::new();
    for sign in [-1.0, 1.0] {
        for i in 0..STRIPS {
            let width = span / 2.0 / STRIPS as f64;
            let y = (i as f64 + 0.5) * width;
            let eta = y / (span / 2.0);
            strips.push(Strip {
                at: v(-TAIL_ARM, sign * y, -0.25),
                chord_dir: v(incidence.cos(), 0.0, -incidence.sin()),
                normal: v(-incidence.sin(), 0.0, -incidence.cos()),
                area: width * chord,
                chord,
                loading: num::sqrt(1.0 - eta * eta),
                roll_relief: roll_relief(aspect),
                section,
                hinge: Hinge::Elevator { effect: ELEVATOR_EFFECT, up: ELEVATOR_UP, down: ELEVATOR_DOWN },
                wash: Wash::BehindWing { per_cl: DOWNWASH * 2.0 / (PI * wing_aspect) },
                plane: Plane::Tailplane { span: TAIL_SPAN },
                flap: None,
                rig: 0.0,
            });
        }
    }
    normalised(strips)
}

fn fin() -> Vec<Strip> {
    const STRIPS: usize = 4;
    let height = FIN_HEIGHT;
    let area = 0.5 * (FIN_ROOT_CHORD + FIN_TIP_CHORD) * height;
    let aspect = FIN_END_PLATE * height * height / area;
    let section = Section {
        lift_slope: 0.9 * FIN_EFFICIENCY * helmbold(aspect),
        aspect,
        slope_factor: 0.9 * FIN_EFFICIENCY,
        zero_lift_alpha: 0.0,
        cl_max: 1.2,
        max_alpha: 0.30,
        stall_sharpness: 40.0,
        drag_min: 0.009,
        induced: 1.0 / (PI * 0.8 * aspect),
        moment: 0.0,
        post_stall: POST_STALL_LIFT_TAIL,
        plate: 1.0,
        held: (0.0, 0.0),
    };
    let strips = (0..STRIPS)
        .map(|i| {
            let width = height / STRIPS as f64;
            let up = (i as f64 + 0.5) * width;
            let eta = up / height;
            let chord = FIN_ROOT_CHORD + (FIN_TIP_CHORD - FIN_ROOT_CHORD) * eta;
            let station = FIN_QUARTER_CHORD.0 + (FIN_QUARTER_CHORD.1 - FIN_QUARTER_CHORD.0) * eta;
            Strip {
                at: v(station_x(station), 0.0, FIN_ROOT_Z - up),
                chord_dir: v(1.0, 0.0, 0.0),
                normal: v(0.0, 1.0, 0.0),
                area: width * chord,
                chord,
                loading: num::sqrt(1.0 - eta * eta),
                roll_relief: 1.0,
                section,
                hinge: Hinge::Rudder { effect: 0.50, travel: 0.30 },
                wash: Wash::Free,
                plane: Plane::Fin,
                flap: None,
                rig: RUDDER_TAB,
            }
        })
        .collect();
    normalised(strips)
}

const PSI: f64 = 6_894.757;
const INCH: f64 = 0.0254;
/// Main tyres, 6.00-6 type III: outside diameter 16.80 to 17.50 in and section width 5.90 to 6.30 in (MIL-T-5041G
/// table IX; the middle of each), rated inflation 42 psi for the 6-ply rating (table III). Inflated to 28 psi (FROM
/// MEMORY, UNVERIFIED: the 172P handbook's main tyre pressure).
const MAIN_TYRE: Tyre = Tyre::type_iii(17.15 * INCH, 6.10 * INCH, 28.0 * PSI, 42.0 * PSI);
/// Nose tyre, 5.00-5 type III: 14.2 in by 4.95 in, rated 50 psi, inflated to 34 psi (all FROM MEMORY, UNVERIFIED).
const NOSE_TYRE: Tyre = Tyre::type_iii(14.2 * INCH, 4.95 * INCH, 34.0 * PSI, 50.0 * PSI);

/// Fuselage stations of the wheels, inches aft of the datum (the firewall's front face). The wheel base is 65 in
/// (172P handbook, figure 1-1, three view; that page is not among `docs/sources`). The main wheels' station is not
/// printed in the handbook (its weighing procedure, section 6, has it measured on each aircraft): 58.2 in is FROM
/// WEIGHING RECORDS AS OWNERS REPORT THEM (58 in, nose wheel -7 in), UNVERIFIED against the manufacturer's
/// maintenance manual, and agrees with JSBSim's c172p (58.2 and -6.8; a cross-check only). The legs were at 56.4 and
/// -8.6 in (0.30 m aft and 1.35 m ahead of the reference centre of mass).
pub const MAIN_STATION: f64 = 58.2;
pub const NOSE_STATION: f64 = MAIN_STATION - 65.0;

/// How far the nose tyre reaches below the main ones with every leg extended, m. NASA's dimensioned drawing of its own 172
/// (TP-1927, NTRS 19820008195, figure 1) prints the standing aircraft's ground line at 5 degrees to its water line. A parked
/// 172P in a photograph stands 4 to 6 degrees nose up, and the handbook's 11 3/4 in under the propeller needs 4 to 6
/// (docs/c172-photogrammetry.md). 65 in x tan 5 degrees, less the 19 mm that the main legs give more than the nose leg
/// at the reference loading. It was 0, which stood the aircraft 0.9 degrees nose down.
const NOSE_REACH: f64 = 0.125;

/// A station (in) as body x from the reference centre of mass, m.
fn station_x(station: f64) -> f64 {
    -(station - super::mass::reference_station()) * super::mass::IN
}

fn gear() -> Vec<GearLeg> {
    let main = GearLeg {
        tread: Tread::Tyre(MAIN_TYRE),
        at: v(station_x(MAIN_STATION), 1.27, 1.20),
        stiffness: 52_000.0,
        damping: 4_500.0,
        max_travel: 0.35,
        rolling_friction: 0.02,
        side_friction: 0.7,
        steering: Steering::Fixed,
        braking: Braking::Toe { mu: 0.4, side: Side::Right },
    };
    vec![
        GearLeg {
            at: v(station_x(NOSE_STATION), 0.0, 1.20 + NOSE_REACH),
            stiffness: 23_000.0,
            damping: 2_500.0,
            steering: Steering::Steered(super::NOSE_STEERING),
            braking: Braking::None,
            tread: Tread::Tyre(NOSE_TYRE),
            ..main
        },
        GearLeg { at: v(station_x(MAIN_STATION), -1.27, 1.20), braking: Braking::Toe { mu: 0.4, side: Side::Left }, ..main },
        main,
        // Tail skid: an over-rotation scrapes instead of ending the flight.
        GearLeg {
            at: v(-4.6, 0.0, 0.15),
            stiffness: 80_000.0,
            damping: 6_000.0,
            rolling_friction: 0.5,
            side_friction: 0.5,
            braking: Braking::None,
            tread: Tread::Skid { stiffness: 80_000.0 },
            ..main
        },
    ]
}

/// The airframe's parts as data.
pub struct Airframe {
    pub strips: Vec<Strip>,
    pub fuselage: Fuselage,
    pub gear: Vec<GearLeg>,
    pub structure: Vec<(Part, V<Body>)>,
    pub eye: V<Body>,
    pub rest_height: f64,
    pub rest_pitch: f64,
}

pub fn airframe() -> Airframe {
    let tip_z = WING_AT.1 - WING_SPAN / 2.0 * Angle::from_degrees(1.73).tan();
    Airframe {
        strips: wing().into_iter().chain(tailplane()).chain(fin()).collect(),
        // Drag area along x: CALIBRATED to the handbook's cruise speed at 66 % power, 8,000 ft (112 KTAS at 2,500 rpm,
        // C172P POH fig. 5-8 in NTSB docket item 40478291; `tests/c172_power.rs`). It was 0.31, set to a recalled glide; 0.37 while the tailplane had only its fixed part's area (21.9 ft^2).
        // IDENTIFIED jointly (see TAIL_EFFICIENCY), each within its prior: Munk volume in pitch 5.3 +- 2.4 m^3 with
        // the wing attached. Small angles fix only the sum: the slender body's share is theory's 2.3 m^3 (it holds at
        // any angle, so it shapes the spin), the 3.0 left rides on the wing's upwash (Multhopp's forebody and the
        // destabilising terms the model has no structure for) and goes with it in the stall; in yaw 2.13 +- 0.8 m^3;
        // linear side force 3.2 +- 0.5 m^2 (CY_beta -0.2 per rad of body, DATCOM order) at 1.05 +- 0.6 m forward
        // of the centre of mass.
        fuselage: Fuselage {
            drag_area: v(0.328, 1.0, 1.0),
            munk_volume: 2.3,
            munk_upwash: 3.0,
            munk_yaw: 2.13,
            side_area: 3.2,
            side_at: v(1.05, 0.0, 0.2),
            scrub_area: SCRUB_AREA,
            // ESTIMATE from the three-view (service manual D2065-3-13 fig. 1-1: length 26 ft 11 in, cabin 39.5 in
            // wide; firewall about 1.45 m ahead of the reference centre of mass, tail cone ending 5.8 m behind it):
            // (centre x, z), planform, side, m. The cabin under the wing has no planform of its own (the wing's strips
            // carry that flow), and the last slice's planform is mostly under the tailplane.
            slices: [
                Slice { at: (1.85, 0.10), plan: 0.90, side: 0.81 },
                Slice { at: (0.90, 0.00), plan: 1.21, side: 1.49 },
                Slice { at: (-0.43, 0.00), plan: 0.0, side: 2.11 },
                Slice { at: (-1.80, -0.10), plan: 1.01, side: 1.31 },
                Slice { at: (-3.00, -0.20), plan: 0.72, side: 1.08 },
                Slice { at: (-4.20, -0.30), plan: 0.54, side: 0.90 },
                Slice { at: (-5.30, -0.35), plan: 0.15, side: 0.60 },
            ],
        },
        gear: gear(),
        structure: vec![
            (Part::Nose, v(2.0, 0.0, 0.55)),
            (Part::LeftWingtip, v(WING_AT.0, -WING_SPAN / 2.0, tip_z)),
            (Part::RightWingtip, v(WING_AT.0, WING_SPAN / 2.0, tip_z)),
            (Part::Roof, v(0.0, 0.0, -1.3)),
        ],
        eye: v(0.10, 0.0, -0.29),
        rest_height: 1.143,
        rest_pitch: 5.0 * PI / 180.0,
    }
}
