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
//! below Mach 0.75 and a drag rise above. The lift slope, the zero-lift angle and the attached drag are ESTIMATES; with them the blade-element code
//! reproduces the attached range of NACA TR 640's Clark Y propeller within 0.004 in thrust and power coefficient.
use crate::frames::{v, Body, V};
use crate::num::{self, Scalar};
use crate::sr71::table::Table;
use core::f64::consts::PI;
use simkernel::dual::Dual;

pub const STATIONS: usize = 8;
pub const AZIMUTHS: usize = 4;
pub const BLADES: f64 = 2.0;
pub const RADIUS: f64 = 75.0 * 0.0254 / 2.0;
const ROOT: f64 = 0.2;
/// The blade section's maximum lift coefficient at Mach `CL_MAX_MACH_AT`. CALIBRATION, with `PLATEAU`, against the
/// measured thrust and power of NACA TR 640's two-blade Clark Y propeller where its blades are stalled (figures 6
/// and 8, blade angles 15, 20 and 25 deg, advance ratios below the knee; its tunnel ran the 0.75 R station near
/// Mach 0.35). `tests/propeller.rs`.
pub const SECTION_CL_MAX: f64 = 1.3;
/// The fall of the maximum lift coefficient per unit Mach number: NACA TN 1044 (Spreiter and Steffen 1946) figure
/// 4, conventional sections in flight, between Mach 0.2 and 0.65: P-39N 1.37 at Mach 0.215 to 0.70 at 0.63 (1.6
/// per unit Mach; the P-38F line gives 1.4 and the F6F-3 line 2.2). Outside that range the end value is held.
pub const CL_MAX_MACH: f64 = 1.6;
pub const CL_MAX_MACH_AT: f64 = 0.35;
/// How far past the stall (rad) the rotating blade holds its maximum lift before the lift falls. CALIBRATION against
/// TR 640 with `SECTION_CL_MAX`: its thrust coefficient stays level from the knee down to the static condition at
/// all three blade angles.
pub const PLATEAU: f64 = 0.40;
/// The share of the leading-edge suction the stalled section loses: its drag across the plateau grows toward this
/// times lift times the tangent of the angle. CALIBRATION against the full-throttle static rpm of the 172P with
/// this propeller (FAA TCDS 3A12: 2300 to 2420). TR 640's stalled power alone would put it near 1.0; at 0.6 the
/// model's power in TR 640's stalled range is 9 % under the measurement (declared in the validation table).
pub const SUCTION_LOSS: f64 = 0.6;
/// Attached-flow lift slope per radian. A cambered section runs a little under the thin-aerofoil 2 pi. ESTIMATE.
const LIFT_SLOPE: f64 = 5.7;
/// Added to Ho's measured chord-line angle, degrees. His chord line at 0.75 R is 23.4 deg and the McCauley "7557"
/// designation is a 57 in flat-face pitch, 17.9 deg at the same station; the section's aerodynamic pitch lies
/// between the two references and this is the only free angle. CALIBRATION against the power the propeller absorbs
/// at the thirty rpm, speed and height points of the 172P handbook's cruise table (figure 5-8, page 5-18, in NTSB
/// docket item 40478291, `docs/sources/`): at -3.0 deg the mean error is +0.2 % (2.9 % rms); each half degree moves
/// it 8 %. The blade then stands at 20.4 deg at 0.75 R, and TR 640's 20 deg propeller absorbs the same power there.
pub const PITCH_DATUM_DEG: f64 = -3.0;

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
pub struct Output<T = f64> {
    /// Thrust along body x, N.
    pub thrust: T,
    /// Aerodynamic torque resisting the rotation, N m.
    pub torque: T,
    /// In-plane force of the disc (body y, z), N.
    pub normal: V<Body, T>,
    /// Moment about the hub from the disc's uneven loading (the P-factor), N m.
    pub moment: V<Body, T>,
}

impl<T: Scalar> Output<T> {
    pub const NONE: Output<T> = Output { thrust: T::ZERO, torque: T::ZERO, normal: V::ZERO, moment: V::ZERO };
}

/// The blade's aspect ratio for the post-stall model: its length from the root cut-out to the tip (0.8 R) over its
/// mean chord (0.130 R from the chord table).
const BLADE_ASPECT: f64 = 6.2;
/// Section profile drag attached, and its growth with lift squared. ESTIMATES.
const CD_MIN: f64 = 0.010;
const CD_LIFT: f64 = 0.008;
/// The width (rad) over which the stall sets in. CHOSEN, for continuous slopes.
const STALL_WIDTH: f64 = 0.015;

/// Section lift and drag at angle of attack `a` (rad) and Mach `m`, in three ranges of the angle `x` from the
/// zero-lift line (the same on either side of it):
///
/// - attached, up to `SECTION_CL_MAX`: the lift line and a parabolic drag polar;
/// - stalled but holding its lift, for `PLATEAU` beyond: the lift stays at its maximum and the leading-edge suction
///   is lost, so the drag grows as the lift times the tangent of the angle;
/// - beyond: Viterna and Corrigan's flat-plate curves (NASA TM-82944, 1982), which carry lift and drag from the end
///   of the plateau to the finite blade's broadside drag `1.11 + 0.018 AR` at 90 deg.
///
/// The three join without a step. The attached range is checked, unfitted, against TR 640's measured thrust and
/// power; the stalled range is fitted to it and to the static rpm (see the constants).
///
/// In any scalar. The attached range and the plateau are one smooth expression (the rounding and the soft-plus);
/// the switches a derivative meets are the deep stall (`past <= PLATEAU`, the plateau's side at equality: the value
/// is continuous there and the slope is not), the fold of the angle at 90 degrees from the zero-lift line, the
/// side of the zero-lift line, the Mach clamps and the soft-plus's `min(60)`. `c172::grad` lists them.
pub fn section<T: Scalar>(a: T, m: T) -> (T, T) {
    let a0 = -4.0 * PI / 180.0;
    let rel = a - a0;
    // |rel|, with the derivative of the positive side exactly on the zero-lift line: lift is odd and drag even
    // in `rel` and both are smooth through it, so that side's derivative is the true one (`abs` alone would give
    // zero there). The value is `rel.abs()` in every case.
    let size = if rel.value() == 0.0 { rel.with_value(rel.value().abs()) } else { rel.abs() };
    let x = size.min(T::from_f64(PI) - size);
    let slope = T::from_f64(LIFT_SLOPE) / num::sqrt(T::ONE - m.min(0.75) * m.min(0.75));
    let cl_max = T::from_f64(SECTION_CL_MAX) - (m.clamp(0.2, 0.65) - CL_MAX_MACH_AT) * CL_MAX_MACH;
    let stall = cl_max / slope;
    let tan = |y: T| num::sin(y) / num::cos(y);
    // The lift line bends over into its maximum without a corner (t / (1 + t^12)^(1/12): 0.3 % under the line at
    // 0.6 of the maximum, 5.6 % under at the corner), and the angle past the stall grows from zero as smoothly
    // (a soft-plus 0.015 rad wide), so the solvers and the trim see continuous slopes through the stall.
    let rounded = |x: T| {
        let t = slope * x / cl_max;
        cl_max * t / num::pow(num::pow(t, 12.0) + 1.0, 1.0 / 12.0)
    };
    let past = num::ln(num::exp(((x - stall) / STALL_WIDTH).min(60.0)) + 1.0) * STALL_WIDTH;
    let (cl, cd) = if past <= PLATEAU {
        let cl = rounded(x);
        let lost = past / PLATEAU;
        (cl, cl * CD_LIFT * cl + CD_MIN + cl * SUCTION_LOSS * (tan(stall + past) - (T::ONE - lost) * tan(stall)))
    } else {
        // Deep stall, far from any flight condition but a stopped or windmilling blade: a real switch.
        let deep = stall + PLATEAU;
        let cl_deep = rounded(deep);
        let cd_deep = cl_deep * CD_LIFT * cl_deep + CD_MIN + cl_deep * SUCTION_LOSS * tan(deep);
        let cd_max = 1.11 + 0.018 * BLADE_ASPECT;
        let (ss, cs) = (num::sin(deep), num::cos(deep));
        let a2 = (cl_deep - ss * cd_max * cs) * ss / (cs * cs);
        let b2 = (cd_deep - ss * cd_max * ss) / cs;
        let (s, c) = (num::sin(x), num::cos(x));
        (s * cd_max * c + a2 * c * c / s, s * cd_max * s + b2 * c)
    };
    // Lift reverses with the side of the zero-lift line the flow is on, and again with flow from behind.
    let side = if size <= 0.5 * PI { rel } else { -rel };
    let rise = (m - 0.75).max(0.0);
    (if side >= 0.0 { cl } else { -cl }, cd + rise * 4.0 * rise)
}

/// Prandtl's tip-loss factor at radius `r` for an inflow angle whose sine is `sin_phi`.
fn tip_loss<T: Scalar>(r: f64, sin_phi: T) -> T {
    let s = sin_phi.abs().max(1e-3);
    let f = T::from_f64(BLADES * (RADIUS - r)) / (s * (2.0 * r));
    let e = num::exp(-f).clamp(0.0, 1.0);
    // acos(e) = pi/2 - asin(e)
    (T::from_f64(0.5 * PI) - num::asin(e)) * (2.0 / PI)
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
    pub fn momentum<T: Scalar>(&self, w: T, axial: T, density: T, sound: T, vi: T, ap: T) -> (T, T) {
        let Station { r, chord, beta, dr } = *self;
        let va = axial + vi;
        let vt = w * r * (T::ONE - ap);
        let phi = num::atan2(va, vt);
        let w2 = va * va + vt * vt;
        let (cl, cd) = section(T::from_f64(beta) - phi, num::sqrt(w2) / sound);
        let (sp, cp) = (num::sin(phi), num::cos(phi));
        let q = density * 0.5 * w2 * chord * dr * BLADES;
        let dt = q * (cl * cp - cd * sp);
        let dq = q * (cl * sp + cd * cp) * r;
        let f = tip_loss(r, sp);
        let k = density * (4.0 * PI * r) * f * dr;
        let disc = axial * axial + dt * 4.0 / k;
        let vi_new = (-axial + num::sqrt(disc.max(0.0))) * 0.5;
        let base = (axial + vi_new).abs().max(0.5);
        let ap_new = if w.abs() > 1.0 { (dq / (k * r * r * base * w)).clamp(-0.5, 0.5) } else { T::ZERO };
        (vi_new, ap_new)
    }

    /// The converged induction (axial velocity, swirl factor) in any scalar. The solve runs on the values
    /// (`induction`); for `f64` that is all. A number carrying derivatives gets the fixed point's derivative from the
    /// implicit-function theorem, not from the iteration: with x = g(x, p) at the solution,
    /// dx = (I - dg/dx)^-1 (dg/dp dp). dg/dx is one pass of the momentum balance on two-direction duals seeded on
    /// the induction; dg/dp dp is one pass in the caller's scalar with the induction held at the solution. Where
    /// I - dg/dx is singular (it is the identity wherever the pass does not depend on the induction) the induction
    /// is taken as constant.
    pub fn induction_in<T: Scalar>(&self, w: T, axial: T, density: T, sound: T, start: [f64; 2]) -> (T, T) {
        let solved = self.induction(w.value(), axial.value(), density.value(), sound.value(), start);
        let (vi, ap) = (T::from_f64(solved.vi), T::from_f64(solved.ap));
        if T::PLAIN {
            return (vi, ap);
        }
        let k = |x: T| Dual::<2>::constant(x.value());
        let (g0, g1) = self.momentum(k(w), k(axial), k(density), k(sound), Dual::variable(solved.vi, 0), Dual::variable(solved.ap, 1));
        // The pass's own derivatives with the parameters, as the tangents of its outputs.
        let (h0, h1) = self.momentum(w, axial, density, sound, vi, ap);
        let (a, b, c, d) = (1.0 - g0.d[0], -g0.d[1], -g1.d[0], 1.0 - g1.d[1]);
        let det = a * d - b * c;
        if det == 0.0 || !det.is_finite() {
            return (vi, ap);
        }
        ((h0 * (d / det) + h1 * (-b / det)).with_value(solved.vi), (h0 * (-c / det) + h1 * (a / det)).with_value(solved.ap))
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
            beta: (self.beta_deg.linear(r / RADIUS) + PITCH_DATUM_DEG) * PI / 180.0,
            dr: (1.0 - ROOT) * RADIUS / STATIONS as f64,
        }
    }

    /// The propeller at speed `w` (rad/s, positive turning clockwise seen from behind: +x body), air density
    /// `density`, speed of sound `sound`, the hub moving through the air at `u` (body axes).
    pub fn evaluate<T: Scalar>(&self, w: T, density: T, sound: T, u: V<Body, T>) -> Output<T> {
        let axial = u.x;
        if w.abs() < 0.5 && axial.abs() < 0.5 {
            return Output::NONE;
        }
        let mut thrust = T::ZERO;
        let mut torque = T::ZERO;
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
            let (vi, ap) = st.induction_in(w, axial, density, sound, inboard);
            inboard = [vi.value(), ap.value()];
            // The revolution: each azimuth with the hub's in-plane velocity on the element's tangential speed.
            for (s, c) in around {
                let radial: V<Body, T> = v(0.0, c, s).lift();
                let tangent: V<Body, T> = v(0.0, -s, c).lift();
                let va = axial + vi;
                let vt = w * r * (T::ONE - ap) + u.dot(tangent);
                let phi = num::atan2(va, vt);
                let w2 = va * va + vt * vt;
                let (cl, cd) = section(T::from_f64(beta) - phi, num::sqrt(w2) / sound);
                let (sp, cp) = (num::sin(phi), num::cos(phi));
                let q = density * 0.5 * w2 * chord * dr * BLADES / AZIMUTHS as f64;
                let dt = q * (cl * cp - cd * sp);
                let df = q * (cl * sp + cd * cp);
                let force = v(dt, T::ZERO, T::ZERO) - tangent * df;
                let at = radial * r;
                thrust += dt;
                torque += df * r;
                normal = normal + v(T::ZERO, force.y, force.z);
                moment = moment + at.cross(force);
            }
        }
        Output { thrust, torque, normal, moment: v(T::ZERO, moment.y, moment.z) }
    }
}

/// The slipstream behind the disc by momentum theory: the far-wake axial velocity increase over free stream (m/s),
/// the contracted radius (m), and the swirl speed at its edge (m/s), from thrust `t`, torque `q`, axial speed `v0`.
pub fn slipstream<T: Scalar>(t: T, q: T, density: T, v0: T) -> (T, T, T) {
    let area = PI * RADIUS * RADIUS;
    let v0 = v0.max(0.0);
    let vi = (-v0 + num::sqrt(v0 * v0 + t.max(0.0) * 2.0 / (density * area))) * 0.5;
    let increase = vi * 2.0;
    let radius = num::sqrt((v0 + vi).max(0.1) / (v0 + vi * 2.0).max(0.1)) * RADIUS;
    // Angular momentum flux: q = mdot v_t r_e, with mdot = rho A (v0 + vi) and r_e = 0.7 R (CHOSEN).
    let mdot = density * area * (v0 + vi).max(0.5);
    let swirl = q.max(0.0) / (mdot * 0.7 * RADIUS);
    (increase, radius, swirl)
}
