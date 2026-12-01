//! Lifting strips and the fuselage: the airframe's aerodynamics by blade elements.
//!
//! Each strip computes its own local air velocity: the aircraft's motion through the air at the centre of mass,
//! its rotation (with the lifting-line roll relief), the wind's change with height across the airframe, and the
//! gust field's gradients; then its own angle of attack, lift, drag and stall. So a gust gradient or a wind shear
//! rolls and yaws the aircraft through the strips themselves, not through added derivatives.
//!
//! Ground effect (wing and tailplane): Wieselsberger's factor for the reduction of induced drag of a wing at height
//! h above the ground, sigma = (1 - 1.32 h/b) / (1.05 + 7.4 h/b) for h/b below 0.758 and zero above (NACA TM-77,
//! "Wing resistance near the ground", 1922, NTRS 19930081293). It is applied as an effective aspect ratio
//! A / (1 - sigma): induced drag times (1 - sigma) and the lift slope of the larger aspect ratio (Helmbold), and the
//! wing's downwash at the tail times (1 - sigma) (the image vortex; Etkin and Reid, Dynamics of Flight, 3rd ed.,
//! ground effect). The pilot's handbook's figures (FAA-H-8083-25C, ch. 5: induced drag reduced 1.4 % at h = b,
//! 23.5 % at b/4, 47.6 % at b/10) are the validation.
use super::data::FlapIncrement;
use crate::controls::Controls;
use crate::frames::{v, Body, V};
use crate::num;
pub use crate::vehicle::Side;
use core::f64::consts::PI;

/// The separated branch's lift at the stall angle as a fraction of the attached maximum. ESTIMATE (see `coefficients`).
pub const POST_STALL_LIFT: f64 = 0.60;

/// How far a fully stalled wing section's centre of pressure sits aft of the quarter chord, in chords.
/// ESTIMATE from the NACA 2412 polars (Abbott and von Doenhoff, Theory of Wing Sections, appendix): the centre of
/// pressure leaves the aerodynamic centre once the section separates, and the moment about the quarter chord grows
/// nose-down. Applied on the wing only; zero while the section is attached, so the linear derivatives are unchanged.
pub const POST_STALL_CP: f64 = 0.03;

/// How much of the stall's downwash a fully separated wing still turns the tail with. Through the break the
/// downwash follows the collapsed lift, so the nose can drop; once the wing is fully separated the turning
/// returns (see `airframe_wrench_about`). A deflected flap keeps less of it. ESTIMATE. NACA Report 648 is the
/// attached-flow downwash this replaces past the stall.
pub const DOWNWASH_RETAINED: f64 = 0.74;

/// The stalled downwash is not allowed to turn the tail by more than this many radians. Past it the
/// tail would be asked to fly at an angle no real wake produces, and the elevator would be stalled
/// solid when recovery is commanded.
pub const DOWNWASH_CAP: f64 = 0.32;

/// Viscous crossflow on the forebody (Allen and Perkins, NACA Report 1048): side area ahead of the
/// reference centre of mass, its arm, and a cylinder crossflow drag. The potential Munk moment is
/// separate and always on. This term is multiplied by the wing's separated fraction, so it is exactly
/// zero in attached flight. The area is the cowling plus the cabin ahead of the centre of mass
/// (ESTIMATE; the nose structure sits at 2 m).
pub const FOREBODY_AREA: f64 = 1.6;
pub const FOREBODY_ARM: f64 = 1.25;
pub const FOREBODY_CD: f64 = 1.1;

/// Extra roll damping (N·m per rad/s, per pascal of dynamic pressure) once the wing is separated.
/// Quasi-steady strips autorotate through the stall notch harder than a wing can: the separated
/// wake does not re-form on the rising wing within a revolution. NASA CR-3097's rotary-balance
/// roll damping for a light-aircraft model returns toward attached-flow values at spin rates;
/// this is that residual, and it is exactly zero while the wing is attached. ESTIMATE.
pub const STALLED_ROLL_DAMPING: f64 = 1.0;

/// Dynamic-pressure deficit on the centreline of a fully separated wing wake, and the wake's vertical growth.
/// NACA Report 648 measured the attached wake; a stalled wing's near wake is a large fraction of the free stream
/// (ESTIMATE, 0.65). The sheet's half-depth starts at `WAKE_THICKNESS` chords and spreads at `WAKE_SPREAD`
/// (half-depth per unit distance downstream; a turbulent-wake rate, ESTIMATE).
pub const WAKE_DEFICIT: f64 = 0.70;
pub const WAKE_THICKNESS: f64 = 0.35;
pub const WAKE_SPREAD: f64 = 0.10;

/// Share of a control surface's equivalent angle of attack that also moves the section's separation angle. A plain
/// flap raises the maximum lift coefficient by a little less than it raises lift at a given angle, so a deflected
/// section stalls at only a slightly lower chord angle (NACA Report 664, figure 34, for the split and plain flaps;
/// the 0.7 is an ESTIMATE, from memory of DATCOM's plain-flap ratio of maximum-lift to lift increment, unverified).
/// Without it a fully raised elevator stalls the tailplane at the wing's stall and the nose falls through the
/// horizon with no wing stall at all.
pub const HINGE_STALL_SHARE: f64 = 0.7;

/// Helmbold: lift-curve slope of a finite wing with a 2 pi section.
pub fn helmbold(aspect: f64) -> f64 {
    2.0 * PI * aspect / (2.0 + num::sqrt(4.0 + aspect * aspect))
}

/// Wieselsberger's ground-effect factor: the fraction by which induced drag is reduced at height h over span b.
pub fn ground_effect(h_over_b: f64) -> f64 {
    let x = h_over_b.max(0.0);
    if x >= 0.758 {
        0.0
    } else {
        ((1.0 - 1.32 * x) / (1.05 + 7.4 * x)).max(0.0)
    }
}

/// Aerofoil behaviour of one strip, corrected for the finite span of its surface.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Section {
    /// Lift-curve slope of the whole surface in free air, per radian.
    pub lift_slope: f64,
    /// The surface's aspect ratio and the factor on its Helmbold slope (both define `lift_slope` in free air).
    pub aspect: f64,
    pub slope_factor: f64,
    /// Chord-line angle of attack at which the section makes no lift, rad.
    pub zero_lift_alpha: f64,
    /// Section lift coefficient at which flow separates.
    pub cl_max: f64,
    /// Angle beyond zero-lift at which any section has stalled regardless of loading, rad.
    pub max_alpha: f64,
    pub stall_sharpness: f64,
    pub drag_min: f64,
    /// Induced drag factor in free air, 1 / (pi * e * aspect ratio).
    pub induced: f64,
    /// Pitching moment coefficient about the quarter chord.
    pub moment: f64,
}

impl Section {
    /// The angle beyond zero lift at which this section separates, rad, with a flap increment.
    /// The cap `max_alpha` moves with the flap's zero-lift shift: the flap stalls at about the plain section's chord
    /// angle (NACA Report 664, figure 34), so measured from its own zero lift it stalls later.
    /// `hinge` is the control surface's equivalent angle of attack (rad); `stall` is measured from zero lift without
    /// it, for the separation test `rel - HINGE_STALL_SHARE * hinge` against `+/- stall`.
    pub fn stall(&self, loading: f64, flap: &FlapIncrement) -> f64 {
        ((self.cl_max + flap.cl_max) / (self.lift_slope * loading)).min(self.max_alpha - flap.alpha0)
    }

    /// Lift and drag coefficients, and the separated fraction, at chord-line angle of attack `alpha`. `loading`
    /// scales the lift slope for the strip's spanwise station; `sigma` is the ground-effect factor (0 in free air);
    /// `flap` the flapped section's increments (`FlapIncrement::NONE` for a plain one).
    /// `hinge` is the part of `alpha` that a control deflection contributes, rad (0 for a fixed surface).
    pub fn coefficients(&self, alpha: f64, hinge: f64, loading: f64, sigma: f64, flap: &FlapIncrement) -> (f64, f64, f64) {
        let (slope_free, induced) = if sigma > 0.0 {
            (self.slope_factor * helmbold(self.aspect / (1.0 - sigma)), self.induced * (1.0 - sigma))
        } else {
            (self.lift_slope, self.induced)
        };
        let slope = slope_free * loading;
        let alpha0 = self.zero_lift_alpha + flap.alpha0;
        let rel = alpha - alpha0;
        let stall = ((self.cl_max + flap.cl_max) / slope).min(self.max_alpha - flap.alpha0);
        let gate = |x: f64| 1.0 / (1.0 + num::exp(-self.stall_sharpness * x));
        let rel_separation = rel - HINGE_STALL_SHARE * hinge;
        let separated = (gate(rel_separation - stall) + gate(-rel_separation - stall)).min(1.0);
        let attached = slope * rel;
        let cd0 = self.drag_min + flap.cd0;
        // Separated flow: Viterna and Corrigan's post-stall extrapolation (NASA CP-2230, NTRS 19830010962, eqs. 8 to
        // 18), matched to the attached values at the stall, with CD,max = 1.11 + 0.018 A for the surface's aspect
        // ratio; to 90 degrees past the stall on either side, then a flat plate of that CD,max to 180.
        let cd_max = 1.11 + 0.018 * self.aspect.min(50.0);
        let positive = rel_separation >= 0.0;
        // Mirror negative angles onto the positive branch (a symmetric post-stall, the stall taken from zero lift).
        // Separated flow is taken to ignore the control's share of the angle.
        let alpha_separated = alpha - HINGE_STALL_SHARE * hinge;
        let a = if positive { alpha_separated } else { 2.0 * alpha0 - alpha_separated };
        let a_stall = alpha0 + stall;
        let (cl_post, cd_post) = {
            let (ss, cs) = (num::sin(a_stall), num::cos(a_stall).max(1e-3));
            let cl_s = slope * stall;
            let cd_s = cd0 + induced * cl_s * cl_s;
            // The separated branch starts below the attached maximum: a cambered section loses about half its
            // lift within a few degrees of the stall (NACA 24xx sections; ESTIMATE, Abbott and von Doenhoff's
            // 2412 polars drop by about that). Viterna's A2 is fitted to that, so the stall breaks rather than mushes.
            let a2 = (POST_STALL_LIFT * cl_s - cd_max * ss * cs) * ss / (cs * cs);
            let b2 = (cd_s - cd_max * ss * ss) / cs;
            let (sa, ca) = (num::sin(a), num::cos(a));
            if a <= core::f64::consts::FRAC_PI_2 && sa > 1e-3 {
                (0.5 * cd_max * num::sin(2.0 * a) + a2 * ca * ca / sa, cd_max * sa * sa + b2 * ca)
            } else {
                (0.5 * cd_max * num::sin(2.0 * a), cd_max * sa * sa + cd0)
            }
        };
        let cl_post = if positive { cl_post } else { -cl_post };
        let cl = (1.0 - separated) * attached + separated * cl_post;
        let cd = (1.0 - separated) * (cd0 + induced * attached * attached) + separated * cd_post.max(cd0);
        (cl, cd, separated)
    }
}

/// A control surface on a strip. `effect` is the change in angle of attack per radian of deflection; `travel` is
/// the deflection at full control, rad.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Hinge {
    Fixed,
    Elevator { effect: f64, travel: f64 },
    Aileron { effect: f64, travel: f64, side: Side },
    Rudder { effect: f64, travel: f64 },
}

impl Hinge {
    /// Equivalent change in angle of attack, positive toward the strip's normal.
    pub fn delta_alpha(&self, u: &Controls) -> f64 {
        match *self {
            Hinge::Fixed => 0.0,
            Hinge::Elevator { effect, travel } => -(u.pitch.get() + u.trim.get()).clamp(-1.0, 1.0) * travel * effect,
            Hinge::Aileron { effect, travel, side: Side::Right } => -u.roll.get() * travel * effect,
            Hinge::Aileron { effect, travel, side: Side::Left } => u.roll.get() * travel * effect,
            Hinge::Rudder { effect, travel } => -u.yaw.get() * travel * effect,
        }
    }
}

/// Flow disturbance from surfaces upstream.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Wash {
    Free,
    /// Downwash behind the main wing in proportion to the wing's lift coefficient: epsilon = `per_cl` C_L,w, with
    /// per_cl = 2 / (pi A) (lifting-line theory for an elliptically loaded wing; Etkin and Reid). So flaps, ground
    /// effect and the stall change the downwash the tail sees as they change the wing's lift.
    BehindWing {
        per_cl: f64,
    },
}

/// Which surface a strip belongs to: its span (m) for ground effect, or none for the fin.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Plane {
    Wing { span: f64 },
    Tailplane { span: f64 },
    Fin,
}

/// One spanwise strip of a wing or tail.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Strip {
    /// Quarter-chord point of the strip, from the centre of mass.
    pub at: V<Body>,
    /// Unit vector along the chord toward the leading edge.
    pub chord_dir: V<Body>,
    /// Unit vector normal to the strip, in the direction of positive lift.
    pub normal: V<Body>,
    pub area: f64,
    pub chord: f64,
    /// Spanwise lift-slope factor from the elliptic loading correction.
    pub loading: f64,
    /// Fraction of the strip-theory response to rolling flow that survives the surface's own trailing vortices:
    /// (AR + 2) / (AR + 4) from lifting-line theory.
    pub roll_relief: f64,
    pub section: Section,
    pub hinge: Hinge,
    pub wash: Wash,
    pub plane: Plane,
    /// The wing flap on this strip, by side, if any.
    pub flap: Option<Side>,
    /// A fixed change of angle of attack from rigging (a ground-adjustable trim tab), rad.
    pub rig: f64,
}

/// The air as the airframe meets it at one instant, in body axes.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Flow {
    pub density: f64,
    /// Velocity of the centre of mass relative to the air there (steady wind and gust included), m/s.
    pub velocity: V<Body>,
    pub omega: V<Body>,
    /// Local up, unit vector.
    pub up: V<Body>,
    /// Change of the steady wind (air velocity) per metre of height, 1/s.
    pub shear: V<Body>,
    /// Gust gradients dw/dy, dw/dx, dv/dx (air velocity per metre), 1/s.
    pub gust_gradient: [f64; 3],
    /// Height of the centre of mass above the ground, m.
    pub height: f64,
    /// The propeller's slipstream, if it is turning.
    pub slipstream: Option<Slipstream>,
}

/// The propeller's slipstream as a tube behind the disc (momentum theory, `propeller::slipstream`): axial speed-up
/// and a solid-body swirl in the propeller's sense of rotation (CHOSEN profile), both full inside the tube's radius.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Slipstream {
    /// Hub position from the centre of mass, body axes.
    pub hub: V<Body>,
    /// Axial velocity increase, m/s.
    pub increase: f64,
    /// Tube radius, m.
    pub radius: f64,
    /// Swirl speed at the tube's edge, m/s (the air turns with the propeller: +x body).
    pub swirl: f64,
}

impl Slipstream {
    /// The slipstream's effect on a strip at `at` (width `width` across its span, horizontal or vertical): the
    /// fraction of the strip inside the tube, and the air velocity there (body axes, aft is -x).
    pub fn on(&self, at: V<Body>, width: f64, vertical: bool) -> (f64, V<Body>) {
        if at.x > self.hub.x || width <= 0.0 {
            return (0.0, V::ZERO);
        }
        let d = v(0.0, at.y - self.hub.y, at.z - self.hub.z);
        let r = self.radius;
        let overlap = |c: f64, half: f64| ((c + 0.5 * width).min(half) - (c - 0.5 * width).max(-half)).max(0.0) / width;
        let fraction = if vertical {
            let half = num::sqrt((r * r - d.y * d.y).max(0.0));
            overlap(d.z, half)
        } else {
            let half = num::sqrt((r * r - d.z * d.z).max(0.0));
            overlap(d.y, half)
        };
        if fraction <= 0.0 {
            return (0.0, V::ZERO);
        }
        let reach = d.norm().min(r);
        let unit = d.unit().unwrap_or(V::ZERO);
        // Solid-body swirl: speed swirl * reach / r, in the direction x cross d.
        let swirl = v(1.0, 0.0, 0.0).cross(unit) * (self.swirl * reach / r);
        (fraction, v(-self.increase, 0.0, 0.0) + swirl)
    }
}

impl Flow {
    pub fn speed(&self) -> f64 {
        self.velocity.norm()
    }
    pub fn alpha(&self) -> f64 {
        num::atan2(self.velocity.z, self.velocity.x)
    }
    pub fn beta(&self) -> f64 {
        let s = self.speed();
        if s > 1e-6 {
            num::asin((self.velocity.y / s).clamp(-1.0, 1.0))
        } else {
            0.0
        }
    }
    pub fn qbar(&self) -> f64 {
        0.5 * self.density * self.velocity.dot(self.velocity)
    }

    /// The vehicle's velocity relative to the air at a point `r` of the airframe: rotation, shear and gust field.
    fn at(&self, r: V<Body>, roll_relief: f64) -> V<Body> {
        let o = self.omega;
        let mut u = self.velocity + v(0.0, o.y, o.z).cross(r) + v(o.x * roll_relief, 0.0, 0.0).cross(r);
        let rise = self.up.dot(r);
        if self.shear != V::ZERO {
            u = u - self.shear * rise;
        }
        // The gust gradients as a linear field of air velocity; the spanwise one is antisymmetric loading, relieved
        // by the surface's trailing vortices as a roll rate is.
        let [dwdy, dwdx, dvdx] = self.gust_gradient;
        if dwdy != 0.0 || dwdx != 0.0 || dvdx != 0.0 {
            u = u - v(0.0, r.x * dvdx, r.x * dwdx + r.y * dwdy * roll_relief);
        }
        u
    }
}

/// The wing as the tail meets it: its lift coefficient (on the wing area at the centre of mass's dynamic pressure),
/// the lift coefficient its downwash follows (held up through the stall; see `DOWNWASH_RETAINED`), and its
/// ground-effect factor.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct WingState {
    pub lift_coefficient: f64,
    pub downwash_cl: f64,
    pub ground_effect: f64,
}

/// The wing's separated wake, as the tail meets it. Built from the wing strips; `eta` is the dynamic-pressure
/// ratio a later surface sees. Exactly 1 while the wing is attached, so an unstalled flight does not move.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct WingWake {
    /// Area-weighted trailing edge, body axes.
    pub te: V<Body>,
    /// Velocity of the centre of mass relative to the air: the wake lies along it.
    pub velocity: V<Body>,
    /// Area-weighted separated fraction of the wing, 0..1. Below 1e-3 it is stored as 0.
    pub separated: f64,
    /// Area-weighted wing chord, m.
    pub chord: f64,
}

impl WingWake {
    pub const CLEAR: WingWake = WingWake { te: V::ZERO, velocity: V::ZERO, separated: 0.0, chord: 0.0 };

    /// Dynamic-pressure ratio at `at`. The sheet leaves the trailing edge along the relative wind and spreads
    /// vertically; a point on the centreline of a fully separated wake keeps `1 - WAKE_DEFICIT` of the free stream.
    pub fn eta(self, at: V<Body>) -> f64 {
        if self.separated < 1.0e-3 || self.velocity.x.abs() < 1.0 {
            return 1.0;
        }
        let dx = at.x - self.te.x;
        // Only downstream of the trailing edge. dx is negative behind the wing.
        if dx >= 0.0 {
            return 1.0;
        }
        let z_w = self.te.z + dx * (self.velocity.z / self.velocity.x);
        let half = (self.chord * WAKE_THICKNESS * self.separated + WAKE_SPREAD * (-dx)).max(0.25);
        let immerse = num::exp(-0.5 * ((at.z - z_w) / half) * ((at.z - z_w) / half));
        1.0 - WAKE_DEFICIT * self.separated * immerse
    }

    /// The ratio a strip should use. The wing is upstream of its own wake. A strip sitting in the propeller jet
    /// keeps that jet's dynamic pressure: the slipstream is not the wing's wake (power-on, the tail stays alive).
    pub fn on_strip(self, flow: &Flow, strip: &Strip) -> f64 {
        if matches!(strip.plane, Plane::Wing { .. }) {
            return 1.0;
        }
        let eta = self.eta(strip.at);
        let Some(ss) = flow.slipstream else { return eta };
        let fin = matches!(strip.plane, Plane::Fin);
        let (frac, _) = ss.on(strip.at, strip.area / strip.chord, fin);
        // The jet is only partly the wing's wake: half the deficit remains where the slipstream
        // washes the surface (the two flows mix over the fuselage). ESTIMATE.
        eta + (1.0 - eta) * frac.clamp(0.0, 1.0) * 0.5
    }
}

/// What one strip did, for display and stall warning.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct StripState {
    /// Angle of attack the section sees (geometric plus control), rad, and how far past its stall.
    pub alpha: f64,
    pub beyond_stall: f64,
    /// The attached-flow lift coefficient (flap included) over the plain section's maximum: what the leading edge's
    /// suction, and so a stall-warning opening there, responds to.
    pub lift_ratio: f64,
    /// Separated fraction of the section, 0..1 (the stall gate in `Section::coefficients`).
    pub separated: f64,
}

impl Strip {
    /// Geometric angle of attack, flow speed in the strip's plane and its direction, or `None` in still air.
    pub fn local_flow(&self, flow: &Flow, wing: &WingState) -> Option<(f64, f64, V<Body>)> {
        let mut u = flow.at(self.at, self.roll_relief);
        if let Some(ss) = flow.slipstream {
            let fin = matches!(self.plane, Plane::Fin);
            let (fraction, air) = ss.on(self.at, self.area / self.chord, fin);
            if fraction > 0.0 {
                // The swirl acts on the fin (the spiralling slipstream); at the wing root and tailplane the cowling,
                // cabin and fuselage shield the strips from it (CHOSEN), so they see only the axial speed-up.
                let air = if fin { air } else { v(air.x, 0.0, 0.0) };
                u = u - air * fraction;
            }
        }
        match self.wash {
            Wash::Free => {}
            Wash::BehindWing { per_cl } => {
                let eps = per_cl * wing.downwash_cl * (1.0 - wing.ground_effect);
                u = u - v(0.0, 0.0, eps * flow.speed());
            }
        }
        let span = self.normal.cross(self.chord_dir);
        let in_plane = u - span * u.dot(span);
        let speed = in_plane.norm();
        let dir = in_plane.unit()?;
        if speed < 0.5 {
            return None;
        }
        Some((num::atan2(-in_plane.dot(self.normal), in_plane.dot(self.chord_dir)), speed, dir))
    }

    /// Ground-effect factor at this strip.
    pub fn sigma(&self, flow: &Flow) -> f64 {
        match self.plane {
            Plane::Wing { span } | Plane::Tailplane { span } => ground_effect((flow.height + flow.up.dot(self.at)) / span),
            Plane::Fin => 0.0,
        }
    }

    /// Force and moment about the centre of mass, the strip's state, and its lift (N) for the wing's total.
    /// `wing` is the wing's lift coefficient and ground-effect factor (for the downwash behind it); `flap` the
    /// increments of this strip's flap at its deflection. `q_scale` is the wake's dynamic-pressure ratio (1 on the
    /// wing and in an unstalled wake).
    pub fn wrench(
        &self,
        flow: &Flow,
        u: &Controls,
        wing: &WingState,
        flap: &FlapIncrement,
        q_scale: f64,
    ) -> (V<Body>, V<Body>, StripState, f64) {
        let Some((alpha, speed, dir)) = self.local_flow(flow, wing) else {
            return (V::ZERO, V::ZERO, StripState { alpha: 0.0, beyond_stall: -1.0, lift_ratio: 0.0, separated: 0.0 }, 0.0);
        };
        let hinge = self.hinge.delta_alpha(u);
        let a = alpha + hinge + self.rig;
        let (cl, cd, separated) = self.section.coefficients(a, hinge, self.loading, self.sigma(flow), flap);
        let qs = 0.5 * flow.density * speed * speed * self.area * q_scale;
        // Lift acts perpendicular to the local flow, on the normal's side; drag opposes motion.
        let lift_dir = (self.normal - dir * self.normal.dot(dir)).unit().unwrap_or(V::ZERO);
        let force = lift_dir * (qs * cl) - dir * (qs * cd);
        let nose_up = self.chord_dir.cross(self.normal);
        // A stalled 2412's centre of pressure moves aft of the quarter chord. The force is applied at the quarter
        // chord, so the shift is a nose-down couple on the wing. Attached flow adds nothing.
        let shift =
            if matches!(self.plane, Plane::Wing { .. }) && separated > 1.0e-3 { POST_STALL_CP * separated * cl.max(0.0) } else { 0.0 };
        // The attached-flow couple belongs to the attached fraction. A separated section keeps only the
        // post-stall centre-of-pressure shift, so the nose-down break does not keep growing once the
        // wing is fully stalled (that is what full aft has to hold in a spin).
        let couple = (1.0 - separated) * (self.section.moment + flap.cm) - shift;
        let moment = self.at.cross(force) + nose_up * (qs * self.chord * couple);
        let stall = self.section.stall(self.loading, flap);
        let rel = a - self.section.zero_lift_alpha - flap.alpha0 - HINGE_STALL_SHARE * hinge;
        let lift_ratio = if stall > 0.0 { rel / stall } else { 1.0 };
        (force, moment, StripState { alpha: a, beyond_stall: rel - stall, lift_ratio, separated }, qs * cl)
    }
}

/// Everything that is not a lifting surface: parasite drag and the destabilising (Munk) moment of a slender body.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Fuselage {
    /// Equivalent flat-plate drag areas for flow along body x, y and z, m^2.
    pub drag_area: V<Body>,
    /// Effective volume for the Munk moment, m^3.
    pub munk_volume: f64,
}

impl Fuselage {
    pub fn wrench(&self, flow: &Flow) -> (V<Body>, V<Body>) {
        let u = flow.velocity;
        let k = -0.5 * flow.density * flow.speed();
        let m = flow.density * self.munk_volume;
        (v(k * self.drag_area.x * u.x, k * self.drag_area.y * u.y, k * self.drag_area.z * u.z), v(0.0, m * u.x * u.z, -m * u.x * u.y))
    }

    /// Nose-up moment from separated crossflow on the forebody. Exactly zero while `separated` is ~0.
    pub fn forebody(&self, flow: &Flow, separated: f64) -> V<Body> {
        if separated < 1.0e-3 {
            return V::ZERO;
        }
        let speed = flow.speed();
        if speed < 1.0 {
            return V::ZERO;
        }
        let s = flow.velocity.z / speed;
        let q = 0.5 * flow.density * speed * speed;
        // Upward force (negative body z) on the area ahead of the centre of mass.
        let up = q * FOREBODY_CD * FOREBODY_AREA * s * s * separated;
        v(FOREBODY_ARM, 0.0, 0.0).cross(v(0.0, 0.0, -up))
    }
}
