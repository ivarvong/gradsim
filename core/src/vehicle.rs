//! A vehicle is a list of force-producing components. Each answers one question:
//! given the motion, the controls and the world, what force and moment do you apply?
use crate::controls::Controls;
use crate::env::{Atmosphere, Env, SEA_LEVEL_DENSITY};
use crate::frames::{v, Body, V};
use crate::num;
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
}

impl GearLeg {
    /// Strut compression in metres, zero when off the ground.
    pub fn compression<E: Env>(&self, env: &E, t: Time, m: &Motion) -> f64 {
        env.surface(t, m.pos + m.att.apply(self.at)).depth.max(0.0)
    }

    fn wrench<E: Env>(&self, s: &Situation<E>) -> Wrench {
        let u = s.controls;
        let brake = match self.braking {
            Braking::None => 0.0,
            Braking::Toe { side: Side::Left, .. } => u.brake_left.get(),
            Braking::Toe { side: Side::Right, .. } => u.brake_right.get(),
            // A one-brake vehicle flown with a C172's controls: the mean of the two pedals.
            Braking::Brakes(_) => 0.5 * (u.brake_left.get() + u.brake_right.get()),
        };
        self.contact(s.env, s.t, s.motion, u.yaw.get(), brake)
    }

    /// The strut's force and moment about the centre of mass with the steering command `yaw` (-1..1, times
    /// the steering limit) and brake lever `brake` (0..1). Any vehicle with struts uses this.
    pub fn contact<E: Env>(&self, env: &E, t: Time, m: &Motion, yaw: f64, brake: f64) -> Wrench {
        let probe = env.surface(t, m.pos + m.att.apply(self.at));
        if probe.depth <= 0.0 {
            return Wrench::ZERO;
        }
        let n = probe.normal;
        // Velocity of the contact point relative to the ground under it.
        let slip = m.vel + m.att.apply(m.omega.cross(self.at)) - probe.velocity;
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
        // tanh regularises Coulomb friction so the force is continuous through zero speed. There is no
        // true static friction: a wheel on a slope creeps at a few millimetres per second.
        let friction = match (heading - n * heading.dot(n)).unit() {
            None => V::ZERO,
            Some(fwd) => {
                let side = n.cross(fwd);
                let tangent = slip - n * closing;
                let along = tangent.dot(fwd);
                let grip = self.rolling_friction * num::tanh(along / 0.01) + mu_brake * num::tanh(along / 0.1);
                fwd * (-grip * load) + side * (-self.side_friction * load * num::tanh(tangent.dot(side) / 0.3))
            }
        };
        Wrench::at(self.at, m.att.inverse().apply(n * load + friction))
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
