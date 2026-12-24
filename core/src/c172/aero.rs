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
//!
//! Everything here is written once for every scalar (`num::Scalar`): `f64` for the simulator, a number carrying
//! derivatives for its gradients. A strip's data are in the scalar too (`Strip<T>`), so a model parameter (a lift
//! slope, the centre of mass) can itself be differentiated; the airframe holds them as `f64` and `Strip::lift`
//! carries them over.
use super::data::FlapIncrement;
use crate::controls::Inputs;
use crate::frames::{v, Body, V};
use crate::num::{self, Scalar};
pub use crate::vehicle::Side;
use core::f64::consts::PI;

// What the separated airframe does is fitted to NASA's rotary-balance tests of a 1/6.5-scale model with the 172's own
// shape (NACA 2412 wing of 10.91 m span and 16.2 m^2 washed out from +1.5 to -1.5 deg, tailplane of 3.45 m at -3.5 deg,
// elevator 28 deg up and 23 down): CR-3097 (Bihrle and Hultberg, 1979, "high-wing model B", NTRS 19790021974) and, for the
// elevator held up, CR-3098 (the same model with a low wing, NTRS 19790024992). Read from the charts to about 0.01 in Cm;
// `tests/model_b.rs` carries the readings and holds the fit. The tests were flown at a Reynolds number of 120,000, a
// thirtieth of the airplane's: below the stall the model's own flight data stand, and what the difference may do to the
// stalled wing is said where it matters.

/// The separated branch's lift at the stall angle as a fraction of the attached maximum: the wing's, fitted to CR-3097's
/// normal force from 30 to 50 deg (fig. A4: within 0.16 of the airplane's 1.03 to 1.33) and the full-scale tunnel's lift
/// at 24 deg (NASA TN D-7149 fig. 44(a): 1.18), and that of the thin tailplane
/// and fin of low aspect ratio, which lose less (figs. A3 and A63).
pub const POST_STALL_LIFT: f64 = 0.40;
pub const POST_STALL_LIFT_TAIL: f64 = 0.75;

/// How suddenly a wing strip separates, per rad past its stall angle. The 172's NACA 2412 wing, washed out 3 deg, stalls
/// from the trailing edge at the root and the stall spreads out over several degrees: NASA TP-1636 fig. 23 flies on to 16
/// to 18 deg before the least speed, CR-3097 (figs. A2, A4) finds next to no autorotation at 18 to 20 deg, and TN D-7149's
/// full-scale high-wing model rounds its lift curve from 12 to 18 deg. It was 120 (a strip gone within 2 deg), which gave the
/// stalled wing three times the measured autorotation and rolled a held stall inverted.
pub const WING_STALL_SHARPNESS: f64 = 30.0;

/// Rolling moment of the separated wing in a sideslip: Cl = -STALLED_SIDESLIP CL v / V times the separated fraction (the
/// lift of a separated wing gathers toward its windward tip). Dihedral works through the lift slope, so in strips it is gone
/// once the wing stalls; the airplane's is not. CR-3097 figs. A8 less A2, sideslip 10 deg: Cl -0.015 at 18, 20 and 25 deg and
/// -0.012 at 30 and 35, -0.07 to -0.09 per rad, and TN D-7149 fig. 53 has the full-scale model's whole effective dihedral
/// still there at 16 deg with and without power. Exactly zero while the wing is attached.
pub const STALLED_SIDESLIP: f64 = 0.10;

/// Axial force coefficient of a separated section along its chord, rearward. A separated section has lost its leading
/// edge's suction, so its force stands square to the chord but for this. CR-3097 fig. A6: the airplane's axial force goes
/// from 0.0 to +0.17 through the stall and stays there to 45 deg.
pub const POST_STALL_AXIAL: f64 = 0.06;

/// The wing's flat-plate drag coefficient over Viterna's 1.11 + 0.018 A (CR-3097 fig. A4).
pub const WING_PLATE: f64 = 0.95;

/// How far a fully stalled wing section's centre of pressure sits aft of the quarter chord, in chords per sine of the
/// angle of attack (0.09 c at 30 deg, 0.18 c square to the flow). Fitted to CR-3097's pitching moment without the
/// horizontal tail (fig. A63: -0.09 at 25 deg to -0.20 at 50). Zero while the section is attached.
pub const POST_STALL_CP: f64 = 0.18;

/// How far the downwash at the tail falls below what the stalled wing's lift would give: divided by one plus this times
/// the separated fraction. CR-3097's tailplane (figs. A3 less A63) carries CN 0.65 at 18 to 25 deg, which leaves it at most
/// 3 deg of downwash behind the stalled wing, and its full dynamic pressure: the wake passes above it. This is the
/// stall's nose-down break, Cm -0.21 to -0.48 between 14 and 18 deg.
pub const DOWNWASH_SHED: f64 = 0.5;

/// The share of the leading edge's thrust that the still attached part of a stalled wing goes without. In rotation the
/// rising half of the wing comes back below the stall; strips alone then pull it forward and drive the spin's yaw. In
/// CR-3097 (fig. A6) the axial force never falls below +0.05 in rotation and the yawing moment (fig. A1) damps from the
/// start: 0.8 fits those charts best. It was held at 0.5 on the word of CR-3248 (table V), whose airplane, another one, spun
/// flatter in flight than its small model. The 172 itself has been spun: NASA TP-1927 (128 spins, table V and p. 9-12) found
/// it steep, a degree or two past the stall, 200 deg/s in the sixth turn, 10 to 11 deg of sideslip, the speed building, and
/// out in half a turn or one second. With 0.8 the model does nearly the same (`tests/c172_validation.rs`); with 0.5 it settled at 36 deg.
pub const SUCTION_LOST: f64 = 0.8;
/// Half-width, in the strip's force coefficient, of the rounding where its chordwise force turns forward.
pub const SUCTION_ROUNDING: f64 = 0.02;

/// Extra pitching moment of the separated airframe in rotation, Cm = -ROTARY_PITCH p^ r^ (rates in b / 2V): nose down
/// in a spin either way. CR-3097 figs. A3 and A15, less what the strips and the fuselage give: at Omega b / 2V of 0.4,
/// 0.6 and 0.8 the airplane loses 0.11, 0.25 and 0.44 at 30 to 50 deg, two fifths of it without the horizontal tail.
pub const ROTARY_PITCH: f64 = 1.2;

/// The tailplane's wake over the fin and rudder at spin angles: their dynamic pressure falls from the whole at the first
/// angle of attack (deg) to `1 - FIN_SHADE` of it at the second. The rudder's yawing moment in CR-3097 (fig. A13 less
/// A1): 0.016 to 20 deg, 0.012 at 25, 0.006 at 30, 0.003 at 40, nothing past 50.
pub const FIN_SHADE_FROM: f64 = 18.0;
pub const FIN_SHADE_TO: f64 = 52.0;
pub const FIN_SHADE: f64 = 0.95;

/// Viscous crossflow on the fuselage (Allen and Perkins, NACA Report 1048): each slice of the body meets the
/// component of its local flow across its axis, rotation included, with the crossflow drag of its section times the
/// finite-length factor. Section: a box with rounded corners, corner radius about a sixth of the width, subcritical:
/// 1.2 (Delany and Sorensen, NACA TN 3038, fig. 9). Factor for a body of fineness ratio 7.5: 0.66 (Allen and Perkins,
/// fig. 7). Quadratic in the crossflow: negligible below the stall, it is what holds the nose down and damps the
/// rotation at spin angles (NASA CR-3101's rotary-balance high-wing model).
pub const CROSSFLOW_CD: f64 = 1.2;
pub const CROSSFLOW_ETA: f64 = 0.66;
/// m/s: the crossflow speed below which the slices' drag stops being quadratic (smoothness only).
const CROSSFLOW_FLOOR: f64 = 0.1;

/// One slice of the fuselage for its crossflow: centre (body axes, from the reference centre of mass), planform
/// area seen by flow along body z, side area seen by flow along body y, m^2.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Slice {
    pub at: (f64, f64),
    pub plan: f64,
    pub side: f64,
}

/// Extra roll damping once the wing is separated, on the wing's area and span in p^ = p b / 2V:
/// Cl = -(STALLED_ROLL_DAMPING p^ + STALLED_ROLL_CUBIC p^3) times the separated fraction. Quasi-steady strips
/// autorotate through the stall notch harder than a wing can: the separated wake does not re-form on the rising wing
/// within a revolution. Fitted to CR-3097 fig. A2 (18 to 60 deg): next to no rolling moment to Omega b / 2V = 0.3, then
/// damping growing fast (Cl -0.06 to -0.11 at 0.6, -0.08 to -0.22 at 0.8). Exactly zero while the wing is attached.
pub const STALLED_ROLL_DAMPING: f64 = 0.05;
pub const STALLED_ROLL_CUBIC: f64 = 0.40;

/// How much of the elevator's normal force is left on a separated tailplane: when it takes load off (stick aft in a spin)
/// and when it adds to it (stick forward). CR-3098 fig. A15 less A9: 28 deg up is worth Cm +0.28 to +0.35 all the way from
/// 18 to 50 deg, against +0.37 below the stall; CR-3097 fig. A21 less A15: 23 deg down is worth -0.35 below the stall and
/// -0.16 to -0.21 from 20 to 50 deg.
pub const ELEVATOR_HELD_UNLOADING: f64 = 0.9;
pub const ELEVATOR_HELD_LOADING: f64 = 0.5;
/// The control angle over which one passes into the other, rad (smoothness only).
const ELEVATOR_HELD_ROUNDING: f64 = 0.05;

/// Deflection to which the elevator's effect is linear, and the rounding past it, deg: a plain flap's own flow separates.
/// The equivalent linear deflection is `from + w (1 - exp(-(d - from) / w))` past `from`: 20.8 deg at 23, 21.7 at 28. With the
/// flight's Cm_delta_e of -0.98 per rad (NASA CR-168912) that gives the Cm of the same tail at full travel in the wind
/// tunnel, +0.37 at 28 deg up (CR-3098, 8 to 14 deg) and -0.355 at 23 down (CR-3097). NACA TN 734 and 759 have thinner
/// plain flaps of 0.5 and 0.3 chord lose more, from 10 deg on.
pub const ELEVATOR_LINEAR_TO: f64 = 18.0;
pub const ELEVATOR_ROUNDING: f64 = 4.0;

/// Share of a control surface's equivalent angle of attack that also moves the section's separation angle. A plain
/// flap raises the maximum lift coefficient by a little less than it raises lift at a given angle, so a deflected
/// section stalls at only a slightly lower chord angle (NACA Report 664, figure 34, for the split and plain flaps;
/// the 0.7 is an ESTIMATE, from memory of DATCOM's plain-flap ratio of maximum-lift to lift increment, unverified).
/// Without it a fully raised elevator stalls the tailplane at the wing's stall and the nose falls through the
/// horizon with no wing stall at all.
pub const HINGE_STALL_SHARE: f64 = 0.7;

/// Helmbold: lift-curve slope of a finite wing with a 2 pi section.
pub fn helmbold<T: Scalar>(aspect: T) -> T {
    aspect * (2.0 * PI) / (num::sqrt(aspect * aspect + 4.0) + 2.0)
}

/// The larger of `a` and `b`, rounded over a band of half-width `w` so that it has a continuous first derivative:
/// exactly `a` when `a - b >= w`, exactly `b` when `a - b <= -w`, and the quadratic `b + (a - b + w)^2 / 4w` between
/// (value and slope match at both ends). At `a == b` it is `b + w/4`.
pub fn smooth_max<T: Scalar>(a: T, b: T, w: f64) -> T {
    let x = a - b;
    if x >= w {
        a
    } else if x <= -w {
        b
    } else {
        b + (x + w) * (x + w) * (0.25 / w)
    }
}

/// The smaller of `a` and `b`, rounded as `smooth_max` is.
pub fn smooth_min<T: Scalar>(a: T, b: T, w: f64) -> T {
    -smooth_max(-a, -b, w)
}

/// A quantity that is exactly zero until it passes `from` and then rises with a continuous slope: 0 below `from`,
/// `(x - from)^2 / (2 from)` up to `2 from`, `x - 1.5 from` above. It gates a term that should vanish (exactly, so a
/// differentiation carries nothing) while the quantity is numerical noise, without a jump where it switches on.
pub fn onset<T: Scalar>(x: T, from: f64) -> T {
    if x <= from {
        T::ZERO
    } else if x < from * 2.0 {
        (x - from) * (x - from) * (0.5 / from)
    } else {
        x - from * 1.5
    }
}

/// Half-width of the rounding of Wieselsberger's factor where it reaches zero, in the factor itself.
const GROUND_EFFECT_ROUNDING: f64 = 0.005;

/// Wieselsberger's ground-effect factor: the fraction by which induced drag is reduced at height h over span b.
/// His fit reaches zero at h/b = 1/1.32 (0.758) with a finite slope; the factor is rounded to zero over
/// `GROUND_EFFECT_ROUNDING` there (a change of at most 0.00125) so it has a continuous derivative with height.
pub fn ground_effect<T: Scalar>(h_over_b: T) -> T {
    let x = h_over_b.max(0.0);
    if x >= 0.9 {
        return T::ZERO;
    }
    let fit = (T::ONE - x * 1.32) / (x * 7.4 + 1.05);
    if fit <= -GROUND_EFFECT_ROUNDING {
        T::ZERO
    } else {
        smooth_max(fit, T::ZERO, GROUND_EFFECT_ROUNDING)
    }
}

/// Half-width of the rounding of the separation angle where the lift-limited and the angle-limited stall meet, rad.
pub const STALL_ROUNDING: f64 = 0.01;
/// Half-width of the rounding at which the separated branch is held at its value at the stall below the stall, rad.
pub const POST_STALL_ROUNDING: f64 = 0.02;
/// Half-width of the rounding, in the drag coefficient, at which the separated branch's drag is held at the profile drag in
/// reversed flow.
const REVERSED_DRAG_ROUNDING: f64 = 0.05;
/// The separated fraction below which the wake and the post-stall centre of pressure are
/// exactly zero (`onset`): below it the logistic tail of the stall gate is numerical noise.
pub const SEPARATION_ONSET: f64 = 1.0e-3;

/// Aerofoil behaviour of one strip, corrected for the finite span of its surface.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Section<T = f64> {
    /// Lift-curve slope of the whole surface in free air, per radian.
    pub lift_slope: T,
    /// The surface's aspect ratio and the factor on its Helmbold slope (both define `lift_slope` in free air).
    pub aspect: T,
    pub slope_factor: T,
    /// Chord-line angle of attack at which the section makes no lift, rad.
    pub zero_lift_alpha: T,
    /// Section lift coefficient at which flow separates.
    pub cl_max: T,
    /// Angle beyond zero-lift at which any section has stalled regardless of loading, rad.
    pub max_alpha: T,
    pub stall_sharpness: T,
    pub drag_min: T,
    /// Induced drag factor in free air, 1 / (pi * e * aspect ratio).
    pub induced: T,
    /// Pitching moment coefficient about the quarter chord.
    pub moment: T,
    /// The separated branch's lift at the stall over the attached maximum, and its flat-plate drag over Viterna's.
    pub post_stall: T,
    pub plate: T,
    /// The shares of the control's normal force left once the section has separated, taking load off and adding to it.
    pub held: (T, T),
}

impl Section {
    /// The same section as constants of another scalar (for `f64`, itself).
    pub fn lift<T: Scalar>(&self) -> Section<T> {
        let c = T::from_f64;
        Section {
            lift_slope: c(self.lift_slope),
            aspect: c(self.aspect),
            slope_factor: c(self.slope_factor),
            zero_lift_alpha: c(self.zero_lift_alpha),
            cl_max: c(self.cl_max),
            max_alpha: c(self.max_alpha),
            stall_sharpness: c(self.stall_sharpness),
            drag_min: c(self.drag_min),
            induced: c(self.induced),
            moment: c(self.moment),
            post_stall: c(self.post_stall),
            plate: c(self.plate),
            held: (c(self.held.0), c(self.held.1)),
        }
    }
}

impl<T: Scalar> Section<T> {
    /// The angle beyond zero lift at which this section separates, rad, with a flap increment.
    /// The cap `max_alpha` moves with the flap's zero-lift shift: the flap stalls at about the plain section's chord
    /// angle (NACA Report 664, figure 34), so measured from its own zero lift it stalls later.
    /// `hinge` is the control surface's equivalent angle of attack (rad); `stall` is measured from zero lift without
    /// it, for the separation test `rel - HINGE_STALL_SHARE * hinge` against `+/- stall`.
    /// The flap's increment of maximum lift is a whole wing's (Report 664's rectangular one), as its shift of zero lift is;
    /// a strip carries `loading` times the mean of either.
    pub fn stall(&self, loading: T, flap: &FlapIncrement) -> T {
        Self::stall_angle(self.cl_max + loading * flap.cl_max, self.lift_slope * loading, self.max_alpha - flap.alpha0)
    }

    /// The separation angle from zero lift: the lift-limited angle `cl_max / slope`, or the angle limit if that is
    /// smaller, rounded over `STALL_ROUNDING` where the two meet (so the stall moves smoothly with the lift slope).
    fn stall_angle(cl_max: T, slope: T, limit: T) -> T {
        smooth_min(cl_max / slope, limit, STALL_ROUNDING)
    }

    /// The separated (post-stall) lift and drag coefficients at angle `a` from the chord line on the side whose
    /// stall is at `a_stall`, for a separated lift at the stall of `cl_s`. Viterna and Corrigan (NASA CP-2230, NTRS
    /// 19830010962, eqs. 8 to 18) to 90 degrees, a flat plate of `cd_max` beyond for the lift, Viterna's drag throughout.
    /// Viterna's A2 is fitted to the lift; his B2 is A2 plus `POST_STALL_AXIAL`, which leaves the force square to the
    /// chord but for that much along it (his own, fitted to the attached drag at the stall, keeps the leading edge's
    /// suction for good). Below the stall the branch is held at its value there (rounded over
    /// `POST_STALL_ROUNDING`): it is only weighed in by the separation gate, and Viterna's 1/sin(a) is not a model of
    /// anything at small angles. Smooth (C1) in `a` and in every coefficient.
    fn post_stall(a: T, a_stall: T, cl_s: T, cd0: T, cd_max: T) -> (T, T) {
        let at = |x: T| smooth_max(x, a_stall, POST_STALL_ROUNDING);
        let fit = at(a_stall);
        let (ss, cs) = (num::sin(fit), num::cos(fit).max(1e-3));
        let a2 = (cl_s - cd_max * ss * cs) * ss / (cs * cs);
        let b2 = a2 + POST_STALL_AXIAL;
        let a = at(a);
        let (sa, ca) = (num::sin(a), num::cos(a));
        // Above 90 degrees the flat plate's lift; A2 cos^2 / sin and its slope vanish at 90, so the join is C1.
        let cl = if a <= core::f64::consts::FRAC_PI_2 {
            cd_max * 0.5 * num::sin(a * 2.0) + a2 * ca * ca / sa
        } else {
            cd_max * 0.5 * num::sin(a * 2.0)
        };
        // Viterna's drag is smooth through 90 degrees; held at the profile drag in reversed flow, rounded where they meet.
        let cd = smooth_max(cd_max * sa * sa + b2 * ca, cd0, REVERSED_DRAG_ROUNDING);
        (cl, cd)
    }

    /// Lift and drag coefficients, and the separated fraction, at chord-line angle of attack `alpha`. `loading`
    /// scales the lift slope for the strip's spanwise station; `sigma` is the ground-effect factor (0 in free air);
    /// `flap` the flapped section's increments (`FlapIncrement::NONE` for a plain one).
    /// `hinge` is the part of `alpha` that a control deflection contributes, rad (0 for a fixed surface).
    pub fn coefficients(&self, alpha: T, hinge: T, loading: T, sigma: T, flap: &FlapIncrement) -> (T, T, T) {
        let one = T::ONE;
        let (slope_free, induced) = if sigma > 0.0 {
            (self.slope_factor * helmbold(self.aspect / (one - sigma)), self.induced * (one - sigma))
        } else {
            (self.lift_slope, self.induced)
        };
        let slope = slope_free * loading;
        let alpha0 = self.zero_lift_alpha + flap.alpha0;
        let rel = alpha - alpha0;
        let stall = Self::stall_angle(self.cl_max + loading * flap.cl_max, slope, self.max_alpha - flap.alpha0);
        let gate = |x: T| (num::exp(-self.stall_sharpness * x) + 1.0).recip();
        let rel_separation = rel - hinge * HINGE_STALL_SHARE;
        // Each side of zero lift has its own gate (their sum is below one: the arguments add to minus twice the stall).
        let (above, below) = (gate(rel_separation - stall), gate(-rel_separation - stall));
        let separated = above + below;
        let attached = slope * rel;
        let cd0 = self.drag_min + flap.cd0;
        // Separated flow (`post_stall`), from its share of the attached lift at the stall, with CD,max = 1.11 + 0.018 A for
        // the surface's aspect ratio. The negative side is the positive one mirrored about zero lift (a symmetric
        // post-stall, the stall taken from zero lift). The control's share of the angle does not turn separated flow; what
        // force the control keeps there is added below. Each side is weighed by its own gate, so nothing switches where the angle crosses zero lift.
        let cd_max = (self.aspect.min(50.0) * 0.018 + 1.11) * self.plate;
        let alpha_separated = alpha - hinge * HINGE_STALL_SHARE;
        let a_stall = alpha0 + stall;
        let cl_s = slope * stall * self.post_stall;
        let (cl_up, cd_up) = Self::post_stall(alpha_separated, a_stall, cl_s, cd0, cd_max);
        let (cl_down, cd_down) = Self::post_stall(alpha0 * 2.0 - alpha_separated, a_stall, cl_s, cd0, cd_max);
        let cl = (one - separated) * attached + above * cl_up - below * cl_down;
        let cd = (one - separated) * (cd0 + induced * attached * attached) + above * cd_up + below * cd_down;
        if self.held.0 == 0.0 {
            return (cl, cd, separated);
        }
        // The control's force on the separated section, square to the chord: `held.0` of its attached value where it takes
        // load off, `held.1` where it adds to it, passing smoothly from one to the other.
        let held = |h: T| {
            let side = h / num::sqrt(h * h + ELEVATOR_HELD_ROUNDING * ELEVATOR_HELD_ROUNDING);
            h * 0.5 * (self.held.0 + self.held.1 - side * (self.held.0 - self.held.1))
        };
        let square = slope * (above * held(hinge) - below * held(-hinge));
        (cl + square * num::cos(alpha_separated), cd + square * num::sin(alpha_separated), separated)
    }
}

/// A control surface on a strip. `effect` is the change in angle of attack per radian of deflection; `travel` is
/// the deflection at full control, rad (the elevator's trailing edge up and down).
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Hinge<T = f64> {
    Fixed,
    Elevator { effect: T, up: T, down: T },
    Aileron { effect: T, travel: T, side: Side },
    Rudder { effect: T, travel: T },
}

impl Hinge {
    /// The same hinge as constants of another scalar (for `f64`, itself).
    pub fn lift<T: Scalar>(&self) -> Hinge<T> {
        let c = T::from_f64;
        match *self {
            Hinge::Fixed => Hinge::Fixed,
            Hinge::Elevator { effect, up, down } => Hinge::Elevator { effect: c(effect), up: c(up), down: c(down) },
            Hinge::Aileron { effect, travel, side } => Hinge::Aileron { effect: c(effect), travel: c(travel), side },
            Hinge::Rudder { effect, travel } => Hinge::Rudder { effect: c(effect), travel: c(travel) },
        }
    }
}

/// The deflection that would do in linear flow what `d` (rad, either way) does: `ELEVATOR_LINEAR_TO`.
pub fn elevator_linear<T: Scalar>(d: T) -> T {
    const DEG: f64 = PI / 180.0;
    let (from, w) = (ELEVATOR_LINEAR_TO * DEG, ELEVATOR_ROUNDING * DEG);
    let past = |d: T| (T::ONE - num::exp((d - from) * (-1.0 / w))) * w + from;
    if d > from {
        past(d)
    } else if d < -from {
        -past(-d)
    } else {
        d
    }
}

impl<T: Scalar> Hinge<T> {
    /// Equivalent change in angle of attack, positive toward the strip's normal.
    pub fn delta_alpha(&self, u: &Inputs<T>) -> T {
        match *self {
            Hinge::Fixed => T::ZERO,
            Hinge::Elevator { effect, up, down } => {
                // Full travel each way through one smooth curve, so the wheel's gearing has no corner at neutral.
                let c = (u.pitch + u.trim).clamp(-1.0, 1.0);
                -elevator_linear(c * ((up + down) * 0.5 + c * (up - down) * 0.5)) * effect
            }
            Hinge::Aileron { effect, travel, side: Side::Right } => -u.roll * travel * effect,
            Hinge::Aileron { effect, travel, side: Side::Left } => u.roll * travel * effect,
            Hinge::Rudder { effect, travel } => -u.yaw * travel * effect,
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
pub struct Strip<T = f64> {
    /// Quarter-chord point of the strip, from the centre of mass.
    pub at: V<Body, T>,
    /// Unit vector along the chord toward the leading edge.
    pub chord_dir: V<Body, T>,
    /// Unit vector normal to the strip, in the direction of positive lift.
    pub normal: V<Body, T>,
    pub area: T,
    pub chord: T,
    /// Spanwise lift-slope factor from the elliptic loading correction.
    pub loading: T,
    /// Fraction of the strip-theory response to rolling flow that survives the surface's own trailing vortices:
    /// (AR + 2) / (AR + 4) from lifting-line theory.
    pub roll_relief: T,
    pub section: Section<T>,
    pub hinge: Hinge<T>,
    pub wash: Wash,
    pub plane: Plane,
    /// The wing flap on this strip, if any: its side and the fraction of the strip's span it covers.
    pub flap: Option<(Side, f64)>,
    /// A fixed change of angle of attack from rigging (a ground-adjustable trim tab), rad.
    pub rig: T,
}

impl Strip {
    /// The same strip as constants of another scalar (for `f64`, itself).
    pub fn lift<T: Scalar>(&self) -> Strip<T> {
        let c = T::from_f64;
        Strip {
            at: self.at.lift(),
            chord_dir: self.chord_dir.lift(),
            normal: self.normal.lift(),
            area: c(self.area),
            chord: c(self.chord),
            loading: c(self.loading),
            roll_relief: c(self.roll_relief),
            section: self.section.lift(),
            hinge: self.hinge.lift(),
            wash: self.wash,
            plane: self.plane,
            flap: self.flap,
            rig: c(self.rig),
        }
    }
}

/// The air as the airframe meets it at one instant, in body axes.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Flow<T = f64> {
    pub density: T,
    /// Velocity of the centre of mass relative to the air there (steady wind and gust included), m/s.
    pub velocity: V<Body, T>,
    pub omega: V<Body, T>,
    /// Local up, unit vector.
    pub up: V<Body, T>,
    /// Change of the steady wind (air velocity) per metre of height, 1/s.
    pub shear: V<Body, T>,
    /// Gust gradients dw/dy, dw/dx, dv/dx (air velocity per metre), 1/s. The gust field belongs to the discrete
    /// state: plain numbers, constants of a differentiation.
    pub gust_gradient: [f64; 3],
    /// Height of the centre of mass above the ground, m.
    pub height: T,
    /// The propeller's slipstream, if it is turning.
    pub slipstream: Option<Slipstream<T>>,
}

/// The propeller's slipstream as a jet behind the disc (momentum theory, `propeller::slipstream`): the far wake's
/// axial speed-up and a solid-body swirl in the propeller's sense of rotation (CHOSEN profile), inside the
/// contracted radius. The jet's edge is a turbulent mixing layer that thickens with the distance behind the disc
/// (`spread`), so a surface far behind a hard-working propeller at low speed meets a wider, slower jet than the
/// far wake of the disc; with the air coming fast past the jet the edge stays thin.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Slipstream<T = f64> {
    /// Hub position from the centre of mass, body axes.
    pub hub: V<Body, T>,
    /// Axial velocity increase, m/s.
    pub increase: T,
    /// Tube radius, m.
    pub radius: T,
    /// Swirl speed at the tube's edge, m/s (the air turns with the propeller: +x body).
    pub swirl: T,
    /// The mixing layer's vorticity thickness per metre behind the disc: `SHEAR_GROWTH` times
    /// (U_jet - U_outside) / (U_jet + U_outside).
    pub spread: T,
    /// The jet's own share of its speed, increase / (outside + increase): 1 standing still. It places the layer so
    /// that the jet's momentum is kept (`Slipstream::on`).
    pub share: T,
    /// The speed at which the jet is carried aft, m/s: the far wake's, outside + increase (CHOSEN: the jet reaches
    /// most of its speed-up within a radius of the disc). A strip a distance d behind the disc meets air that left
    /// it d / speed ago (`Slipstream::lag`).
    pub speed: T,
    /// How far the jet has moved across the axis for each metre aft (body y, z): it goes with the air, not with the
    /// airframe. At an angle of attack the air comes from below and carries it up past the tail; in a sideslip it
    /// carries it to the lee side.
    pub drift: [T; 2],
}

/// Growth of a turbulent mixing layer between two streams of the same density: its vorticity thickness (the
/// velocity difference over the profile's greatest slope) is 0.181 x (U1 - U2) / (U1 + U2). Brown and Roshko, "On
/// density effects and large structure in turbulent mixing layers", J. Fluid Mech. 64 (1974), eq. 5.3, p. 787 (the
/// best line through the measurements they collect; their own preference at U2 = 0 is nearer 0.16).
pub const SHEAR_GROWTH: f64 = 0.181;

/// The part of the jet's rise in dynamic pressure that the tailplane keeps. CALIBRATED to the power-on stabilizer
/// effectiveness of single-engine tractor monoplanes, NACA Report 941 (Weil and Sleeman, 1949), eq. 5 and fig. 10,
/// p. 409-410: R_t = 1 + 2.1 T_c (D / b_t) (1 - |d_t| / D), T_c = T / (rho V^2 D^2), which for this tailplane
/// (D 1.905 m, span 3.45 m, 0.30 m above the thrust line) is 1 + 0.977 T_c. Momentum theory's jet on the strips,
/// with nothing lost, gives 1 + 1.55 T_c at T_c 0.05 falling to 1 + 1.36 T_c at T_c 1; the report (p. 408) puts the
/// difference down to the slipstream's distortion at the tail, behind the fuselage. `tests/aero.rs` holds the fit.
/// The fin keeps the whole jet: the report measured the horizontal tail only.
pub const TAIL_JET_RECOVERY: f64 = 0.68;

/// The part of the jet's rise in dynamic pressure that turns into lift on the wing strips. A jet narrower than the wing
/// cannot carry the lift its own dynamic pressure asks for: the still air outside relieves it (Smelt and Davies, ARC R&M
/// 1788, 1937, is the classical account). CALIBRATED to the full-scale tunnel's power runs on a high-wing single, NASA TN
/// D-7149 fig. 45, flaps up: maximum lift 1.53, 1.67 and 1.75 at T / q S of 0, 0.14 and 0.30, of which the thrust's own
/// share is 0.04 and 0.09. With nothing lost the strips gave 0.22 and 0.39 where 0.10 and 0.13 were measured; this gives
/// 0.07 and 0.13.
pub const WING_JET_RECOVERY: f64 = 0.28;

/// From the propeller to the wing's quarter chord, m (`super::HUB` and `airframe`'s wing): where the jet starts to sink
/// with the wing's downwash.
pub const HUB_TO_WING: f64 = 2.156;

/// How much more downwash the flaps' lift leaves at the tail than the same lift spread over the whole wing, less one. The
/// flaps cover the wing from 0.60 to 2.51 m either side, and the tailplane (1.73 m either side) sits behind them. A vortex
/// lattice of the 172's planform with that flap (`docs/c172-pilot-physics.md`) gives 8.6 deg of downwash per unit of the flap's lift
/// coefficient, averaged over the tailplane 0.6 m off the wake, against 4.7 for the plain wing: 1.83 times, 1.95 at 0.3 m
/// and 1.73 at 0.9. It is why a 172 pitches up as the flaps go down: NASA TP-1636 figs. 11 and 16 need 11 to 15 deg more
/// down elevator with full flap (40 deg) at the same lift.
pub const FLAP_DOWNWASH: f64 = 0.85;

impl<T: Scalar> Slipstream<T> {
    /// The jet behind a disc at `hub` from momentum theory's far wake (`propeller::slipstream`), with the air
    /// outside it passing at `outside` m/s. Standing still is not a corner of these expressions: a little air from
    /// behind (down to a tenth of the speed-up against the jet) is taken as it comes, and thickens the layer.
    pub fn behind(hub: V<Body, T>, (increase, radius, swirl): (T, T, T), velocity: V<Body, T>) -> Slipstream<T> {
        let outside = velocity.x.max(increase * -0.1);
        let speed = (outside + increase).max(1.0);
        let across = -speed.recip();
        let spread = increase / (outside * 2.0 + increase).max(1.0e-6) * SHEAR_GROWTH;
        let share = increase / (outside + increase).max(1.0e-6);
        Slipstream { hub, increase, radius, swirl, spread, share, speed, drift: [velocity.y * across, velocity.z * across] }
    }

    /// The jet is carried by the air, not fixed to the airframe: the air reaching a strip at `at` left the disc
    /// d / `speed` ago, along the propeller axis as it pointed then. In a body turning at `omega` that axis has since
    /// swung by -omega x d / `speed`, so the speed-up arrives turned against the rotation. Turned against a yaw rate,
    /// it meets the fin at a larger angle (the tail swinging one way, the jet's axis lagging the other), and under a
    /// pitch rate the tailplane likewise: the convected slipstream damps both. Body axes; add it to the jet's air
    /// velocity (`on`). Linear in the swung angle, which stays under 0.1 rad in flight.
    ///
    /// NACA TN 1080 (Cotter, 1946), fig. 23 and pp. 14-15: with power on, the tail's share of a single-engine
    /// model's yaw damping grew about 2.5 times from T_c 0 to 0.27, more than the dynamic pressure at the tail
    /// accounts for; NACA TN 2409 (Campbell and McKinney, 1951), pp. 43-44: measured tail yaw damping with power or
    /// flaps 30-40 % above the quasi-steady strip value, from the lag of the flow at the tail.
    pub fn lag(&self, at: V<Body, T>, omega: V<Body, T>) -> V<Body, T> {
        let travel = (self.hub.x - at.x).max(0.0) / self.speed;
        // -(omega x a) * travel, with a = (-increase, 0, 0) the axial speed-up.
        v(T::ZERO, omega.z * self.increase * travel, -(omega.y * self.increase * travel))
    }

    /// The slipstream's effect on a strip at `at` (width `width` across its span, horizontal or vertical): the
    /// means over the strip's width of the jet's share g of its full speed-up and of g squared, and the air
    /// velocity of the full jet there (body axes, aft is -x).
    ///
    /// The profile across the jet's edge is a straight ramp of the mixing layer's vorticity thickness b, from the
    /// full speed-up at r_c - b/2 to none at r_c + b/2. Its middle r_c is where the jet keeps the momentum it left
    /// the disc with: with g the ramp, V the speed outside and D the speed-up, the excess momentum flux
    /// rho D (V + D g) g over the section stays rho D (V + D) pi R^2, which with the ramp's integrals
    /// (g: r_c^2 + b^2/12; g^2: r_c^2 - b r_c / 3 + b^2/12, both times pi) is
    /// r_c^2 - (share) b r_c / 3 + b^2/12 = R^2. With no layer (b = 0) this is the tube with a sharp edge. Once the
    /// layer has eaten through to the axis (b > 2 r_c: more than about 11 radii behind a disc standing still) the
    /// ramp is kept and the speed on the axis falls below the full speed-up; the placing is then no longer exact.
    pub fn on(&self, at: V<Body, T>, width: T, vertical: bool, sunk: T) -> (T, T, V<Body, T>) {
        if at.x > self.hub.x || width <= 0.0 {
            return (T::ZERO, T::ZERO, V::ZERO);
        }
        let aft = self.hub.x - at.x;
        let rise = if vertical { T::ZERO } else { self.drift[1] * aft + sunk };
        let d = v(T::ZERO, at.y - self.hub.y - self.drift[0] * aft, at.z - self.hub.z - rise);
        let r = self.radius;
        let (along, off) = if vertical { (d.z, d.y) } else { (d.y, d.z) };
        let b = (self.hub.x - at.x) * self.spread;
        let (mean, square) = if b < 1.0e-6 {
            let half = num::sqrt((r * r - off * off).max(0.0));
            let inside = ((along + width * 0.5).min(half) - (along - width * 0.5).max(-half)).max(0.0) / width;
            (inside, inside)
        } else {
            let k = self.share / 6.0;
            let middle = b * k + num::sqrt((r * r + b * b * (k * k - 1.0 / 12.0)).max(1.0e-6));
            let (inner, outer) = ((middle - b * 0.5).max(0.0), middle + b * 0.5);
            let off2 = off * off;
            let (s_in, s_out) = (num::sqrt((inner * inner - off2).max(0.0)), num::sqrt((outer * outer - off2).max(0.0)));
            // The ramp g = (outer - rho) / b, rho = sqrt(s^2 + off^2), and its square, integrated along the strip
            // from the point nearest the axis: (g, g^2).
            let ramp = |s: T| {
                let rho = num::sqrt(s * s + off2);
                let log = if off2 > 1.0e-18 { off2 * num::ln((s + rho) / num::sqrt(off2)) } else { T::ZERO };
                let first = s * rho + log;
                ((outer * s - first * 0.5) / b, (outer * outer * s - outer * first + s * s * s / 3.0 + off2 * s) / (b * b))
            };
            // The profile and its square integrated from the nearest point out to `a` along the strip (odd in `a`).
            let to = |a: T| {
                // Not `abs`, whose derivative is none at zero: the inner strips' edges lie on the centre line.
                let m = if a < 0.0 { -a } else { a };
                // Outside the full-speed core `s_in` is zero, and a strip's edge on the centre line has `m` zero too: `s_in`
                // goes first so that the tie takes its derivative (none), not the edge's.
                let core = s_in.min(m);
                let (far, near) = (ramp(m.min(s_out)), ramp(core));
                let part = (core + far.0 - near.0, core + far.1 - near.1);
                if a < 0.0 {
                    (-part.0, -part.1)
                } else {
                    part
                }
            };
            let (hi, lo) = (to(along + width * 0.5), to(along - width * 0.5));
            (((hi.0 - lo.0) / width).max(0.0), ((hi.1 - lo.1) / width).max(0.0))
        };
        if mean <= 0.0 {
            return (T::ZERO, T::ZERO, V::ZERO);
        }
        let reach = d.norm().min(r);
        let unit = d.unit().unwrap_or(V::ZERO);
        // Solid-body swirl: speed swirl * reach / r, in the direction x cross d.
        let swirl = v(T::ONE, T::ZERO, T::ZERO).cross(unit) * (self.swirl * reach / r);
        (mean, square, v(-self.increase, T::ZERO, T::ZERO) + swirl)
    }

    /// The share of the full speed-up that gives a strip the jet's mean dynamic pressure over its width: with V
    /// the strip's own speed through the air along x, D the speed-up and g the profile, (V + D f)^2 is the mean
    /// of (V + D g)^2 less V^2, times `recovery`, plus V^2.
    pub fn share_of(&self, axial: T, mean: T, square: T, recovery: f64) -> T {
        let d = self.increase;
        if d < 1.0e-9 {
            return mean;
        }
        let axial = axial.max(0.0);
        (num::sqrt((axial * axial + (axial * d * mean * 2.0 + d * d * square) * recovery).max(1.0e-9)) - axial) / d
    }
}

impl<T: Scalar> Flow<T> {
    pub fn speed(&self) -> T {
        self.velocity.norm()
    }
    pub fn alpha(&self) -> T {
        num::atan2(self.velocity.z, self.velocity.x)
    }
    pub fn beta(&self) -> T {
        let s = self.speed();
        if s > 1e-6 {
            num::asin((self.velocity.y / s).clamp(-1.0, 1.0))
        } else {
            T::ZERO
        }
    }
    pub fn qbar(&self) -> T {
        self.density * 0.5 * self.velocity.dot(self.velocity)
    }

    /// The vehicle's velocity relative to the air at a point `r` of the airframe: rotation, shear and gust field.
    fn at(&self, r: V<Body, T>, roll_relief: T) -> V<Body, T> {
        let o = self.omega;
        let mut u = self.velocity + v(T::ZERO, o.y, o.z).cross(r) + v(o.x * roll_relief, T::ZERO, T::ZERO).cross(r);
        let rise = self.up.dot(r);
        if self.shear != V::ZERO {
            u = u - self.shear * rise;
        }
        // The gust gradients as a linear field of air velocity; the spanwise one is antisymmetric loading, relieved
        // by the surface's trailing vortices as a roll rate is.
        let [dwdy, dwdx, dvdx] = self.gust_gradient;
        if dwdy != 0.0 || dwdx != 0.0 || dvdx != 0.0 {
            u = u - v(T::ZERO, r.x * dvdx, r.x * dwdx + r.y * dwdy * roll_relief);
        }
        u
    }
}

/// The wing as the tail meets it: its lift coefficient (on the wing area at the centre of mass's dynamic pressure),
/// the lift coefficient its downwash follows (less than its lift once it has stalled; see `DOWNWASH_SHED`), and its
/// ground-effect factor.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct WingState<T = f64> {
    pub lift_coefficient: T,
    pub downwash_cl: T,
    pub ground_effect: T,
}

/// The dynamic-pressure ratio a strip meets: 1, but for the fin in the wake of the tailplane at spin angles
/// (`FIN_SHADE`). A stalled wing's wake passes above the tailplane (`DOWNWASH_SHED`), so it takes nothing from it.
pub fn shade<T: Scalar>(flow: &Flow<T>, plane: Plane) -> T {
    const DEG: f64 = PI / 180.0;
    if !matches!(plane, Plane::Fin) || flow.velocity.z <= 0.0 {
        return T::ONE;
    }
    let past = (num::atan2(flow.velocity.z, flow.velocity.x) - FIN_SHADE_FROM * DEG) * (1.0 / ((FIN_SHADE_TO - FIN_SHADE_FROM) * DEG));
    if past <= 0.0 {
        return T::ONE;
    }
    let t = past.min(1.0);
    T::ONE - t * t * (T::from_f64(3.0) - t * 2.0) * FIN_SHADE
}

/// What one strip did, for display and stall warning.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct StripState<T = f64> {
    /// Angle of attack the section sees (geometric plus control), rad, and how far past its stall.
    pub alpha: T,
    pub beyond_stall: T,
    /// The attached-flow lift coefficient (flap included) over the plain section's maximum: what the leading edge's
    /// suction, and so a stall-warning opening there, responds to.
    pub lift_ratio: T,
    /// Separated fraction of the section, 0..1 (the stall gate in `Section::coefficients`).
    pub separated: T,
}

impl<T: Scalar> Strip<T> {
    /// Geometric angle of attack, flow speed in the strip's plane and its direction, or `None` in still air.
    pub fn local_flow(&self, flow: &Flow<T>, wing: &WingState<T>) -> Option<(T, T, V<Body, T>)> {
        let mut u = flow.at(self.at, self.roll_relief);
        if let Some(ss) = flow.slipstream {
            let fin = matches!(self.plane, Plane::Fin);
            // Behind the wing the jet sinks with the wing's downwash on its way to the tail.
            let sunk = match self.wash {
                Wash::Free => T::ZERO,
                Wash::BehindWing { per_cl } => {
                    let eps = wing.downwash_cl * per_cl * (T::ONE - wing.ground_effect);
                    eps * flow.speed() * (ss.hub.x - self.at.x - HUB_TO_WING) / ss.speed
                }
            };
            let (mean, square, air) = ss.on(self.at, self.area / self.chord, fin, sunk);
            if mean > 0.0 {
                let recovery = match self.plane {
                    Plane::Wing { .. } => WING_JET_RECOVERY,
                    Plane::Tailplane { .. } => TAIL_JET_RECOVERY,
                    Plane::Fin => 1.0,
                };
                let fraction = ss.share_of(u.x, mean, square, recovery);
                // The swirl acts on the fin (the spiralling slipstream); at the wing root and tailplane the cowling,
                // cabin and fuselage shield the strips from it (CHOSEN), so they see only the axial speed-up.
                let air = if fin { air } else { v(air.x, T::ZERO, T::ZERO) };
                u = u - (air + ss.lag(self.at, flow.omega)) * fraction;
            }
        }
        match self.wash {
            Wash::Free => {}
            Wash::BehindWing { per_cl } => {
                let eps = wing.downwash_cl * per_cl * (T::ONE - wing.ground_effect);
                u = u - v(T::ZERO, T::ZERO, eps * flow.speed());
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
    pub fn sigma(&self, flow: &Flow<T>) -> T {
        match self.plane {
            Plane::Wing { span } | Plane::Tailplane { span } => ground_effect((flow.height + flow.up.dot(self.at)) / span),
            Plane::Fin => T::ZERO,
        }
    }

    /// Force and moment about the centre of mass, the strip's state, and its lift (N) for the wing's total.
    /// `wing` is the wing's lift coefficient and ground-effect factor (for the downwash behind it); `flap` the
    /// increments of this strip's flap at its deflection. `q_scale` is the strip's dynamic-pressure ratio (`shade`).
    pub fn wrench(
        &self,
        flow: &Flow<T>,
        u: &Inputs<T>,
        wing: &WingState<T>,
        flap: &FlapIncrement,
        q_scale: T,
    ) -> (V<Body, T>, V<Body, T>, StripState<T>, T) {
        let Some((alpha, speed, dir)) = self.local_flow(flow, wing) else {
            let still = StripState { alpha: T::ZERO, beyond_stall: -T::ONE, lift_ratio: T::ZERO, separated: T::ZERO };
            return (V::ZERO, V::ZERO, still, T::ZERO);
        };
        let hinge = self.hinge.delta_alpha(u);
        let a = alpha + hinge + self.rig;
        let (cl, cd, separated) = self.section.coefficients(a, hinge, self.loading, self.sigma(flow), flap);
        let qs = flow.density * 0.5 * speed * speed * self.area * q_scale;
        // Lift acts perpendicular to the local flow, on the normal's side; drag opposes motion.
        let lift_dir = (self.normal - dir * self.normal.dot(dir)).unit().unwrap_or(V::ZERO);
        let force = lift_dir * (qs * cl) - dir * (qs * cd);
        let nose_up = self.chord_dir.cross(self.normal);
        // A stalled 2412's centre of pressure moves aft of the quarter chord. The force is applied at the quarter
        // chord, so the shift is a nose-down couple on the wing. Attached flow adds nothing.
        let shift = if matches!(self.plane, Plane::Wing { .. }) {
            onset(separated, SEPARATION_ONSET) * num::sin(alpha).max(0.0) * POST_STALL_CP * cl.max(0.0)
        } else {
            T::ZERO
        };
        // The attached-flow couple belongs to the attached fraction. A separated section keeps only the
        // post-stall centre-of-pressure shift, so the nose-down break does not keep growing once the
        // wing is fully stalled (that is what full aft has to hold in a spin).
        let couple = (T::ONE - separated) * (self.section.moment + flap.cm) - shift;
        let moment = self.at.cross(force) + nose_up * (qs * self.chord * couple);
        let stall = self.section.stall(self.loading, flap);
        let rel = a - self.section.zero_lift_alpha - flap.alpha0 - hinge * HINGE_STALL_SHARE;
        let lift_ratio = if stall > 0.0 { rel / stall } else { T::ONE };
        (force, moment, StripState { alpha: a, beyond_stall: rel - stall, lift_ratio, separated }, qs * cl)
    }
}

/// Everything that is not a lifting surface: parasite drag and the destabilising (Munk) moment of a slender body.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Fuselage {
    /// Equivalent flat-plate drag areas for flow along body x, y and z, m^2.
    pub drag_area: V<Body>,
    /// Effective volume for the Munk moment in pitch, m^3: the slender body's own, which holds at any angle.
    pub munk_volume: f64,
    /// Added to it while the wing's flow is attached, m^3: the forebody in the wing's upwash (Multhopp) and the other
    /// small-angle destabilising terms that ride on the wing's circulation. It fades as the wing separates, with
    /// the upwash it stands for.
    pub munk_upwash: f64,
    /// Effective volume for the Munk moment in yaw, m^3 (no wing upwash in sideslip).
    pub munk_yaw: f64,
    /// The body's linear side force in sideslip as an area, m^2: Y = -q side_area beta (slender-body theory with
    /// the high wing's interference; DATCOM 4.2.1.1 / 5.2.1.1), acting at `side_at` (body axes, reference centre of
    /// mass). Small-sideslip lift of the body; the crossflow drag (`drag_area.y`) is its quadratic part.
    pub side_area: f64,
    pub side_at: V<Body>,
    /// The body in slices for its viscous crossflow (`CROSSFLOW_CD`), nose to tail.
    pub slices: [Slice; 7],
    /// The part of `drag_area.x` inside the propeller's slipstream, m^2 (cowling, windshield, cabin, nose gear): it
    /// meets the jet's speed (`SCRUB_DEVELOPMENT` of the far wake's increase), not the airplane's. At a standstill
    /// that is the whole of its drag. The installed propeller's effective thrust is its shaft thrust less this
    /// (Hall, Miley and Tsai, NASA CR-163920, 1981, sec. 2: F + D = T - delta D).
    pub scrub_area: f64,
}

/// The mean of the jet's axial speed-up over the body behind the disc, as a share of the far wake's: momentum
/// theory's development along the axis, (1 + x / sqrt(x^2 + R^2)) / 2, averaged from the cowling (0.3 m behind the
/// disc) to the cabin's rear (2.5 m), R 0.95 m: 0.78.
pub const SCRUB_DEVELOPMENT: f64 = 0.78;

impl Fuselage {
    /// `separated`: the wing's separated fraction at the fuselage (past `SEPARATION_ONSET`).
    pub fn wrench<T: Scalar>(&self, flow: &Flow<T>, separated: T) -> (V<Body, T>, V<Body, T>) {
        self.wrench_with(flow, [T::ONE, T::ONE, T::ZERO, T::ONE, T::ONE], separated)
    }

    /// `wrench` with the model parameters (`c172::Params`): factors on the drag area along x and on the side-force
    /// area, the side force's point moved along x (m), factors on the Munk volumes in pitch and yaw.
    pub fn wrench_with<T: Scalar>(&self, flow: &Flow<T>, p: [T; 5], separated: T) -> (V<Body, T>, V<Body, T>) {
        let [drag, side, side_x, munk_pitch, munk_yaw] = p;
        let u = flow.velocity;
        let speed = flow.speed();
        let k = flow.density * -0.5 * speed;
        // The upwash ahead of the wing is its bound circulation's, which collapses as it separates.
        let upwash = T::ONE - separated;
        let mp = flow.density * munk_pitch * (upwash * self.munk_upwash + self.munk_volume);
        let my = flow.density * munk_yaw * self.munk_yaw;
        let mut force = v(k * drag * self.drag_area.x * u.x, k * self.drag_area.y * u.y, k * self.drag_area.z * u.z);
        let mut moment = v(T::ZERO, mp * u.x * u.z, -my * u.x * u.y);
        if let Some(ss) = flow.slipstream {
            // The body stands in the jet, so its yawing moment (density, volume, u and v) has the jet's u. With the fin's
            // gain from the jet that leaves the airplane's directional stability about as it was, as TN D-7149 (figs. 54 and
            // 55) measured: Cn_beta 0.0013 to 0.0008 per deg idle, no more with power.
            moment.z -= my * ss.increase * SCRUB_DEVELOPMENT * u.y;
        }
        if let Some(ss) = flow.slipstream {
            if self.scrub_area != 0.0 {
                // (u + d)^2 - u^2 over the immersed area, along the axis.
                let d = ss.increase * SCRUB_DEVELOPMENT;
                force.x -= flow.density * 0.5 * drag * self.scrub_area * d * (u.x * 2.0 + d);
            }
        }
        if self.side_area != 0.0 {
            // -q A beta with beta ~ v / V: -0.5 rho V A v, linear in v; along the body's own axis it is the flow's
            // turning, so it scales with u / V (zero in a flat spin's crossflow, which the drag area carries).
            let y = k * side * self.side_area * u.y * u.x * speed.max(1.0).recip();
            let f = v(T::ZERO, y, T::ZERO);
            let at = v(side_x + self.side_at.x, T::from_f64(self.side_at.y), T::from_f64(self.side_at.z));
            force = force + f;
            moment = moment + at.cross(f);
        }
        // Viscous crossflow, slice by slice: -0.5 rho eta Cdc A |c| c with c the local flow across the axis (rotation,
        // shear and gusts included). A small floor under |c| keeps it smooth where the crossflow vanishes.
        let k = flow.density * (-0.5 * CROSSFLOW_ETA * CROSSFLOW_CD);
        for slice in &self.slices {
            let r = v(T::from_f64(slice.at.0), T::ZERO, T::from_f64(slice.at.1));
            let c = flow.at(r, T::ONE);
            let across = num::sqrt(c.y * c.y + c.z * c.z + CROSSFLOW_FLOOR * CROSSFLOW_FLOOR);
            let f = v(T::ZERO, k * slice.side * across * c.y, k * slice.plan * across * c.z);
            force = force + f;
            moment = moment + r.cross(f);
        }
        (force, moment)
    }
}
