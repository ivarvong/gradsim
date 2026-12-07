//! A vehicle is a list of force-producing components. Each answers one question:
//! given the motion, the controls and the world, what force and moment do you apply?
use crate::controls::Controls;
use crate::env::{Atmosphere, Env, SEA_LEVEL_DENSITY};
use crate::frames::{v, Body, V};
use crate::num::{self, Scalar};
use crate::time::Time;
pub use simkernel::body::{Inertia, MassProps, Motion, Wrench};
use simkernel::step::{Forces, Load};

/// The air as the centre of mass meets it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Air {
    pub density: f64,
    /// Velocity of the vehicle relative to the air mass.
    pub velocity: V<Body>,
}

impl Air {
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
}

/// Everything a component may look at when asked for its wrench.
pub struct Situation<'a, E: Env> {
    pub t: Time,
    pub motion: &'a Motion,
    pub controls: &'a Controls,
    pub env: &'a E,
    /// `None` in vacuum.
    pub air: Option<Air>,
}

impl<'a, E: Env> Situation<'a, E> {
    pub fn new(t: Time, motion: &'a Motion, controls: &'a Controls, env: &'a E) -> Self {
        let air = match env.atmosphere(t, motion.pos) {
            Atmosphere::Vacuum => None,
            Atmosphere::Gas { density, velocity, .. } => Some(Air { density, velocity: motion.att.inverse().apply(motion.vel - velocity) }),
        };
        Situation { t, motion, controls, env, air }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Component {
    Surface(Surface),
    Fuselage(Fuselage),
    Propeller(Propeller),
    Gear(GearLeg),
}

impl Component {
    pub fn wrench<E: Env>(&self, s: &Situation<E>) -> Wrench {
        match self {
            Component::Surface(c) => c.wrench(s),
            Component::Fuselage(c) => c.wrench(s),
            Component::Propeller(c) => c.wrench(s),
            Component::Gear(c) => c.wrench(s),
        }
    }
}

// ---- Lifting surfaces: blade elements -------------------------------------

/// Aerofoil behaviour of one strip, already corrected for the finite span of its surface.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Section {
    /// Lift-curve slope of the whole surface, per radian.
    pub lift_slope: f64,
    /// Chord-line angle of attack at which the section makes no lift, rad.
    pub zero_lift_alpha: f64,
    /// Section lift coefficient at which flow separates.
    pub cl_max: f64,
    /// Angle beyond zero-lift at which any section has stalled regardless of loading, rad.
    pub max_alpha: f64,
    pub stall_sharpness: f64,
    pub drag_min: f64,
    /// Induced drag factor, 1 / (pi * e * aspect ratio).
    pub induced: f64,
    /// Pitching moment coefficient about the quarter chord.
    pub moment: f64,
}

impl Section {
    /// Lift and drag coefficients at chord-line angle of attack `alpha`.
    /// `loading` scales the lift slope for the strip's spanwise station.
    pub fn coefficients(&self, alpha: f64, loading: f64) -> (f64, f64) {
        let slope = self.lift_slope * loading;
        let rel = alpha - self.zero_lift_alpha;
        let stall = (self.cl_max / slope).min(self.max_alpha);
        let gate = |x: f64| 1.0 / (1.0 + num::exp(-self.stall_sharpness * x));
        let separated = (gate(rel - stall) + gate(-rel - stall)).min(1.0);
        let attached = slope * rel;
        // Fully separated flow behaves like a flat plate: normal force 2 sin(alpha).
        let (s, c) = (num::sin(alpha), num::cos(alpha));
        let cl = (1.0 - separated) * attached + separated * 2.0 * s * c;
        let cd = self.drag_min + (1.0 - separated) * self.induced * attached * attached + separated * 2.0 * s * s;
        (cl, cd)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Side {
    Left,
    Right,
}

/// A control surface on a strip. `effect` is the change in angle of attack per radian of
/// deflection; `travel` is the deflection at full control, rad.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Hinge {
    Fixed,
    Elevator { effect: f64, travel: f64 },
    Aileron { effect: f64, travel: f64, side: Side },
    Rudder { effect: f64, travel: f64 },
}

impl Hinge {
    /// Equivalent change in angle of attack, positive toward the strip's normal.
    fn delta_alpha(&self, u: &Controls) -> f64 {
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
    /// Downwash behind the main wing: `per_alpha` radians of downwash per radian of wing
    /// angle of attack, measured from `zero_lift_alpha` (body alpha at which the wing makes no lift).
    BehindWing {
        per_alpha: f64,
        zero_lift_alpha: f64,
    },
}

/// One spanwise strip of a wing or tail. It sees its own local velocity (including the
/// vehicle's rotation), computes its own angle of attack, and stalls on its own.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Surface {
    /// Quarter-chord point of the strip.
    pub at: V<Body>,
    /// Unit vector along the chord toward the leading edge.
    pub chord_dir: V<Body>,
    /// Unit vector normal to the strip, in the direction of positive lift.
    pub normal: V<Body>,
    pub area: f64,
    pub chord: f64,
    /// Spanwise lift-slope factor from the elliptic loading correction.
    pub loading: f64,
    /// Fraction of the strip-theory response to rolling flow that survives the surface's own
    /// trailing vortices: (AR + 2) / (AR + 4) from lifting-line theory.
    pub roll_relief: f64,
    pub section: Section,
    pub hinge: Hinge,
    pub wash: Wash,
}

impl Surface {
    /// Geometric angle of attack and flow speed in the strip's own plane, or `None` in still air.
    pub fn local_flow(&self, air: &Air, omega: V<Body>) -> Option<(f64, f64, V<Body>)> {
        let rolling: V<Body> = v(omega.x * self.roll_relief, 0.0, 0.0);
        let mut u = air.velocity + v(0.0, omega.y, omega.z).cross(self.at) + rolling.cross(self.at);
        match self.wash {
            Wash::Free => {}
            Wash::BehindWing { per_alpha, zero_lift_alpha } => {
                let eps = per_alpha * (air.alpha() - zero_lift_alpha).clamp(-0.35, 0.35);
                u = u - v(0.0, 0.0, eps * air.speed());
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

    fn wrench<E: Env>(&self, s: &Situation<E>) -> Wrench {
        let Some(air) = s.air else {
            return Wrench::ZERO;
        };
        let Some((alpha, speed, dir)) = self.local_flow(&air, s.motion.omega) else {
            return Wrench::ZERO;
        };
        let (cl, cd) = self.section.coefficients(alpha + self.hinge.delta_alpha(s.controls), self.loading);
        let qs = 0.5 * air.density * speed * speed * self.area;
        // Lift acts perpendicular to the local flow, on the normal's side; drag opposes motion.
        let lift_dir = (self.normal - dir * self.normal.dot(dir)).unit().unwrap_or(V::ZERO);
        let force = lift_dir * (qs * cl) - dir * (qs * cd);
        let nose_up = self.chord_dir.cross(self.normal);
        let w = Wrench::at(self.at, force);
        Wrench { force: w.force, moment: w.moment + nose_up * (qs * self.chord * self.section.moment) }
    }
}

/// Everything that is not a lifting surface: parasite drag and the destabilising
/// (Munk) moment of a slender body at incidence.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Fuselage {
    /// Equivalent flat-plate drag areas for flow along body x, y and z, m^2.
    pub drag_area: V<Body>,
    /// Effective volume for the Munk moment, m^3.
    pub munk_volume: f64,
}

impl Fuselage {
    fn wrench<E: Env>(&self, s: &Situation<E>) -> Wrench {
        let Some(air) = s.air else {
            return Wrench::ZERO;
        };
        let u = air.velocity;
        let k = -0.5 * air.density * air.speed();
        let m = air.density * self.munk_volume;
        Wrench {
            force: v(k * self.drag_area.x * u.x, k * self.drag_area.y * u.y, k * self.drag_area.z * u.z),
            moment: v(0.0, m * u.x * u.z, -m * u.x * u.y),
        }
    }
}

/// Piston engine and fixed-pitch propeller reduced to a thrust curve along body x.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Propeller {
    pub max_power: f64,
    pub static_thrust: f64,
    pub efficiency: f64,
    /// Equivalent drag area of the windmilling propeller at idle, m^2.
    pub windmill_area: f64,
}

impl Propeller {
    pub fn thrust(&self, throttle: f64, density: f64, airspeed: f64) -> f64 {
        let sigma = density / SEA_LEVEL_DENSITY;
        let speed = airspeed.max(0.0);
        let stat = self.static_thrust * sigma;
        let power_limited = self.efficiency * self.max_power * sigma / speed.max(1.0);
        // Smooth minimum of the two regimes: (a^-4 + b^-4)^(-1/4), written without pow.
        let p4 = |x: f64| (x * x) * (x * x);
        let powered = 1.0 / num::sqrt(num::sqrt(1.0 / p4(stat) + 1.0 / p4(power_limited)));
        throttle * powered - (1.0 - throttle) * 0.5 * density * speed * speed * self.windmill_area
    }

    fn wrench<E: Env>(&self, s: &Situation<E>) -> Wrench {
        let Some(air) = s.air else {
            return Wrench::ZERO;
        };
        let t = self.thrust(s.controls.throttle.get(), air.density, air.velocity.x);
        Wrench { force: v(t, 0.0, 0.0), moment: V::ZERO }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Steering {
    Fixed,
    /// Steered by the yaw control up to this angle, rad.
    Steered(f64),
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Braking {
    None,
    /// Extra friction coefficient at full brake, applied by the vehicle's one brake control.
    Brakes(f64),
    /// Extra friction coefficient at full brake, applied by the toe brake on this side.
    Toe {
        mu: f64,
        side: Side,
    },
}

/// A pneumatic aircraft tyre by Smiley and Horne's empirical relations (NACA TN 4110, 1958, "Mechanical properties
/// of pneumatic tires with special reference to modern aircraft tires", NTRS 19930084870; `docs/sources/`). Every
/// relation is dimensionally homogeneous: SI here. The equation numbers are the report's.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Tyre {
    /// Outside diameter d and maximum width w of the free tyre, m.
    pub diameter: f64,
    pub width: f64,
    /// Inflation pressure p and rated pressure p_r (the specification's inflation pressure, a quarter of the
    /// bursting pressure: TN 4110 p. 9), Pa gauge.
    pub pressure: f64,
    pub rated_pressure: f64,
    /// Lateral stiffness coefficient tau_lambda (eqs. 34, 35: 3 for type I, 2 for types III and VII).
    pub lateral: f64,
    /// Fore-and-aft stiffness coefficient k_1 (eq. 47: 0.6 type VII; eq. 48: 0.53 type III).
    pub fore_aft: f64,
    /// Vertical-deflection constant C_z (eq. 23: 0.02 type I, 0.03 types III and VII).
    pub vertical: f64,
    /// Tyres sharing this leg's load (one for a light aircraft's wheel, three on an SR-71 main truck).
    pub count: f64,
}

/// What a tyre is at one load: its springs and the distance it rolls to build its side force.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TyreState<T = f64> {
    /// Lateral and fore-and-aft spring constants of the leg's tyres together, N/m.
    pub lateral: T,
    pub fore_aft: T,
    /// Relaxation length of the lumped lateral spring, m: yawed-rolling relaxation length plus the footprint's
    /// half-length, so that the steady side force is the cornering power N = (L_y + h) K_lambda (eq. 83).
    pub relaxation: T,
}

/// Hysteresis parameters (maximum hysteresis force over maximum total force, independent of frequency), fore-and-aft
/// then lateral: 0.12 (TN 4110 eq. 140) and 0.1 (eq. 135, near rated pressure).
pub const TYRE_HYSTERESIS: [f64; 2] = [0.12, 0.10];

impl Tyre {
    pub const fn type_iii(diameter: f64, width: f64, pressure: f64, rated_pressure: f64) -> Tyre {
        Tyre { diameter, width, pressure, rated_pressure, lateral: 2.0, fore_aft: 0.53, vertical: 0.03, count: 1.0 }
    }
    pub const fn type_vii(diameter: f64, width: f64, pressure: f64, rated_pressure: f64, count: f64) -> Tyre {
        Tyre { diameter, width, pressure, rated_pressure, lateral: 2.0, fore_aft: 0.6, vertical: 0.03, count }
    }

    /// Vertical deflection of one tyre under `load` (N), m: eq. 23 solved for the deflection.
    /// F_z / ((p + 0.08 p_r) w sqrt(w d)) = 0.96 x + 0.216 x^2 / C_z for x = delta / w up to (10/3) C_z, and
    /// 2.4 (x - C_z) beyond.
    ///
    /// In any scalar, as is `at`. The curve's two pieces meet with the same slope at the knee; the empirical
    /// fits switch where the report's do (`f >= 2.4 (knee - C_z)`, `dd <= 0.053`, `dd <= 0.068`) and a derivative
    /// is of the piece the value is on.
    pub fn deflection<T: Scalar>(&self, load: T) -> T {
        let (w, d, cz) = (self.width, self.diameter, self.vertical);
        let f = load.max(0.0) / ((self.pressure + 0.08 * self.rated_pressure) * w * num::sqrt(w * d));
        let knee = 10.0 / 3.0 * cz;
        let x = if f >= 2.4 * (knee - cz) {
            f / 2.4 + cz
        } else {
            // The positive root of 0.216 x^2 / C_z + 0.96 x - f = 0.
            let a = 0.216 / cz;
            (num::sqrt(f * (4.0 * a) + 0.96 * 0.96) - 0.96) / (2.0 * a)
        };
        x * w
    }

    /// The leg's tyres under a total vertical load (N).
    pub fn at<T: Scalar>(&self, load: T) -> TyreState<T> {
        let (w, d, p, pr) = (self.width, self.diameter, self.pressure, self.rated_pressure);
        let delta = self.deflection(load / self.count);
        let dd = delta / d;
        // Eq. 33: K_lambda = tau_lambda w (p + 0.24 p_r) (1 - 0.7 delta / w).
        let lateral = (T::ONE - delta * 0.7 / w).max(0.0) * (self.lateral * w * (p + 0.24 * pr));
        // Eqs. 47, 48: K_x = k_1 d (p + 4 p_r) (delta / d)^(1/3).
        let fore_aft = num::pow(dd, 1.0 / 3.0) * (self.fore_aft * d * (p + 4.0 * pr));
        // Eq. 64: the yawed-rolling relaxation length over the width (the printed equation omits the w that
        // eq. 43 and the figure carry) and over (2.8 - 0.8 p / p_r).
        let shape = if dd <= 0.053 {
            dd * 11.0
        } else if dd <= 0.068 {
            dd * 64.0 - dd * 500.0 * dd - 1.4045
        } else {
            (T::from_f64(0.9075) - dd * 4.0).max(0.0)
        };
        let ly = shape * (2.8 - 0.8 * p / pr) * w;
        // Eq. 5: the footprint's half-length, h / d = 0.85 sqrt(delta / d - (delta / d)^2).
        let h = num::sqrt((dd - dd * dd).max(0.0)) * (0.85 * d);
        TyreState { lateral: lateral * self.count, fore_aft: fore_aft * self.count, relaxation: ly + h }
    }
}

/// What meets the ground at the end of a leg.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Tread {
    Tyre(Tyre),
    /// A skid: structure of this stiffness (N/m) dragging on the surface. It does not roll.
    Skid {
        stiffness: f64,
    },
}

/// The contact's elastic state: how far the tread at the ground has been carried from where the wheel stands over
/// it, along and across the wheel's heading, m. Integrated by the kernel with the body (two stores a leg).
pub type Deflection<T = f64> = [T; 2];

/// Time constant with which a deflection past its limit returns to it, and the shortest lag of the lateral
/// relaxation, s. CHOSEN for the step: the integration must resolve it (0.42 of it at 120 Hz).
pub const GRIP_TAU: f64 = 0.02;

/// The slip velocity a deflection may follow. Inside its limit `cap` the tread sticks: the deflection follows
/// the slip. At the limit it slides: it stops growing. Past it (the load or the brake came off) it returns in
/// `GRIP_TAU`. No iteration and no memory beyond the deflection itself.
///
/// This is the stick-slide switch, and a derivative is of the side the value took (`min`: the slip when the two
/// are equal, so a tread exactly at its limit differentiates as stuck). Stuck, the rate is the slip and does not
/// depend on the deflection or the limit; sliding, it is `(cap - |z|) / GRIP_TAU` and does not depend on the slip.
///
/// A deflection of exactly zero (every spawn, every wheel that has not yet touched) is its own branch, and the
/// test is of the value: a zero that carries derivatives follows the plain number. Its value is the slip held
/// inside `cap / GRIP_TAU` either way. As a function of the deflection that is continuous only from the side the
/// deflection is about to move into (from the other side a slip faster than the bound is followed whole), so the
/// derivative taken there is that side's: the second branch's expression with the slip's sign for the
/// deflection's. Where the slip is inside the bound both sides agree.
fn follow<T: Scalar>(rate: T, z: T, cap: T) -> T {
    if z.value() == 0.0 {
        let held = rate.clamp(-cap / GRIP_TAU, cap / GRIP_TAU);
        if T::PLAIN {
            return held;
        }
        let s = if rate.value() < 0.0 { -1.0 } else { 1.0 };
        return (((rate * s).min((cap - z * s) / GRIP_TAU)) * s).with_value(held.value());
    }
    let s = z.value().signum();
    ((rate * s).min((cap - z.abs()) / GRIP_TAU)) * s
}

/// The rates that carry a deflection back to nothing when the contact is off the ground.
fn released<T: Scalar>(z: Deflection<T>) -> [T; 2] {
    [-z[0] / GRIP_TAU, -z[1] / GRIP_TAU]
}

/// Friction of one contact with true static holding: the ground's force on the tread along and across the
/// wheel's heading (N), and the deflection's rates (m/s).
///
/// Along the heading the tread is an elastic and perfectly plastic element: a spring `k[0]` up to
/// `limit_along` (rolling resistance plus brake, N), sliding at that force beyond. At rest it holds whatever is
/// asked of it below the limit, with no creep; in motion it is Coulomb friction.
///
/// Across the heading it is the stretched-string tyre: the deflection grows with the sideways slip and decays
/// over the relaxation length as the wheel rolls, d z / d t = v_across - |v_along| z / L (the first-order form of
/// von Schlippe and Dietrich's theory; TN 4110, "Yawed-rolling relaxation length", and eq. 83). The force is
/// Smiley and Horne's curve for the normal force of a yawed rolling tyre, F / (mu F_z) = phi - (4 / 27) phi^3 up
/// to phi = 1.5 and 1 beyond (eq. 79), with phi = K_lambda z / (mu F_z). Rolling steadily at a yaw angle psi the
/// deflection is L tan psi and phi is N psi / (mu F_z), the report's eq. 80; standing still it is the tyre's
/// static lateral spring K_lambda (eq. 33) under the same ceiling, so a parked aircraft leans on its tyres and
/// stays. Using that curve at rest is an ASSUMPTION (the report gives the static spring and the friction limit,
/// not the curve between them). A skid (`relaxation` None) is elastic and perfectly plastic both ways.
///
/// Hysteresis (`TYRE_HYSTERESIS`) enters as a viscous term on the deflection's rate, sized at the natural
/// frequency of the supported mass on that spring (a DERIVED approximation: the report's parameter is independent
/// of frequency). It is zero when the deflection is steady, rolling or sliding.
///
/// In any scalar: the same arithmetic on `f64` (the simulator, the same bits as when this was written for `f64`)
/// and on numbers carrying derivatives. Its switches, each a physical one, and the derivative at each (the branch
/// the value took; `c172::grad` has the table): the wheel off the ground (`load <= 0`: no force, the deflection
/// released); stuck or sliding (`follow`, and the force's `clamp` at the friction limit, where the force is the
/// limit and follows the load and the brake but not the deflection or the slip); the side force's ceiling
/// (`phi` clamped at 1.5, where the cubic's slope is already zero, so the force's slope is continuous there);
/// the relaxation's reach (`max` of the length and the distance rolled in `GRIP_TAU`).
#[allow(clippy::too_many_arguments)] // one contact: two springs, two limits, two slips
pub fn grip<T: Scalar>(
    k: [T; 2],
    relaxation: Option<T>,
    load: T,
    limit_along: T,
    limit_across: T,
    z: Deflection<T>,
    along: T,
    across: T,
) -> ([T; 2], [T; 2]) {
    if load <= 0.0 {
        return ([T::ZERO; 2], released(z));
    }
    // Viscous equivalent of the hysteresis parameter at the supported mass's natural frequency: eta sqrt(K m).
    let mass = load / 9.806_65;
    let damper = |i: usize| num::sqrt(k[i] * mass) * TYRE_HYSTERESIS[i];
    let plastic = |i: usize, slip: T, limit: T| {
        let cap = if k[i] > 0.0 { limit / k[i] } else { T::ZERO };
        let rate = follow(slip, z[i], cap);
        (-(k[i] * z[i] + damper(i) * rate).clamp(-limit, limit), rate)
    };
    let (f_along, rate_along) = plastic(0, along, limit_along);
    let (f_across, rate_across) = match relaxation {
        Some(length) => {
            // The relaxation's lag is not allowed below `GRIP_TAU`: past the speed L / tau the state is a longer
            // string of the same steady force.
            let reach = length.max(along.abs() * GRIP_TAU).max(1.0e-6);
            let stiffness = k[1] * (length / reach);
            let unit = if stiffness > 0.0 { limit_across / stiffness } else { T::ZERO };
            let rate = follow(across - along.abs() * z[1] / reach, z[1], unit * 1.5);
            let phi = if limit_across > 0.0 { ((stiffness * z[1] + damper(1) * rate) / limit_across).clamp(-1.5, 1.5) } else { T::ZERO };
            (-limit_across * (phi - phi * 4.0 * phi * phi / 27.0), rate)
        }
        None => plastic(1, across, limit_across),
    };
    ([f_along, f_across], [rate_along, rate_across])
}

/// Where a compressed leg's wheel stands on the ground, in body axes. `at` is the contact point with the strut
/// extended, which is `depth` (m, along the ground's normal `up`, body axes) under the surface; the strut shortens
/// along body z until the point is on the surface, so the ground's force acts there and not under the runway. (Applied
/// at the extended point, the force's lever arm about the centre of mass was wrong by the compression times the sine
/// of the tilt: 2 cm of the 4 cm by which a C172 on its tail skid has its weight ahead of the main wheels.) The
/// strut's axis is taken as body z for every leg (CHOSEN: a C172's spring-steel main leg moves its wheel up and a
/// little out); past 60 degrees of tilt the travel is held at twice the depth.
pub fn standing<T: Scalar>(at: V<Body, T>, up: V<Body, T>, depth: T) -> V<Body, T> {
    v(at.x, at.y, at.z - depth / (-up.z).max(0.5))
}

/// One contact point on a spring-damper strut.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct GearLeg {
    /// Contact point in the body frame with the strut fully extended.
    pub at: V<Body>,
    pub stiffness: f64,
    pub damping: f64,
    pub max_travel: f64,
    pub rolling_friction: f64,
    pub side_friction: f64,
    pub steering: Steering,
    pub braking: Braking,
    pub tread: Tread,
}

impl GearLeg {
    /// Strut compression in metres, zero when off the ground.
    pub fn compression<E: Env>(&self, env: &E, t: Time, m: &Motion) -> f64 {
        env.surface(t, m.pos + m.att.apply(self.at)).depth.max(0.0)
    }

    /// In a vehicle without stores the contact has no elastic state: it starts every instant undeflected, and
    /// only the hysteresis term resists slip. (The store-less `Vehicle` is a test fixture; both aircraft carry
    /// their deflections as stores.)
    fn wrench<E: Env>(&self, s: &Situation<E>) -> Wrench {
        let u = s.controls;
        let brake = match self.braking {
            Braking::None => 0.0,
            Braking::Toe { side: Side::Left, .. } => u.brake_left.get(),
            Braking::Toe { side: Side::Right, .. } => u.brake_right.get(),
            // A one-brake vehicle flown with a C172's controls: the mean of the two pedals.
            Braking::Brakes(_) => 0.5 * (u.brake_left.get() + u.brake_right.get()),
        };
        self.contact(s.env, s.t, s.motion, u.yaw.get(), brake, [0.0; 2]).0
    }

    /// The tread's springs (along, across) and its relaxation length under `load`.
    pub fn springs<T: Scalar>(&self, load: T) -> ([T; 2], Option<T>) {
        match self.tread {
            Tread::Tyre(tyre) => {
                let s = tyre.at(load);
                ([s.fore_aft, s.lateral], Some(s.relaxation))
            }
            Tread::Skid { stiffness } => ([T::from_f64(stiffness); 2], None),
        }
    }

    /// The strut's force and moment about the centre of mass with the steering command `yaw` (-1..1, times
    /// the steering limit) and brake lever `brake` (0..1), and the rates of the contact's deflection `z`.
    /// Any vehicle with struts uses this.
    pub fn contact<E: Env>(&self, env: &E, t: Time, m: &Motion, yaw: f64, brake: f64, z: Deflection) -> (Wrench, [f64; 2]) {
        let probe = env.surface(t, m.pos + m.att.apply(self.at));
        if probe.depth <= 0.0 {
            return (Wrench::ZERO, released(z));
        }
        let n = probe.normal;
        let at = standing(self.at, m.att.inverse().apply(n), probe.depth);
        // Velocity of the contact point relative to the ground under it (the ground's velocity taken there too: the
        // Earth turns, and 9 cm lower it moves 7 um/s faster).
        let slip = m.vel + m.att.apply(m.omega.cross(at)) - env.surface(t, m.pos + m.att.apply(at)).velocity;
        let closing = slip.dot(n);
        let load = (self.stiffness * probe.depth - self.damping * closing).max(0.0);

        let steer = match self.steering {
            Steering::Fixed => 0.0,
            Steering::Steered(max) => yaw * max,
        };
        let heading = m.att.apply(v(num::cos(steer), num::sin(steer), 0.0));
        let mu_brake = match self.braking {
            Braking::None => 0.0,
            Braking::Brakes(mu) | Braking::Toe { mu, .. } => mu * brake,
        };
        let (friction, rates) = match (heading - n * heading.dot(n)).unit() {
            None => (V::ZERO, released(z)),
            Some(fwd) => {
                let side = n.cross(fwd);
                let tangent = slip - n * closing;
                let (k, relaxation) = self.springs(load);
                let limit = (self.rolling_friction + mu_brake) * load;
                let (f, rates) = grip(k, relaxation, load, limit, self.side_friction * load, z, tangent.dot(fwd), tangent.dot(side));
                (fwd * f[0] + side * f[1], rates)
            }
        };
        (Wrench::at(at, m.att.inverse().apply(n * load + friction)), rates)
    }
}

/// Parts of the airframe that must never touch the ground.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Part {
    Nose,
    LeftWingtip,
    RightWingtip,
    Roof,
    /// The tail cone and nozzles: what an over-rotation scrapes.
    Tail,
    /// The underside of the fuselage: what lands first with the gear up.
    Belly,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Vehicle {
    pub name: &'static str,
    /// Mass properties as loaded for flight. Copied into the state at spawn; the state owns them after that.
    pub loaded: MassProps,
    pub components: Vec<Component>,
    pub structure: Vec<(Part, V<Body>)>,
    /// Pilot's eye.
    pub eye: V<Body>,
    /// Height of the centre of mass above the ground when resting on its gear, m.
    pub rest_height: f64,
}

impl Vehicle {
    pub fn wrench<E: Env>(&self, s: &Situation<E>) -> Wrench {
        self.components.iter().fold(Wrench::ZERO, |acc, c| acc.plus(c.wrench(s)))
    }
    pub fn gear(&self) -> impl Iterator<Item = &GearLeg> {
        self.components.iter().filter_map(|c| match c {
            Component::Gear(g) => Some(g),
            Component::Surface(_) | Component::Fuselage(_) | Component::Propeller(_) => None,
        })
    }
}

/// How a vehicle plugs into the kernel: its components' wrenches, summed, under a pilot's controls.
/// It consumes nothing (the C172's fuel burn is not modelled), so it has no stores and a fixed mass.
impl Forces for Vehicle {
    type Controls = Controls;
    type Stores = [f64; 0];
    fn mass(&self, _: &[f64; 0]) -> MassProps {
        self.loaded
    }
    fn load<E: Env>(&self, t: Time, motion: &Motion, _: &[f64; 0], controls: &Controls, env: &E) -> Load<[f64; 0]> {
        Load { wrench: Vehicle::wrench(self, &Situation::new(t, motion, controls, env)), flow: [] }
    }
}
