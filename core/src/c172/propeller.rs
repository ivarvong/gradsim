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
//! Geometry: McCauley 1C160/DTM7557, two blades, 75 in diameter (the landplane propeller listed for the 172P in
//! FAA TCDS 3A12 Rev. 89, p. 14: hub 1C160/DTM 7557, diameter not over 75 in, not under 74 in). Chord and the
//! chord-line angle at each station are Ho's measurements (ERAU master's thesis, 2000, table 7, the "chord
//! geometrical pitch angle" he fed to ROTOR II), not a constant-pitch helix of the designation's 57 in. Section: a
//! cambered propeller section (Clark Y family; lift slope 5.7 per rad, zero lift at -4 deg), with Prandtl-Glauert
//! below Mach 0.75 and a drag rise above. The lift slope, the zero-lift angle and the drag are ESTIMATES.
use crate::frames::{v, Body, V};
use crate::num;
use crate::sr71::table::Table;
use core::f64::consts::PI;

pub const STATIONS: usize = 8;
pub const AZIMUTHS: usize = 4;
pub const BLADES: f64 = 2.0;
pub const RADIUS: f64 = 75.0 * 0.0254 / 2.0;
const ROOT: f64 = 0.2;
/// The blade section's maximum lift coefficient. ESTIMATE. It sets how hard the blade stalls at low advance ratio,
/// and with it the static thrust and the static rpm: 1.70 puts the full-throttle static rpm inside the TCDS band
/// and the static thrust near the 465 lbf Chen measured on a 172 (ZS-MWL, O-320, McCauley 1C160).
pub const SECTION_CL_MAX: f64 = 1.70;
/// Attached-flow lift slope per radian. A cambered section runs a little under the thin-aerofoil 2 pi. ESTIMATE.
const LIFT_SLOPE: f64 = 5.7;
/// Added to Ho's measured chord-line angle, degrees. His chord line at 0.75 R is 23.4 deg and the McCauley "7557"
/// designation is a 57 in flat-face pitch, 17.9 deg at the same station; the section's aerodynamic pitch lies
/// between the two references and this is the only free angle. One degree finer is the value at which the thrust
/// curve meets the short-field roll, the maximum speed and the 75 % cruise together.
const PITCH_BIAS_DEG: f64 = -1.0;

#[derive(Clone, Debug, PartialEq)]
pub struct Propeller {
    /// Chord over tip radius against radius over tip radius.
    pub chord: Table,
    /// Chord-line angle, degrees, against radius over tip radius.
    pub beta_deg: Table,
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
    let slope = LIFT_SLOPE / num::sqrt(1.0 - m.min(0.75) * m.min(0.75));
    let stall = SECTION_CL_MAX / LIFT_SLOPE;
    let gate = |x: f64| 1.0 / (1.0 + num::exp(-40.0 * x));
    let sep = (gate(rel - stall) + gate(-rel - stall)).min(1.0);
    let (s, c) = (num::sin(a), num::cos(a));
    let cl_att = slope * rel;
    let cl = (1.0 - sep) * cl_att + sep * 2.0 * s * c;
    let rise = (m - 0.75).max(0.0);
    let cd = 0.010 + (1.0 - sep) * 0.008 * cl_att * cl_att + sep * 2.0 * s * s + 4.0 * rise * rise;
    (cl, cd)
}

/// Prandtl's tip-loss factor at radius `r` for an inflow angle whose sine is `sin_phi`.
fn tip_loss(r: f64, sin_phi: f64) -> f64 {
    let s = sin_phi.abs().max(1e-3);
    let f = BLADES * (RADIUS - r) / (2.0 * r * s);
    let e = num::exp(-f).clamp(0.0, 1.0);
    // acos(e) = pi/2 - asin(e)
    (2.0 / PI) * (0.5 * PI - num::asin(e))
}

impl Propeller {
    fn chord_at(&self, x: f64) -> f64 {
        self.chord.linear(x) * RADIUS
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
        // The azimuths' sines and cosines are the same at every station: found once (the same bits as before).
        let around: [(f64, f64); AZIMUTHS] = core::array::from_fn(|j| {
            let psi = 2.0 * PI * j as f64 / AZIMUTHS as f64;
            (num::sin(psi), num::cos(psi))
        });
        for i in 0..STATIONS {
            let r = (ROOT + (i as f64 + 0.5) * (1.0 - ROOT) / STATIONS as f64) * RADIUS;
            let chord = self.chord_at(r / RADIUS);
            let beta = (self.beta_deg.linear(r / RADIUS) + PITCH_BIAS_DEG) * PI / 180.0;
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
                let f = tip_loss(r, sp);
                let k = 4.0 * PI * r * density * f * dr;
                let disc = axial * axial + 4.0 * dt / k;
                let vi_new = 0.5 * (-axial + num::sqrt(disc.max(0.0)));
                let base = (axial + vi_new).abs().max(0.5);
                let ap_new = if w.abs() > 1.0 { (dq / (k * r * r * base * w)).clamp(-0.5, 0.5) } else { 0.0 };
                vi = 0.5 * vi + 0.5 * vi_new;
                ap = 0.5 * ap + 0.5 * ap_new;
            }
            // The revolution: each azimuth with the hub's in-plane velocity on the element's tangential speed.
            for (s, c) in around {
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
