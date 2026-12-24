//! Weight and balance: the empty airframe, the payload at its stations, the fuel in two wing tanks. Mass, centre of
//! mass and inertia follow the loading and the fuel as it burns (the fuel is in the integrated stores).
//!
//! Stations are inches aft of the datum (the front face of the firewall), as the 172P's loading charts use them.
//! The airframe's geometry (`airframe`) is placed about the centre of mass of the reference loading below; a
//! different loading moves the centre of mass and every lever arm with it.
//!
//! Sources: fuel weighs 6 lb per US gallon (PHAK FAA-H-8083-25C ch. 11). FAA TCDS 3A12 Rev. 89 (15 Sep 2026), Model
//! 172P, p. 15 and NOTE 1 p. 18: two 21.5 gal tanks in the wings at +48, 40 gal usable, unusable fuel 18 lb at +46
//! (1.5 gal a tank; modelled at the tanks' +48); front seats +34 to +46 (37 in here: a seat position, CHOSEN), rear
//! seats +73, baggage 120 lb at +95; datum the lower front face of the firewall. FROM MEMORY, UNVERIFIED (the
//! handbook's section 6 was not obtained): baggage area 2 at 123 in (50 lb);
//! ESTIMATES: empty weight 1,474 lb at 39.0 in without fuel, the tanks' lateral centroid 1.8 m from the centreline,
//! seats 0.3 m either side, the airframe's own inertia (the reference loading's 1,562 / 1,950 / 2,750 kg m^2 less its
//! point masses).
use super::Params;
use crate::frames::{v, Body, V};
use crate::num::Scalar;
use simkernel::body::{Inertia, MassProps};

pub const LB: f64 = 0.453_592_37;
pub const IN: f64 = 0.0254;
pub const GALLON_KG: f64 = 6.0 * LB;
pub const TANK_CAPACITY_GAL: f64 = 21.5;
pub const TANK_UNUSABLE_GAL: f64 = 1.5;
pub const FUEL_ARM: f64 = 48.0;
pub const FRONT_ARM: f64 = 37.0;
pub const REAR_ARM: f64 = 73.0;
pub const BAGGAGE1_ARM: f64 = 95.0;
pub const BAGGAGE2_ARM: f64 = 123.0;
pub const EMPTY_LB: f64 = 1474.0;
pub const EMPTY_ARM: f64 = 39.0;
pub const TANK_Y: f64 = 1.8;
pub const TANK_Z: f64 = -0.6;
const SEAT_Y: f64 = 0.3;

/// Payload by station, kg.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Loading {
    pub front: f64,
    pub rear: f64,
    pub baggage1: f64,
    pub baggage2: f64,
}

impl Loading {
    /// The reference loading: 340 lb in front, 300 lb behind, 28 lb of baggage; with full tanks 2,400 lb.
    pub const REFERENCE: Loading = Loading { front: 340.0 * LB, rear: 300.0 * LB, baggage1: 28.0 * LB, baggage2: 0.0 };
}

pub fn full_tank() -> f64 {
    TANK_CAPACITY_GAL * GALLON_KG
}

pub fn unusable() -> f64 {
    TANK_UNUSABLE_GAL * GALLON_KG
}

/// A point mass: kg, station (in), body y and z (m, about the reference centre of mass's waterline).
type Point<T = f64> = (T, f64, f64, f64);

fn points<T: Scalar>(l: &Loading, fuel: [T; 2]) -> [Point<T>; 9] {
    let c = T::from_f64;
    [
        (c(EMPTY_LB * LB), EMPTY_ARM, 0.0, 0.0),
        (c(0.5 * l.front), FRONT_ARM, -SEAT_Y, 0.1),
        (c(0.5 * l.front), FRONT_ARM, SEAT_Y, 0.1),
        (c(0.5 * l.rear), REAR_ARM, -SEAT_Y, 0.1),
        (c(0.5 * l.rear), REAR_ARM, SEAT_Y, 0.1),
        (c(l.baggage1), BAGGAGE1_ARM, 0.0, 0.1),
        (c(l.baggage2), BAGGAGE2_ARM, 0.0, 0.0),
        (fuel[0], FUEL_ARM, -TANK_Y, TANK_Z),
        (fuel[1], FUEL_ARM, TANK_Y, TANK_Z),
    ]
}

/// Mass, centre-of-mass station (in) and lateral offset (m) of a loading.
pub fn balance(l: &Loading, fuel: [f64; 2]) -> (f64, f64, f64) {
    let p = points(l, fuel);
    let m: f64 = p.iter().map(|x| x.0).sum();
    let station = p.iter().map(|x| x.0 * x.1).sum::<f64>() / m;
    let y = p.iter().map(|x| x.0 * x.2).sum::<f64>() / m;
    (m, station, y)
}

/// The reference station: the centre of mass of the reference loading with full tanks.
pub fn reference_station() -> f64 {
    balance(&Loading::REFERENCE, [full_tank(); 2]).1
}

/// A point's position in body axes about the reference centre of mass.
fn body(station: f64, y: f64, z: f64, reference: f64) -> V<Body> {
    v(-(station - reference) * IN, y, z)
}

/// The reference loading's inertia, kg m^2. MEASURED on NASA's 172: TP-1927 (NTRS 19820008195) table I gives 1,929 / 1,971 /
/// 3,121 at 894 kg with wing-tip booms and cameras, and p. 4 what those added, 23.5 %, almost 1 % and 13.5 %. Without them:
/// 1,562 / 1,950 / 2,750. The report does not give the fuel aboard; taken here as this loading's, which is right to about
/// 200 in roll. It was 1,285 / 1,825 / 2,667, JSBSim's c172p, not measured; `tests/ident.rs` had found Langley's airplane at
/// 1.45 +- 0.10 times that in roll without knowing why.
const REFERENCE_INERTIA: [f64; 3] = [1562.0, 1950.0, 2750.0];

/// The mass properties for a loading and fuel, and the centre of mass's offset from the reference one (body axes):
/// every lever arm measured from the reference centre of mass is shifted by minus this offset.
pub fn mass_props<T: Scalar>(l: &Loading, fuel: [T; 2]) -> (MassProps<T>, V<Body, T>) {
    mass_props_with(l, fuel, None)
}

/// `mass_props` with the mass parameters varied (`c172::Params`: factors on the mass and on the three moments, the
/// centre of mass moved along body x). `None` is the vehicle as built, with no arithmetic added.
pub fn mass_props_with<T: Scalar>(l: &Loading, fuel: [T; 2], params: Option<&Params<T>>) -> (MassProps<T>, V<Body, T>) {
    let reference = reference_station();
    let point_inertia = |pts: &[Point<T>], about: V<Body, T>| {
        pts.iter().fold([T::ZERO; 3], |acc, &(m, s, y, z)| {
            let r = body(s, y, z, reference).lift::<T>() - about;
            [acc[0] + m * (r.y * r.y + r.z * r.z), acc[1] + m * (r.x * r.x + r.z * r.z), acc[2] + m * (r.x * r.x + r.y * r.y)]
        })
    };
    // The airframe's own inertia: the reference total less its point masses about the reference centre.
    let ref_pts = points(&Loading::REFERENCE, [T::from_f64(full_tank()); 2]);
    let ref_points = point_inertia(&ref_pts, V::ZERO);
    let c = T::from_f64;
    let own = [c(REFERENCE_INERTIA[0]) - ref_points[0], c(REFERENCE_INERTIA[1]) - ref_points[1], c(REFERENCE_INERTIA[2]) - ref_points[2]];
    let pts = points(l, fuel);
    let m = pts.iter().fold(T::ZERO, |acc, x| acc + x.0);
    let cg = pts.iter().fold(V::ZERO, |acc, &(pm, s, y, z)| acc + body(s, y, z, reference).lift::<T>() * pm) * m.recip();
    // The airframe's own (distributed) inertia stays as it is; its mass is the empty point mass, carried in `pts`.
    let now = point_inertia(&pts, cg);
    let i = v(own[0] + now[0], own[1] + now[1], own[2] + now[2]);
    match params {
        None => (MassProps { mass: m, inertia: Inertia::Principal(i) }, cg),
        Some(p) => (
            MassProps { mass: m * p.mass, inertia: Inertia::Principal(v(i.x * p.ixx, i.y * p.iyy, i.z * p.izz)) },
            cg + v(p.cg_x, T::ZERO, p.cg_z),
        ),
    }
}
