//! The fixed-pitch propeller by blade-element momentum theory, swept around the disc so that inflow across it
//! (angle of attack and sideslip at the hub) loads the descending blade more than the rising one.
//!
//! Method: Glauert's blade-element momentum theory with Prandtl's tip loss (McCormick, Aerodynamics, Aeronautics and
//! Flight Mechanics, 2nd ed., ch. 6). At each of `STATIONS` radii the axial and swirl induction solve the
//! axisymmetric momentum balance (`Station::induction`, to 1e-12 m/s); the forces are then summed at `AZIMUTHS`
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

/// One blade element: its radius (m), chord (m), chord-line angle (rad) and radial width (m).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Station {
    pub r: f64,
    pub chord: f64,
    pub beta: f64,
    pub dr: f64,
}

/// The axisymmetric induction at one station, and how its solve went.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Induction {
    /// Axial induced velocity at the disc, m/s, and the swirl factor a'.
    pub vi: f64,
    pub ap: f64,
    /// How far one more pass of the momentum balance would move them: |vi' - vi| (m/s) and |a'' - a'|. Zero at the
    /// exact solution of the blade-element momentum equations.
    pub residual: [f64; 2],
    /// Passes of the momentum balance.
    pub evaluations: u32,
}

impl Station {
    /// One pass of the blade-element momentum balance: the induction (axial velocity, swirl factor) that the annulus'
    /// momentum needs for the blade forces that the induction `(vi, ap)` gives. The solution is its fixed point.
    pub fn momentum(&self, w: f64, axial: f64, density: f64, sound: f64, vi: f64, ap: f64) -> (f64, f64) {
        let Station { r, chord, beta, dr } = *self;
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
        (vi_new, ap_new)
    }

    /// The solver this module used before: twelve half-relaxed passes from zero, wherever that leaves the induction.
    /// Kept as the reference the tests measure `induction` against; nothing flies on it.
    pub fn induction_relaxed(&self, w: f64, axial: f64, density: f64, sound: f64) -> Induction {
        let (mut vi, mut ap) = (0.0, 0.0);
        for _ in 0..12 {
            let (vi_new, ap_new) = self.momentum(w, axial, density, sound, vi, ap);
            vi = 0.5 * vi + 0.5 * vi_new;
            ap = 0.5 * ap + 0.5 * ap_new;
        }
        let (a, b) = self.momentum(w, axial, density, sound, vi, ap);
        Induction { vi, ap, residual: [(a - vi).abs(), (b - ap).abs()], evaluations: 13 }
    }

    /// The size of a residual of the momentum balance, m/s: the axial part plus the swirl part at the element's
    /// tangential speed.
    fn miss(&self, w: f64, f: [f64; 2]) -> f64 {
        f[0].abs() + (w * self.r).abs() * f[1].abs()
    }

    /// The induction at which the momentum balance reproduces itself, to `INDUCTION_TOLERANCE`, starting from
    /// `start` (the station inboard of this one, or zero).
    ///
    /// Broyden's method on F(x) = momentum(x) - x for x = (vi, a'): the first step is the plain pass (the inverse
    /// Jacobian starts at minus the identity), each later step uses the secant information of the steps before it.
    /// A step that does not reduce the residual is thrown away for one half-relaxed pass (the old iteration's
    /// step, which contracts wherever the old solver converged) and the secant matrix starts again. It ends at the
    /// tolerance or after `INDUCTION_PASSES` passes, returning the best iterate seen. The arithmetic is IEEE and
    /// `num` only, in one fixed order with no state from outside the call, so the passes and their count are the
    /// same bits on every platform and for every history of the flight.
    pub fn induction(&self, w: f64, axial: f64, density: f64, sound: f64, start: [f64; 2]) -> Induction {
        let g = |x: [f64; 2]| {
            let (vi, ap) = self.momentum(w, axial, density, sound, x[0], x[1]);
            [vi - x[0], ap - x[1]]
        };
        const START: [[f64; 2]; 2] = [[-1.0, 0.0], [0.0, -1.0]];
        let mut x = start;
        let mut f = g(x);
        let mut evaluations = 1;
        let mut h = START;
        while evaluations < INDUCTION_PASSES && self.miss(w, f) > INDUCTION_TOLERANCE {
            let dx = [-(h[0][0] * f[0] + h[0][1] * f[1]), -(h[1][0] * f[0] + h[1][1] * f[1])];
            let tried = [x[0] + dx[0], x[1] + dx[1]];
            let f_tried = g(tried);
            evaluations += 1;
            if self.miss(w, f_tried) < self.miss(w, f) {
                // Broyden's update of the inverse: H += (dx - H df) (dx' H) / (dx' H df).
                let df = [f_tried[0] - f[0], f_tried[1] - f[1]];
                let hdf = [h[0][0] * df[0] + h[0][1] * df[1], h[1][0] * df[0] + h[1][1] * df[1]];
                let dxh = [dx[0] * h[0][0] + dx[1] * h[1][0], dx[0] * h[0][1] + dx[1] * h[1][1]];
                let den = dx[0] * hdf[0] + dx[1] * hdf[1];
                if den != 0.0 && den.is_finite() {
                    let u = [(dx[0] - hdf[0]) / den, (dx[1] - hdf[1]) / den];
                    h = [[h[0][0] + u[0] * dxh[0], h[0][1] + u[0] * dxh[1]], [h[1][0] + u[1] * dxh[0], h[1][1] + u[1] * dxh[1]]];
                }
                (x, f) = (tried, f_tried);
            } else {
                let relaxed = [x[0] + 0.5 * f[0], x[1] + 0.5 * f[1]];
                let f_relaxed = g(relaxed);
                evaluations += 1;
                h = START;
                // Keep the better of the two: the half pass may also be a step up where the balance has a corner.
                if self.miss(w, f_relaxed) < self.miss(w, f) || !(self.miss(w, f).is_finite()) {
                    (x, f) = (relaxed, f_relaxed);
                } else {
                    // Neither step helps (a corner of the stall gate or a clamp): halve toward the pass again, shorter.
                    let short = [x[0] + 0.125 * f[0], x[1] + 0.125 * f[1]];
                    let f_short = g(short);
                    evaluations += 1;
                    if self.miss(w, f_short) < self.miss(w, f) {
                        (x, f) = (short, f_short);
                    } else {
                        break;
                    }
                }
            }
        }
        Induction { vi: x[0], ap: x[1], residual: [f[0].abs(), f[1].abs()], evaluations }
    }
}

/// The induction is solved until one more pass of the momentum balance would move it by less than this, m/s (the
/// axial velocity plus the swirl factor times the element's tangential speed). The twelve relaxed passes this
/// replaces left up to 0.5 m/s at full power and low speed (`core/tests/solvers.rs` prints both).
pub const INDUCTION_TOLERANCE: f64 = 1.0e-12;
/// The most passes one station's solve may take: a bound, so the loop provably ends.
pub const INDUCTION_PASSES: u32 = 80;

impl Propeller {
    fn chord_at(&self, x: f64) -> f64 {
        self.chord.linear(x) * RADIUS
    }

    /// The blade element at station `i` of `STATIONS`, root to tip.
    pub fn station(&self, i: usize) -> Station {
        let r = (ROOT + (i as f64 + 0.5) * (1.0 - ROOT) / STATIONS as f64) * RADIUS;
        Station {
            r,
            chord: self.chord_at(r / RADIUS),
            beta: (self.beta_deg.linear(r / RADIUS) + PITCH_BIAS_DEG) * PI / 180.0,
            dr: (1.0 - ROOT) * RADIUS / STATIONS as f64,
        }
    }

    /// The propeller at speed `w` (rad/s, positive turning clockwise seen from behind: +x body), air density
    /// `density`, speed of sound `sound`, the hub moving through the air at `u` (body axes).
    pub fn evaluate(&self, w: f64, density: f64, sound: f64, u: V<Body>) -> Output {
        let axial = u.x;
        if w.abs() < 0.5 && axial.abs() < 0.5 {
            return Output::NONE;
        }
        let mut thrust = 0.0;
        let mut torque = 0.0;
        let mut normal = V::ZERO;
        let mut moment = V::ZERO;
        // The azimuths' sines and cosines are the same at every station: found once (the same bits as before).
        let around: [(f64, f64); AZIMUTHS] = core::array::from_fn(|j| {
            let psi = 2.0 * PI * j as f64 / AZIMUTHS as f64;
            (num::sin(psi), num::cos(psi))
        });
        // Each station's solve starts from its inboard neighbour's solution.
        let mut inboard = [0.0, 0.0];
        for i in 0..STATIONS {
            let st = self.station(i);
            let Station { r, chord, beta, dr } = st;
            let Induction { vi, ap, .. } = st.induction(w, axial, density, sound, inboard);
            inboard = [vi, ap];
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
