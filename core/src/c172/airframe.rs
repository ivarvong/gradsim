//! The Cessna 172P's airframe as data: lifting strips, fuselage, propeller, gear, structure points.
//!
//! Sources. Reference geometry, mass and inertia: JSBSim `c172p.xml` (wing 174 ft^2, span 35.8 ft,
//! chord 4.9 ft, horizontal tail 21.9 ft^2 at 15.7 ft, vertical tail 16.5 ft^2, Ixx/Iyy/Izz
//! 948/1346/1967 slug ft^2, aero reference 2.2 in aft and 22.9 in above the CG, eye point).
//! Planform taper, washout and dihedral: Cessna 172 type data (NACA 2412, +1.5 deg root to
//! -1.5 deg tip, 1.73 deg dihedral). Lift slopes: Helmbold's finite-wing formula.
//! Wing-fuselage interference of a high wing is represented as extra effective dihedral (DATCOM estimate).
//! Calibrated against performance, and labelled so in the tests: wing `cl_max`, the wing rigging
//! datum (+1 deg), fuselage `drag_area.x`, tailplane incidence, propeller curve.
use super::aero::{helmbold, Fuselage, Hinge, Plane, Section, Side, Strip, Wash};
use crate::frames::{v, Body, V};
use crate::num::{self, Angle};
use crate::vehicle::{Braking, GearLeg, Part, Steering, Tread, Tyre};
use core::f64::consts::PI;

pub const WING_AREA: f64 = 16.17;
pub const WING_SPAN: f64 = 10.91;
const TAIL_SPAN: f64 = 3.45;
const WING_AT: (f64, f64) = (-0.056, -0.58);
const TAIL_ARM: f64 = 4.79;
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
        cl_max: 1.86,
        max_alpha: 0.40,
        stall_sharpness: 120.0,
        drag_min: 0.008,
        induced: 1.0 / (PI * 0.8 * aspect),
        moment: -0.05,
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
    // Geometric dihedral plus 2.4 deg for high-wing fuselage interference; orients the normals only.
    let effective = Angle::from_degrees(1.73 + 2.4);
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
                roll_relief: roll_relief(aspect),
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
    let (area, span) = (2.035, TAIL_SPAN);
    let aspect = span * span / area;
    let section = Section {
        lift_slope: 0.9 * helmbold(aspect),
        aspect,
        slope_factor: 0.9,
        zero_lift_alpha: 0.0,
        cl_max: 1.2,
        max_alpha: 0.30,
        stall_sharpness: 40.0,
        drag_min: 0.009,
        induced: 1.0 / (PI * 0.8 * aspect),
        moment: 0.0,
    };
    let wing_aspect = WING_SPAN * WING_SPAN / WING_AREA;
    let incidence = Angle::from_degrees(-2.0);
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
                hinge: Hinge::Elevator { effect: 0.65, travel: 0.44 },
                wash: Wash::BehindWing { per_cl: 2.0 / (PI * wing_aspect) },
                plane: Plane::Tailplane { span: TAIL_SPAN },
                flap: None,
                rig: 0.0,
            });
        }
    }
    normalised(strips)
}

fn fin() -> Vec<Strip> {
    const STRIPS: usize = 2;
    let (area, height) = (1.533, 1.6);
    let aspect = height * height / area;
    let section = Section {
        lift_slope: 0.9 * helmbold(aspect),
        aspect,
        slope_factor: 0.9,
        zero_lift_alpha: 0.0,
        cl_max: 1.2,
        max_alpha: 0.30,
        stall_sharpness: 40.0,
        drag_min: 0.009,
        induced: 1.0 / (PI * 0.8 * aspect),
        moment: 0.0,
    };
    let chord = area / height;
    let strips = (0..STRIPS)
        .map(|i| {
            let width = height / STRIPS as f64;
            let up = (i as f64 + 0.5) * width;
            let eta = up / height;
            Strip {
                at: v(-TAIL_ARM, 0.0, -0.25 - up),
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
            at: v(station_x(NOSE_STATION), 0.0, 1.20),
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
}

pub fn airframe() -> Airframe {
    let tip_z = WING_AT.1 - WING_SPAN / 2.0 * Angle::from_degrees(1.73).tan();
    Airframe {
        strips: wing().into_iter().chain(tailplane()).chain(fin()).collect(),
        // Drag area along x: CALIBRATED to the handbook's cruise speed at 66 % power, 8,000 ft (112 KTAS at 2,500 rpm,
        // C172P POH fig. 5-8 in NTSB docket item 40478291; `tests/c172_power.rs`). It was 0.31, set to a recalled glide.
        // The fuselage's side force and split Munk volumes are in the model (`aero::Fuselage`) and identified in
        // `tests/ident.rs`; with this tail they are held at slender-body theory and zero side force (lab notebook,
        // section 6: the identified set with the sourced tail settles a flat spin).
        fuselage: Fuselage {
            drag_area: v(0.37, 1.0, 1.0),
            munk_volume: 2.3,
            munk_upwash: 0.0,
            munk_yaw: 2.3,
            side_area: 0.0,
            side_at: v(0.0, 0.0, 0.0),
        },
        gear: gear(),
        structure: vec![
            (Part::Nose, v(2.0, 0.0, 0.55)),
            (Part::LeftWingtip, v(WING_AT.0, -WING_SPAN / 2.0, tip_z)),
            (Part::RightWingtip, v(WING_AT.0, WING_SPAN / 2.0, tip_z)),
            (Part::Roof, v(0.0, 0.0, -1.3)),
        ],
        eye: v(0.10, 0.0, -0.29),
        rest_height: 1.12,
    }
}
