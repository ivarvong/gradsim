//! The fixed-pitch propeller by blade-element momentum theory, swept around the disc so that inflow across it
//! (angle of attack and sideslip at the hub) loads the descending blade more than the rising one.
//!
//! Method: Glauert's blade-element momentum theory with Prandtl's tip loss (McCormick, Aerodynamics, Aeronautics and
//! Flight Mechanics, 2nd ed., ch. 6). At each of `STATIONS` radii the axial and swirl induction are found by a
//! fixed number of relaxed iterations of the axisymmetric problem; the forces are then summed at `AZIMUTHS`
//! positions per revolution with the hub's in-plane velocity added to each element's tangential speed. That
//! asymmetry is the P-factor: an explicit, separately testable consequence (`Output::moment` about the hub, and the
//! in-plane `Output::normal` force).
//!
//! Geometry: McCauley 1C160/DTM7557, two blades, 75 in diameter, 57 in pitch (the model designation's numbers;
//! the landplane propeller listed for the 172P in FAA TCDS 3A12 Rev. 89, p. 14: hub 1C160/DTM 7557, diameter not
//! over 75 in, not under 74 in), a constant geometric pitch (helical blade) from 0.2 R to the tip. Chord:
//! `prop_chord` table, an ESTIMATE, scaled by a factor CALIBRATED to a static speed of 2360 rpm (the middle of the
//! certificate's static range at maximum permissible throttle, "not over 2420, not under 2300", TCDS 3A12 p. 14). Section: a cambered propeller section (Clark Y family; lift slope 5.7 per rad, zero lift at -4 deg,
//! maximum lift 1.25, drag 0.010 + 0.008 cl^2), with Prandtl-Glauert below Mach 0.75 and a drag rise above (ESTIMATES).
use crate::frames::{v, Body, V};
use crate::num;
use crate::sr71::table::Table;
use core::f64::consts::PI;

pub const STATIONS: usize = 8;
pub const AZIMUTHS: usize = 4;
pub const BLADES: f64 = 2.0;
pub const RADIUS: f64 = 75.0 * 0.0254 / 2.0;
pub const PITCH: f64 = 57.0 * 0.0254;
/// The chord table's scale: CALIBRATED to a static speed of 2360 rpm at full throttle, sea level, standard day, full
/// rich (TCDS 3A12 Rev. 89 p. 14: 2300-2420 rpm). It puts the chord at 0.75 R near 0.15 m (6 in).
pub const CHORD_SCALE: f64 = 1.82;
const ROOT: f64 = 0.2;
/// The blade section's maximum lift coefficient. CALIBRATED (with `CHORD_SCALE`): see the module notes.
pub const SECTION_CL_MAX: f64 = 1.45;

#[derive(Clone, Debug, PartialEq)]
pub struct Propeller {
    /// Chord over tip radius against radius over tip radius.
    pub chord: Table,
    /// Calibration factor on the chord.
    pub chord_scale: f64,
    /// Hub position from the centre of mass of the reference loading.
    pub hub: V<Body>,
}

/// What the propeller does at one instant.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Output {
    /// Thrust along body x, N.
    pub thrust: f64,
    /// Aerodynamic torque resisting the rotation, N m.
    pub torque: f64,
    /// In-plane force of the disc (body y, z), N.
    pub normal: V<Body>,
    /// Moment about the hub from the disc's uneven loading (the P-factor), N m.
    pub moment: V<Body>,
}

impl Output {
    pub const NONE: Output = Output { thrust: 0.0, torque: 0.0, normal: V::ZERO, moment: V::ZERO };
}

/// Section lift and drag at angle of attack `a` (rad) and Mach `m`.
fn section(a: f64, m: f64) -> (f64, f64) {
    let a0 = -4.0 * PI / 180.0;
    let rel = a - a0;
    let slope = 5.7 / num::sqrt(1.0 - m.min(0.75) * m.min(0.75));
    let stall = SECTION_CL_MAX / 5.7;
    let gate = |x: f64| 1.0 / (1.0 + num::exp(-40.0 * x));
    let sep = (gate(rel - stall) + gate(-rel - stall)).min(1.0);
    let (s, c) = (num::sin(a), num::cos(a));
    let cl_att = slope * rel;
    let cl = (1.0 - sep) * cl_att + sep * 2.0 * s * c;
    let rise = (m - 0.75).max(0.0);
    let cd = 0.010 + (1.0 - sep) * 0.008 * cl_att * cl_att + sep * 2.0 * s * s + 4.0 * rise * rise;
    (cl, cd)
}

/// Prandtl's tip-loss factor.
fn tip_loss(r: f64, phi: f64) -> f64 {
    let s = num::sin(phi).abs().max(1e-3);
    let f = BLADES * (RADIUS - r) / (2.0 * r * s);
    let e = num::exp(-f).clamp(0.0, 1.0);
    // acos(e) = pi/2 - asin(e)
    (2.0 / PI) * (0.5 * PI - num::asin(e))
}

impl Propeller {
    fn chord_at(&self, x: f64) -> f64 {
        self.chord.linear(x) * self.chord_scale * RADIUS
    }

    /// The propeller at speed `w` (rad/s, positive turning clockwise seen from behind: +x body), air density
    /// `density`, speed of sound `sound`, the hub moving through the air at `u` (body axes).
    pub fn evaluate(&self, w: f64, density: f64, sound: f64, u: V<Body>) -> Output {
        let axial = u.x;
        if w.abs() < 0.5 && axial.abs() < 0.5 {
            return Output::NONE;
        }
        let dr = (1.0 - ROOT) * RADIUS / STATIONS as f64;
        let mut thrust = 0.0;
        let mut torque = 0.0;
        let mut normal = V::ZERO;
        let mut moment = V::ZERO;
        for i in 0..STATIONS {
            let r = (ROOT + (i as f64 + 0.5) * (1.0 - ROOT) / STATIONS as f64) * RADIUS;
            let chord = self.chord_at(r / RADIUS);
            let beta = num::atan2(PITCH, 2.0 * PI * r);
            // Axisymmetric induction: axial v and swirl factor a', relaxed fixed-point iterations.
            let (mut vi, mut ap) = (0.0, 0.0);
            for _ in 0..12 {
                let va = axial + vi;
                let vt = w * r * (1.0 - ap);
                let phi = num::atan2(va, vt);
                let w2 = va * va + vt * vt;
                let (cl, cd) = section(beta - phi, num::sqrt(w2) / sound);
                let (sp, cp) = (num::sin(phi), num::cos(phi));
                let q = 0.5 * density * w2 * chord * dr * BLADES;
                let dt = q * (cl * cp - cd * sp);
                let dq = q * (cl * sp + cd * cp) * r;
                let f = tip_loss(r, phi);
                let k = 4.0 * PI * r * density * f * dr;
                let disc = axial * axial + 4.0 * dt / k;
                let vi_new = 0.5 * (-axial + num::sqrt(disc.max(0.0)));
                let base = (axial + vi_new).abs().max(0.5);
                let ap_new = if w.abs() > 1.0 { (dq / (k * r * r * base * w)).clamp(-0.5, 0.5) } else { 0.0 };
                vi = 0.5 * vi + 0.5 * vi_new;
                ap = 0.5 * ap + 0.5 * ap_new;
            }
            // The revolution: each azimuth with the hub's in-plane velocity on the element's tangential speed.
            for j in 0..AZIMUTHS {
                let psi = 2.0 * PI * j as f64 / AZIMUTHS as f64;
                let (s, c) = (num::sin(psi), num::cos(psi));
                let radial: V<Body> = v(0.0, c, s);
                let tangent: V<Body> = v(0.0, -s, c);
                let va = axial + vi;
                let vt = w * r * (1.0 - ap) + u.dot(tangent);
                let phi = num::atan2(va, vt);
                let w2 = va * va + vt * vt;
                let (cl, cd) = section(beta - phi, num::sqrt(w2) / sound);
                let (sp, cp) = (num::sin(phi), num::cos(phi));
                let q = 0.5 * density * w2 * chord * dr * BLADES / AZIMUTHS as f64;
                let dt = q * (cl * cp - cd * sp);
                let df = q * (cl * sp + cd * cp);
                let force = v(dt, 0.0, 0.0) - tangent * df;
                let at = radial * r;
                thrust += dt;
                torque += df * r;
                normal = normal + v(0.0, force.y, force.z);
                moment = moment + at.cross(force);
            }
        }
        Output { thrust, torque, normal, moment: v(0.0, moment.y, moment.z) }
    }
}

/// The slipstream behind the disc by momentum theory: the far-wake axial velocity increase over free stream (m/s),
/// the contracted radius (m), and the swirl speed at its edge (m/s), from thrust `t`, torque `q`, axial speed `v0`.
pub fn slipstream(t: f64, q: f64, density: f64, v0: f64) -> (f64, f64, f64) {
    let area = PI * RADIUS * RADIUS;
    let v0 = v0.max(0.0);
    let vi = 0.5 * (-v0 + num::sqrt(v0 * v0 + 2.0 * t.max(0.0) / (density * area)));
    let increase = 2.0 * vi;
    let radius = RADIUS * num::sqrt((v0 + vi).max(0.1) / (v0 + 2.0 * vi).max(0.1));
    // Angular momentum flux: q = mdot v_t r_e, with mdot = rho A (v0 + vi) and r_e = 0.7 R (CHOSEN).
    let mdot = density * area * (v0 + vi).max(0.5);
    let swirl = q.max(0.0) / (mdot * 0.7 * RADIUS);
    (increase, radius, swirl)
}
