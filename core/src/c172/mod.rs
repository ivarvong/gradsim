//! The Cessna 172P: its airframe, engine, systems and the rules that judge a flight, as one vehicle with its own
//! integrated stores and discrete state (the pattern of `sr71`). README section "The Cessna 172P" lists every
//! source, every calibrated number and every value from memory.
//!
//! Layers: `airframe` (geometry), `data` (cited tables), `aero` (strips and fuselage in their local air), `engine`,
//! `propeller`, `mass`, `turbulence` (seeded random gusts) and `scenario` (recorded set-up) -> this module (the force
//! model at one instant, the discrete state advanced once per tick, the step, the judge).
//!
//! Propeller effects, each a separate term of `evaluate` (README, "The Cessna 172P", Propeller effects):
//! - torque reaction: the engine's shaft torque reacts on the airframe (roll left);
//! - P-factor: the disc's uneven loading at angle of attack and sideslip (`propeller`);
//! - spiralling slipstream: the swirl of the slipstream on the fin and the strips it bathes (`aero::Slipstream`);
//! - slipstream speed: the strips in the slipstream (inner wing, tailplane, lower fin) see faster air;
//! - gyroscopic precession: minus the body rate crossed with the rotor's angular momentum.
pub mod aero;
pub mod airframe;
pub mod data;
pub mod engine;
pub mod grad;
pub mod ident;
pub mod linear;
pub mod mass;
pub mod observe;
pub mod propeller;
pub mod scenario;
pub mod systems;
pub mod trim;
pub mod turbulence;

use self::aero::{Flow, Fuselage, Hinge, Plane, Section, Side, Slipstream, Strip, StripState, WingState, WingWake};
use self::data::{Data, DataError, FlapIncrement};
use self::engine::{EngineOutput, Intake};
use self::mass::Loading;
use self::propeller::Propeller;
use self::systems::{Instruments, Strike, System, Systems, Touchdown, Trigger, Wheel};
use self::turbulence::{Gust, Gusts, Turbulence};
use crate::controls::{Controls, FlapLever, FuelSelector, Inputs};
use crate::env::{Atmosphere, Env};
use crate::frames::{v, Body, Inertial, V};
use crate::num::{self, Scalar};
use crate::sim::{CrashCause, SimError, Status};
use crate::time::{Dt, Tick, Time};
use crate::vehicle::{grip, Braking, Deflection, GearLeg, Part, Steering, Tread};
use crate::world::{initial_motion, Anchor, Spawn};
use simkernel::body::{MassProps, Motion, Wrench};
use simkernel::step::{fingerprint_with, Forces, Load, RigidBody, StepError};

/// Integrated stores: crankshaft speed (rad/s), fuel in the left and right tanks (kg), then each gear contact's
/// elastic deflection along and across its wheel (m; `vehicle::grip`), in `gear` order.
pub const STORES: usize = 3 + 2 * LEGS;
/// Gear contacts: nose, left main, right main, tail skid.
pub const LEGS: usize = 4;
pub type Stores = [f64; STORES];
pub const ENGINE: usize = 0;
pub const FUEL_LEFT: usize = 1;
pub const FUEL_RIGHT: usize = 2;
pub const DEFLECTION: usize = 3;

/// Flap travel rate of the electric flap motor, degrees per second. FROM MEMORY, UNVERIFIED (about 10 s from 0 to
/// 30 degrees); the handbook available here does not state it.
pub const FLAP_RATE: f64 = 3.0;
/// Seconds the engine runs on the fuel in its lines and float bowl after the tanks stop feeding it. CHOSEN.
pub const FUEL_IN_LINES: f64 = 4.0;
/// Oil temperature time constant, s, and its rise over ambient at rated power, K. ESTIMATES.
pub const OIL_TAU: f64 = 300.0;
pub const OIL_RISE: f64 = 75.0;
/// EGT probe time constant, s. CHOSEN.
pub const EGT_TAU: f64 = 5.0;
/// Below this crankshaft speed (rad/s) a dead engine is held by its compression and friction unless the
/// propeller's torque exceeds `BREAKAWAY` (N m). CHOSEN, so that a stopped propeller stays stopped at the glide speed
/// and a dive restarts its rotation (the behaviour instructors describe; no published figure was found).
pub const STOPPED_SPEED: f64 = 3.0;
pub const BREAKAWAY: f64 = 60.0;
/// Hub of the propeller from the reference centre of mass, m. ESTIMATE from the general arrangement.
pub const HUB: V<Body> = v(2.1, 0.0, 0.05);

/// The engine's slow states, advanced once per tick.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct EngineState {
    /// Seconds of fuel left in the lines and bowl.
    pub fuel_in_lines: f64,
    /// Fraction of the throttle bore blocked by carburettor ice.
    pub ice: f64,
    /// Oil temperature and the EGT probe's reading, K.
    pub oil: f64,
    pub egt: f64,
    /// The scenario's carburettor-icing condition.
    pub icing: bool,
}

/// The nosewheel: steered through a spring bungee by the rudder pedals to 10 degrees each side, free to caster
/// beyond (to 30 degrees, with differential braking). FROM MEMORY, UNVERIFIED (172P handbook, section 7). The
/// bungee can hold the wheel against only so much side force: `NOSE_BUNGEE` of the nosewheel's load (CHOSEN);
/// beyond that the wheel castes and its side force stays at that limit.
pub const NOSE_STEERING: f64 = 0.1745;
pub const NOSE_BUNGEE: f64 = 0.35;
/// How deep a wingtip may dig before the flight ends (a strike above that is a status), m. CHOSEN.
pub const WINGTIP_CRASH_DEPTH: f64 = 0.25;
/// Propeller tip at the bottom of its arc, body axes from the reference c.g.: about 11 in (0.28 m) above the ground
/// at rest on the gear (FROM MEMORY, UNVERIFIED; the force model's `HUB` is a thrust-line estimate, not this
/// geometry), so a hard nose-first landing or a strut bottomed under braking strikes it.
pub const PROP_TIP: V<Body> = v(HUB.x, 0.0, 1.12 - 0.28);

/// The vehicle's discrete state, advanced once per tick after the integration, never inside it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Discrete {
    pub turbulence: Option<Turbulence>,
    pub gusts: Option<Gusts>,
    /// Flap deflection, left and right, degrees.
    pub flaps: [f64; 2],
    pub engine: EngineState,
    pub loading: Loading,
    pub systems: Systems,
}

impl Discrete {
    /// The words a fingerprint covers beyond the rigid body and its stores.
    pub fn words(&self) -> impl Iterator<Item = u64> + '_ {
        let e = &self.engine;
        let l = &self.loading;
        self.turbulence
            .iter()
            .flat_map(|t| t.words())
            .chain(self.gusts.iter().flat_map(|g| g.words()))
            .chain(self.flaps.iter().map(|f| f.to_bits()))
            .chain([e.fuel_in_lines, e.ice, e.oil, e.egt].map(f64::to_bits))
            .chain([e.icing as u64])
            .chain([l.front, l.rear, l.baggage1, l.baggage2].map(f64::to_bits))
            .chain(self.systems.words())
    }
}

/// What the kernel steps with: the pilot's controls as the forces read them and the discrete state held over the
/// step.
///
/// The inputs are in the scalar the step runs in. The discrete state is plain numbers whatever the scalar: flap
/// deflection, the gust field, carburettor ice, failures. To a differentiation they are constants (it stops there).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Command<T = f64> {
    pub inputs: Inputs<T>,
    pub discrete: Discrete,
}

/// Model parameters a derivative can be taken in: each is a change from the vehicle as built, applied where the
/// force model reads the number (`Stepped::params`, `C172::evaluate_with`). `None` there is the vehicle as built
/// and adds no arithmetic; `Params::NOMINAL` is the same vehicle through the parameterised path.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Params<T = f64> {
    /// Factor on the total mass (the inertia and the centre of mass are not changed by it).
    pub mass: T,
    /// The centre of mass moved along body x, m (forward positive): every lever arm shifts by minus this.
    pub cg_x: T,
    /// Factors on the moments of inertia about body x, y and z.
    pub ixx: T,
    pub iyy: T,
    pub izz: T,
    /// Factor on the wing's lift-curve slope (every wing strip, in and out of ground effect).
    pub wing_lift_slope: T,
    /// Factor on the wing sections' minimum drag coefficient.
    pub wing_drag_min: T,
    /// Added to the wing sections' maximum lift coefficient.
    pub wing_cl_max: T,
    /// Factor on the elevator's effectiveness (angle of attack per radian of deflection).
    pub elevator_effect: T,
    /// The centre of mass moved along body z, m (down positive): its height against the gear and the thrust line.
    pub cg_z: T,
    /// Added to the tailplane's incidence, rad (nose-up positive on the tail's normal: more tail lift).
    pub tail_incidence: T,
    /// Factor on the tailplane's lift-curve slope (with its area, the tail's lift per radian).
    pub tail_lift_slope: T,
    /// Factor on the wing's downwash at the tail.
    pub downwash: T,
    /// Factor on the fin's lift-curve slope.
    pub fin_lift_slope: T,
    /// Factor on the wing strips' lifting-line relief of antisymmetric loading (the roll damping).
    pub wing_roll_relief: T,
    /// Factor on the fuselage's drag area along x.
    pub fuselage_drag: T,
    /// Added to the wing section's pitching moment about the quarter chord.
    pub wing_moment: T,
    /// Factor on the wing's induced-drag factor (1 / pi e A).
    pub wing_induced: T,
    /// Factor on the fuselage's linear side-force area (`aero::Fuselage::side_area`).
    pub fuselage_side: T,
    /// Added to the side force's point along body x, m (forward positive).
    pub fuselage_side_x: T,
    /// Factors on the fuselage's Munk volume in pitch and in yaw.
    pub munk_pitch: T,
    pub munk_yaw: T,
    /// Added to the wing's effective dihedral (the normals' tilt: geometric plus the high wing's interference), rad.
    pub wing_dihedral: T,
}

impl Params {
    pub const COUNT: usize = 23;
    /// The parameters' names, in the order of `to_array`.
    pub const NAMES: [&'static str; Params::COUNT] = [
        "mass",
        "cg_x",
        "ixx",
        "iyy",
        "izz",
        "wing_lift_slope",
        "wing_drag_min",
        "wing_cl_max",
        "elevator_effect",
        "cg_z",
        "tail_incidence",
        "tail_lift_slope",
        "downwash",
        "fin_lift_slope",
        "wing_roll_relief",
        "fuselage_drag",
        "wing_moment",
        "wing_induced",
        "fuselage_side",
        "fuselage_side_x",
        "munk_pitch",
        "munk_yaw",
        "wing_dihedral",
    ];
    /// The vehicle as built.
    pub const NOMINAL: Params = Params {
        mass: 1.0,
        cg_x: 0.0,
        ixx: 1.0,
        iyy: 1.0,
        izz: 1.0,
        wing_lift_slope: 1.0,
        wing_drag_min: 1.0,
        wing_cl_max: 0.0,
        elevator_effect: 1.0,
        cg_z: 0.0,
        tail_incidence: 0.0,
        tail_lift_slope: 1.0,
        downwash: 1.0,
        fin_lift_slope: 1.0,
        wing_roll_relief: 1.0,
        fuselage_drag: 1.0,
        wing_moment: 0.0,
        wing_induced: 1.0,
        fuselage_side: 1.0,
        fuselage_side_x: 0.0,
        munk_pitch: 1.0,
        munk_yaw: 1.0,
        wing_dihedral: 0.0,
    };
}

impl<T: Scalar> Params<T> {
    pub fn to_array(&self) -> [T; Params::COUNT] {
        [
            self.mass,
            self.cg_x,
            self.ixx,
            self.iyy,
            self.izz,
            self.wing_lift_slope,
            self.wing_drag_min,
            self.wing_cl_max,
            self.elevator_effect,
            self.cg_z,
            self.tail_incidence,
            self.tail_lift_slope,
            self.downwash,
            self.fin_lift_slope,
            self.wing_roll_relief,
            self.fuselage_drag,
            self.wing_moment,
            self.wing_induced,
            self.fuselage_side,
            self.fuselage_side_x,
            self.munk_pitch,
            self.munk_yaw,
            self.wing_dihedral,
        ]
    }
    pub fn from_array(p: [T; Params::COUNT]) -> Params<T> {
        let [mass, cg_x, ixx, iyy, izz, wing_lift_slope, wing_drag_min, wing_cl_max, elevator_effect, cg_z, tail_incidence, tail_lift_slope, downwash, fin_lift_slope, wing_roll_relief, fuselage_drag, wing_moment, wing_induced, fuselage_side, fuselage_side_x, munk_pitch, munk_yaw, wing_dihedral] =
            p;
        Params {
            mass,
            cg_x,
            ixx,
            iyy,
            izz,
            wing_lift_slope,
            wing_drag_min,
            wing_cl_max,
            elevator_effect,
            cg_z,
            tail_incidence,
            tail_lift_slope,
            downwash,
            fin_lift_slope,
            wing_roll_relief,
            fuselage_drag,
            wing_moment,
            wing_induced,
            fuselage_side,
            fuselage_side_x,
            munk_pitch,
            munk_yaw,
            wing_dihedral,
        }
    }
    /// A strip with the aerodynamic parameters applied.
    fn strip(&self, s: Strip<T>) -> Strip<T> {
        let hinge = match s.hinge {
            Hinge::Elevator { effect, travel } => Hinge::Elevator { effect: effect * self.elevator_effect, travel },
            Hinge::Fixed | Hinge::Aileron { .. } | Hinge::Rudder { .. } => s.hinge,
        };
        let section = match s.plane {
            Plane::Wing { .. } => Section {
                lift_slope: s.section.lift_slope * self.wing_lift_slope,
                slope_factor: s.section.slope_factor * self.wing_lift_slope,
                drag_min: s.section.drag_min * self.wing_drag_min,
                cl_max: s.section.cl_max + self.wing_cl_max,
                moment: s.section.moment + self.wing_moment,
                induced: s.section.induced * self.wing_induced,
                ..s.section
            },
            Plane::Tailplane { .. } => Section {
                lift_slope: s.section.lift_slope * self.tail_lift_slope,
                slope_factor: s.section.slope_factor * self.tail_lift_slope,
                ..s.section
            },
            Plane::Fin => Section {
                lift_slope: s.section.lift_slope * self.fin_lift_slope,
                slope_factor: s.section.slope_factor * self.fin_lift_slope,
                ..s.section
            },
        };
        let (rig, roll_relief) = match s.plane {
            Plane::Wing { .. } => (s.rig, s.roll_relief * self.wing_roll_relief),
            Plane::Tailplane { .. } => (s.rig + self.tail_incidence, s.roll_relief),
            Plane::Fin => (s.rig, s.roll_relief),
        };
        let normal = match s.plane {
            // Tilted about body x, each half toward its own side: the right wing's normal by -wing_dihedral.
            Plane::Wing { .. } => {
                let turn = if s.at.y > 0.0 { -self.wing_dihedral } else { self.wing_dihedral };
                let (sin, cos) = (num::sin(turn), num::cos(turn));
                let n = s.normal;
                v(n.x, n.y * cos - n.z * sin, n.y * sin + n.z * cos)
            }
            Plane::Tailplane { .. } | Plane::Fin => s.normal,
        };
        Strip { hinge, section, rig, roll_relief, normal, ..s }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct C172 {
    /// Lifting strips: wing (left then right, root to tip), tailplane, fin; positions from the reference c.g.
    pub strips: Vec<Strip>,
    pub fuselage: Fuselage,
    pub propeller: Propeller,
    pub gear: Vec<GearLeg>,
    pub structure: Vec<(Part, V<Body>)>,
    /// Pilot's eye.
    pub eye: V<Body>,
    /// Height of the centre of mass above the ground when resting on its gear, m.
    pub rest_height: f64,
    /// Tabulated data: flap increments, airspeed calibration, engine.
    pub data: Data,
}

/// What the propulsion did at one instant.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Propulsion<T = f64> {
    pub engine: EngineOutput<T>,
    pub propeller: propeller::Output<T>,
    /// Crankshaft speed, rad/s.
    pub speed: T,
    /// The separate moments, body axes, N m: torque reaction, P-factor (the disc's uneven loading about the hub),
    /// gyroscopic.
    pub torque_reaction: V<Body, T>,
    pub p_factor: V<Body, T>,
    pub gyroscopic: V<Body, T>,
}

impl<T: Scalar> Propulsion<T> {
    fn none(speed: T) -> Propulsion<T> {
        Propulsion {
            engine: EngineOutput {
                gas_torque: T::ZERO,
                friction_torque: T::ZERO,
                starter_torque: T::ZERO,
                manifold_pressure: T::ZERO,
                fuel_flow: T::ZERO,
                phi: T::ZERO,
                running: false,
                brake_power: T::ZERO,
                egt: T::ZERO,
            },
            propeller: propeller::Output::NONE,
            speed,
            torque_reaction: V::ZERO,
            p_factor: V::ZERO,
            gyroscopic: V::ZERO,
        }
    }
}

/// Everything the force model computes at one instant, kept for display and tests.
#[derive(Clone, Debug, PartialEq)]
pub struct Evaluation<T = f64> {
    pub wrench: Wrench<T>,
    pub flow: [T; STORES],
    pub mass: MassProps<T>,
    /// Centre of mass offset from the reference one, body axes, m.
    pub cg: V<Body, T>,
    /// Gear contact points touching the ground.
    pub contacts: u32,
    /// The air as the airframe met it, or `None` in vacuum.
    pub air: Option<Flow<T>>,
    /// Each strip's angle of attack and margin to its stall, in `strips` order.
    pub strips: Vec<StripState<T>>,
    /// The wing's lift coefficient and ground-effect factor at its root.
    pub wing: WingState<T>,
    pub propulsion: Propulsion<T>,
    /// Fuel the tanks can feed through the selector now.
    pub fuel_feeds: bool,
}

/// The fuel each tank gives at a total demand, kg/s, and whether any selected tank can feed.
pub fn fuel_draw<T: Scalar>(selector: FuelSelector, fuel: [T; 2], demand: T) -> ([T; 2], bool) {
    let has = |i: usize| fuel[i] > mass::unusable();
    let none = T::ZERO;
    match (selector, has(0), has(1)) {
        (FuelSelector::Off, _, _) => ([none; 2], false),
        (FuelSelector::Left, true, _) => ([demand, none], true),
        (FuelSelector::Right, _, true) => ([none, demand], true),
        (FuelSelector::Both, true, true) => ([demand * 0.5, demand * 0.5], true),
        (FuelSelector::Both, true, false) => ([demand, none], true),
        (FuelSelector::Both, false, true) => ([none, demand], true),
        (FuelSelector::Left, false, _) | (FuelSelector::Right, _, false) | (FuelSelector::Both, false, false) => ([none; 2], false),
    }
}

fn ambient_temperature<E: Env>(env: &E, t: Time, pos: V<Inertial>) -> f64 {
    match env.atmosphere(t, pos) {
        Atmosphere::Gas { speed_of_sound, .. } => speed_of_sound * speed_of_sound / (crate::air::GAMMA * crate::air::R),
        Atmosphere::Vacuum => 216.65,
    }
}

impl C172 {
    pub fn build() -> Result<C172, DataError> {
        let a = airframe::airframe();
        let data = Data::parse()?;
        Ok(C172 {
            strips: a.strips,
            fuselage: a.fuselage,
            propeller: Propeller { chord: data.engine.prop_chord.clone(), beta_deg: data.engine.prop_beta_deg.clone(), hub: HUB },
            gear: a.gear,
            structure: a.structure,
            eye: a.eye,
            rest_height: a.rest_height,
            data,
        })
    }

    /// The air at the centre of mass: still air and steady wind from the world, the gust field from the discrete
    /// state. `None` in vacuum.
    pub fn flow<T: Scalar, E: Env<T>>(&self, t: Time, m: &Motion<T>, gust: &Gust, gusts: Option<&Gusts>, env: &E) -> Option<Flow<T>> {
        let Atmosphere::Gas { density, velocity: air, .. } = env.atmosphere(t, m.pos) else {
            return None;
        };
        let down = env.surface(t, m.pos);
        let up_i: V<Inertial, T> = down.normal;
        let to_body = m.att.inverse();
        // The steady wind's change with height, by difference over one metre (zero when the wind is calm).
        let (w0, w1) = (env.wind(t, m.pos), env.wind(t, m.pos + up_i));
        let shear = if w0 == V::ZERO && w1 == V::ZERO { V::ZERO } else { to_body.apply(w1 - w0) };
        let gusting = gust.linear != [0.0; 3] || gusts.is_some_and(|g| g.speed() != 0.0);
        let gust_air: V<Inertial, T> = if gusting {
            let local = env.locate(t, m.pos);
            let nose = local.ned.inverse().apply(m.att.apply(v(T::ONE, T::ZERO, T::ZERO)));
            let heading = num::atan2(nose.y, nose.x);
            let (s, c) = (num::sin(heading), num::cos(heading));
            let [u, vv, w] = gust.linear;
            let discrete = gusts.map_or(0.0, |g| g.speed());
            let toward = gusts.map_or([0.0, 0.0], |g| g.toward);
            local.ned.apply(v(c * u - s * vv + discrete * toward[0], s * u + c * vv + discrete * toward[1], T::from_f64(w)))
        } else {
            V::ZERO
        };
        let relative = if gusting { m.vel - air - gust_air } else { m.vel - air };
        Some(Flow {
            density,
            velocity: to_body.apply(relative),
            omega: m.omega,
            up: to_body.apply(up_i),
            shear,
            gust_gradient: match env.span_gradient(t, m.pos.value(), m.att.value(), airframe::WING_SPAN, GRADIENT_LENGTH) {
                None => gust.gradient,
                Some(g) => [gust.gradient[0] + g[0], gust.gradient[1] + g[1], gust.gradient[2] + g[2]],
            },
            height: -down.depth,
            slipstream: None,
        })
    }

    /// The aerodynamic wrench of the airframe alone (lifting strips and fuselage) in a given flow, with the flaps at
    /// `flaps` degrees (left, right), about the centre of mass `cg` (offset from the reference one). The wing's
    /// strips come first, so the tail meets the downwash of the wing's lift.
    pub fn airframe_wrench_about<T: Scalar>(
        &self,
        flow: &Flow<T>,
        u: impl Into<Inputs<T>>,
        flaps: [f64; 2],
        cg: V<Body, T>,
    ) -> (Wrench<T>, Vec<StripState<T>>, WingState<T>) {
        self.airframe_wrench_with(flow, &u.into(), flaps, cg, None, T::ZERO)
    }

    /// `airframe_wrench_about` with the aerodynamic model parameters varied (`None`: the vehicle as built), and the
    /// downwash at the tail lagging the wing by `alpha_lag`, rad: the wing's angle-of-attack rate times the wake's
    /// travel time from wing to tail (`downwash_lag`). The tail meets the downwash the wing shed that long ago:
    /// epsilon(t) = de/dCL CL_w(t - l/V), to first order CL_w(t) - CL_w,alpha alpha_dot l / V. This is the classical
    /// Cm_alphadot (Etkin and Reid, Dynamics of Flight, sec. 5.5; DATCOM 7.1.1.3) taken from the strips themselves.
    pub fn airframe_wrench_with<T: Scalar>(
        &self,
        flow: &Flow<T>,
        u: &Inputs<T>,
        flaps: [f64; 2],
        cg: V<Body, T>,
        params: Option<&Params<T>>,
        alpha_lag: T,
    ) -> (Wrench<T>, Vec<StripState<T>>, WingState<T>) {
        let sigma_wing = self.strips.iter().find(|s| matches!(s.plane, Plane::Wing { .. })).map_or(T::ZERO, |s| s.lift::<T>().sigma(flow));
        let increments = [self.data.flaps.at(flaps[0]), self.data.flaps.at(flaps[1])];
        let mut wing = WingState { lift_coefficient: T::ZERO, downwash_cl: T::ZERO, ground_effect: sigma_wing };
        let mut lift = T::ZERO;
        let mut states = Vec::with_capacity(self.strips.len());
        let mut w = Wrench::ZERO;
        let moved = cg != V::ZERO;
        let local = |strip: &Strip| {
            let strip = strip.lift::<T>();
            let strip = params.map_or(strip, |p| p.strip(strip));
            if moved {
                Strip { at: strip.at - cg, ..strip }
            } else {
                strip
            }
        };
        let flow_here = Flow { slipstream: flow.slipstream.map(|ss| Slipstream { hub: ss.hub - cg, ..ss }), ..*flow };
        // The wing is integrated first. Its separated fraction, trailing edge and lift close the wake before any
        // tail strip is evaluated, so the tailplane and fin meet the stalled wing.
        let mut te_sum = V::ZERO;
        let mut te_area = T::ZERO;
        let mut chord_sum = T::ZERO;
        let mut sep_area = T::ZERO;
        let mut wing_area = T::ZERO;
        let mut slope_area = T::ZERO;
        let mut plain_area = T::ZERO;
        let mut wake = WingWake::CLEAR;
        let mut wing_closed = false;
        for strip in &self.strips {
            let flap = match strip.flap {
                None => FlapIncrement::NONE,
                Some((Side::Left, share)) => increments[0].over(share),
                Some((Side::Right, share)) => increments[1].over(share),
            };
            let here = local(strip);
            let is_wing = matches!(strip.plane, Plane::Wing { .. });
            if !is_wing && !wing_closed {
                wing_closed = true;
                let qs = flow.qbar() * airframe::WING_AREA;
                let cl = if qs > 1.0 { lift / qs } else { T::ZERO };
                let sep = if wing_area > 0.0 { sep_area / wing_area } else { T::ZERO };
                // Below `SEPARATION_ONSET` the logistic tail of the stall gate is numerical noise: an unstalled wing
                // has no wake and the downwash follows its real lift. The gate rises from zero with a continuous slope.
                let sep_eff = aero::onset(sep, aero::SEPARATION_ONSET);
                wing.lift_coefficient = cl;
                // The stalled wake keeps turning the flow at the tail, so the downwash does not follow the
                // collapsed lift all the way. A deflected flap's extra downwash is bound to the flap and does
                // collapse with the flapped section: retention falls as the flaps come down, which is the
                // flaps-down nose drop.
                let flap = 0.5 * (flaps[0] + flaps[1]) / 30.0;
                let retain = aero::DOWNWASH_RETAINED * (1.0 - 0.75 * flap.clamp(0.0, 1.0));
                let held = if sep_eff == 0.0 { cl } else { cl / (T::ONE - sep_eff * retain).max(0.12) };
                let per_cl = self.strips.iter().find_map(|s| match s.wash {
                    aero::Wash::BehindWing { per_cl } => Some(per_cl),
                    _ => None,
                });
                let cap = per_cl.map_or(held, |p| if p > 0.0 { T::from_f64(aero::DOWNWASH_CAP / p) } else { held });
                // The lag, in the wing's lift coefficient: its attached lift slope (the strips' area-weighted
                // finite-wing slope) fading as the wing separates.
                let lag = if alpha_lag == 0.0 || plain_area == 0.0 {
                    T::ZERO
                } else {
                    -(slope_area / plain_area) * (T::ONE - sep_eff) * alpha_lag
                };
                wing.downwash_cl = if sep_eff == 0.0 { cl } else { held.min(cap) } + lag;
                if let Some(p) = params {
                    wing.downwash_cl = wing.downwash_cl * p.downwash;
                }
                wake = WingWake {
                    te: if te_area > 0.0 { te_sum * te_area.recip() } else { V::ZERO },
                    velocity: flow.velocity,
                    separated: sep_eff,
                    chord: if te_area > 0.0 { chord_sum / te_area } else { T::from_f64(1.5) },
                };
            }
            let q_scale = if is_wing { T::ONE } else { wake.on_strip(&flow_here, &here) };
            let (force, moment, state, strip_lift) = here.wrench(&flow_here, u, &wing, &flap, q_scale);
            if is_wing {
                lift += strip_lift;
                // The tail sits behind the inboard wing, so the wake it meets is the inboard separation,
                // not the average out to the tips (the tips stall later and their wake misses the tail).
                let influence = num::exp((here.at.y / 1.8) * -0.5 * (here.at.y / 1.8));
                wing_area += here.area * influence;
                slope_area += here.section.lift_slope * here.area;
                plain_area += here.area;
                sep_area += state.separated * here.area * influence;
                let te = here.at - here.chord_dir * (here.chord * 0.75);
                te_sum = te_sum + te * here.area;
                te_area += here.area;
                chord_sum += here.chord * here.area;
            }
            w = w.plus(Wrench { force, moment });
            states.push(state);
        }
        let (force, moment) = match params {
            None => self.fuselage.wrench(flow, wake.separated),
            Some(p) => self.fuselage.wrench_with(
                flow,
                [p.fuselage_drag, p.fuselage_side, p.fuselage_side_x, p.munk_pitch, p.munk_yaw],
                wake.separated,
            ),
        };
        // Opposes roll rate only. A spin's yaw rate is untouched, so pro-spin yaw can still drive the roll
        // through the strips; this stops the notch from snapping the airplane over before the yaw couples.
        // -q S b Cl(p^), p^ = p b / 2V (`aero::STALLED_ROLL_DAMPING`).
        let span = airframe::WING_SPAN;
        let speed = flow.speed().max(1.0);
        let p_hat = flow.omega.x * span * 0.5 * speed.recip();
        let cl = p_hat * (p_hat * p_hat * aero::STALLED_ROLL_CUBIC + aero::STALLED_ROLL_DAMPING);
        let rotary = v(-flow.qbar() * airframe::WING_AREA * span * cl * wake.separated, T::ZERO, T::ZERO);
        (w.plus(Wrench { force, moment: moment + rotary }), states, wing)
    }

    /// The airframe's aerodynamics about the reference centre of mass, no slipstream.
    pub fn airframe_wrench<T: Scalar>(
        &self,
        flow: &Flow<T>,
        u: impl Into<Inputs<T>>,
        flaps: [f64; 2],
    ) -> (Wrench<T>, Vec<StripState<T>>, WingState<T>) {
        self.airframe_wrench_about(flow, u, flaps, V::ZERO)
    }

    /// The engine at one instant, and the speed of sound of the air it breathes (which the propeller needs too).
    #[allow(clippy::too_many_arguments)]
    pub fn engine<T: Scalar, E: Env<T>>(
        &self,
        t: Time,
        m: &Motion<T>,
        s: &[T; STORES],
        u: &Inputs<T>,
        d: &Discrete,
        flow: &Flow<T>,
        env: &E,
        feeds: bool,
    ) -> (EngineOutput<T>, T) {
        let (pressure, temperature, sound) = match env.atmosphere(t, m.pos) {
            Atmosphere::Gas { density, speed_of_sound, .. } => {
                let temp = speed_of_sound * speed_of_sound / (crate::air::GAMMA * crate::air::R);
                (density * crate::air::R * temp, temp, speed_of_sound)
            }
            Atmosphere::Vacuum => (T::ZERO, T::from_f64(216.65), T::from_f64(295.0)),
        };
        let intake = Intake {
            pressure,
            temperature,
            qbar: flow.qbar(),
            fuel: feeds || d.engine.fuel_in_lines > 0.0,
            failed: d.systems.has(System::Engine) || d.systems.strikes & Strike::Propeller.bit() != 0,
            ice: d.engine.ice,
        };
        (self.data.engine.evaluate(s[ENGINE], u, &intake), sound)
    }

    /// Engine and propeller at one instant.
    #[allow(clippy::too_many_arguments)]
    pub fn propulsion<T: Scalar, E: Env<T>>(
        &self,
        t: Time,
        m: &Motion<T>,
        s: &[T; STORES],
        u: &Inputs<T>,
        d: &Discrete,
        flow: &Flow<T>,
        env: &E,
        feeds: bool,
    ) -> Propulsion<T> {
        let w = s[ENGINE];
        let (engine, sound) = self.engine(t, m, s, u, d, flow, env, feeds);
        let hub_air = flow.velocity + flow.omega.cross(self.propeller.hub.lift());
        let prop = self.propeller.evaluate(w, flow.density, sound, hub_air);
        let shaft = engine.shaft_torque();
        Propulsion {
            engine,
            propeller: prop,
            speed: w,
            torque_reaction: v(-shaft, T::ZERO, T::ZERO),
            p_factor: prop.moment,
            gyroscopic: -(flow.omega.cross(v(w * engine::ROTOR_INERTIA, T::ZERO, T::ZERO))),
        }
    }

    /// The whole force model at one instant.
    pub fn evaluate<T: Scalar, E: Env<T>>(&self, t: Time, m: &Motion<T>, s: &[T; STORES], cmd: &Command<T>, env: &E) -> Evaluation<T> {
        self.evaluate_with(t, m, s, cmd, env, None)
    }

    /// `evaluate` with model parameters varied (`None`: the vehicle as built, with no arithmetic added).
    pub fn evaluate_with<T: Scalar, E: Env<T>>(
        &self,
        t: Time,
        m: &Motion<T>,
        s: &[T; STORES],
        cmd: &Command<T>,
        env: &E,
        params: Option<&Params<T>>,
    ) -> Evaluation<T> {
        let u = &cmd.inputs;
        let d = &cmd.discrete;
        let (mass, cg) = mass::mass_props_with(&d.loading, [s[FUEL_LEFT], s[FUEL_RIGHT]], params);
        let gust = d.turbulence.map_or(Gust::NONE, |t| t.gust);
        let flow = self.flow(t, m, &gust, d.gusts.as_ref(), env);
        let (_, feeds) = fuel_draw(u.fuel_selector, [s[FUEL_LEFT], s[FUEL_RIGHT]], T::ONE);
        let still = WingState { lift_coefficient: T::ZERO, downwash_cl: T::ZERO, ground_effect: T::ZERO };
        let (aero, strips, wing, propulsion, washed) = match flow {
            None => (Wrench::ZERO, Vec::new(), still, Propulsion::none(s[ENGINE]), None),
            Some(f) => {
                let p = self.propulsion(t, m, s, u, d, &f, env, feeds);
                let jet = propeller::slipstream(p.propeller.thrust, p.propeller.torque, f.density, f.velocity.x);
                let turning = p.propeller.thrust > 0.0;
                let wash = Flow { slipstream: turning.then_some(Slipstream::behind(self.propeller.hub.lift(), jet, f.velocity.x)), ..f };
                let (a, strips, wing) = self.airframe_wrench_with(&wash, u, d.flaps, cg, params, T::ZERO);
                (a, strips, wing, p, Some(wash))
            }
        };
        let hub = self.propeller.hub.lift::<T>() - cg;
        let prop_force = v(propulsion.propeller.thrust, propulsion.propeller.normal.y, propulsion.propeller.normal.z);
        let thrust = Wrench {
            force: prop_force,
            moment: hub.cross(prop_force) + propulsion.p_factor + propulsion.torque_reaction + propulsion.gyroscopic,
        };
        let mut gear = Wrench::ZERO;
        let mut contacts = 0;
        let mut rates_out = [T::ZERO; STORES];
        let friction = d.systems.surface.friction();
        for (leg_index, leg) in self.gear.iter().enumerate() {
            let brake = match leg.braking {
                Braking::None => T::ZERO,
                Braking::Toe { side: Side::Left, .. } => u.brake_left,
                Braking::Toe { side: Side::Right, .. } => u.brake_right,
                Braking::Brakes(_) => (u.brake_left + u.brake_right) * 0.5,
            };
            let at = leg.at.lift::<T>() - cg;
            let k = DEFLECTION + 2 * leg_index;
            let (wrench, rates) = tyre(leg, at, &friction, env, t, m, u.yaw, brake, [s[k], s[k + 1]]);
            gear = gear.plus(wrench);
            (rates_out[k], rates_out[k + 1]) = (rates[0], rates[1]);
            contacts += (env.surface(t, m.pos + m.att.apply(at)).depth > 0.0) as u32;
        }
        // The downwash lag: the angle-of-attack rate this wrench gives (rigid-body kinematics of the air-relative
        // velocity in body axes, steady air), and the tail evaluated again with the downwash the wing shed one wake
        // travel time ago. One pass: the lag's own share of the normal force (CZ_alphadot, ~1 % of alpha_dot) is
        // not fed back.
        let (aero, strips, wing) = match (flow, washed) {
            (Some(f), Some(wash)) => {
                let alpha_lag = downwash_lag(&f, m, aero.plus(thrust).plus(gear).force * mass.mass.recip(), env.gravity(t, m.pos));
                if alpha_lag == 0.0 {
                    (aero, strips, wing)
                } else {
                    self.airframe_wrench_with(&wash, u, d.flaps, cg, params, alpha_lag)
                }
            }
            _ => (aero, strips, wing),
        };
        // Stores: the rotor's torque balance, the tanks feeding the engine.
        let accel = (propulsion.engine.shaft_torque() - propulsion.propeller.torque) / engine::ROTOR_INERTIA;
        let accel = if s[ENGINE] <= 0.0 && accel < 0.0 { T::ZERO } else { accel };
        // A stopped engine's compression and friction hold the propeller until the air's torque on it beats them.
        let net = propulsion.engine.shaft_torque() - propulsion.propeller.torque;
        let accel =
            if s[ENGINE] < STOPPED_SPEED && net.abs() < BREAKAWAY && !propulsion.engine.running { -s[ENGINE] / 0.05 } else { accel };
        let (draw, _) = fuel_draw(u.fuel_selector, [s[FUEL_LEFT], s[FUEL_RIGHT]], propulsion.engine.fuel_flow);
        Evaluation {
            wrench: aero.plus(thrust).plus(gear),
            flow: {
                (rates_out[ENGINE], rates_out[FUEL_LEFT], rates_out[FUEL_RIGHT]) = (accel, -draw[0], -draw[1]);
                rates_out
            },
            mass,
            cg,
            contacts,
            air: flow,
            strips,
            wing,
            propulsion,
            fuel_feeds: feeds,
        }
    }

    /// Advance the discrete state by one tick, from the state the integration ended in.
    #[allow(clippy::too_many_arguments)]
    pub fn update<E: Env>(&self, d: &Discrete, s: &Stores, u: &Controls, env: &E, t: Time, m: &Motion, dt: f64) -> Discrete {
        self.update_with(d, s, &u.into(), u.flaps, env, t, m, dt)
    }

    /// `update` from the controls as real numbers and the flap lever. Always in plain numbers: the discrete state
    /// is a constant of any differentiation, advanced on the values the integration ended at.
    #[allow(clippy::too_many_arguments)]
    pub fn update_with<E: Env>(
        &self,
        d: &Discrete,
        s: &Stores,
        u: &Inputs,
        lever: FlapLever,
        env: &E,
        t: Time,
        m: &Motion,
        dt: f64,
    ) -> Discrete {
        let still = Gust::NONE;
        let flow = self.flow(t, m, &still, None, env);
        let (speed, height) = flow.map_or((0.0, 0.0), |f| (f.speed(), f.height));
        let turbulence = d.turbulence.map(|tb| tb.advance(speed, height, airframe::WING_SPAN, dt));
        // The flap motor runs toward the selected detent; a jammed side stays.
        let target = lever.degrees();
        let step = FLAP_RATE * dt;
        let jammed = [d.systems.has(System::FlapLeft), d.systems.has(System::FlapRight)];
        let powered = d.systems.bus_alive();
        let flaps: [f64; 2] = core::array::from_fn(|i| {
            let f = d.flaps[i];
            if jammed[i] || !powered {
                f
            } else if f < target {
                (f + step).min(target)
            } else {
                (f - step).max(target)
            }
        });
        // Engine: fuel in the lines, carburettor ice, oil and EGT.
        let e = &d.engine;
        let (_, feeds) = fuel_draw(u.fuel_selector, [s[FUEL_LEFT], s[FUEL_RIGHT]], 1.0);
        let fuel_in_lines = if feeds { FUEL_IN_LINES } else { (e.fuel_in_lines - dt).max(0.0) };
        // The slow states follow the engine alone: the propeller's blade elements are not needed here.
        let p = flow.map(|f| self.engine(t, m, s, u, d, &f, env, feeds).0);
        let (running, power, egt_target) = p.map_or((false, 0.0, e.egt), |p| (p.running, p.brake_power, p.egt));
        // Ice grows in the icing condition with the heat off and part throttle; heat melts it (rates CHOSEN to give a
        // gradual rpm loss over a few minutes, the documented symptom: PHAK FAA-H-8083-25C ch. 7, carburetor icing).
        let heat = u.carb_heat;
        let grows = e.icing && running && heat < 0.5 && u.throttle < 0.9;
        let ice = if grows { (e.ice + dt / 240.0 * (1.0 - e.ice)).min(1.0) } else { (e.ice - dt * heat / 30.0).max(0.0) };
        let ambient = ambient_temperature(env, t, m.pos);
        let cooling = 1.0 - 0.3 * (speed / 60.0).min(1.0);
        let oil_target =
            if running { ambient + OIL_RISE * (0.3 + 0.7 * (power / engine::RATED_POWER).clamp(0.0, 1.2)) * cooling } else { ambient };
        let oil = e.oil + (oil_target - e.oil) * (dt / OIL_TAU);
        let egt = e.egt + (egt_target - e.egt) * (dt / EGT_TAU);
        let engine = EngineState { fuel_in_lines, ice, oil, egt, ..*e };
        let systems = self.update_systems(d, s, env, t, m, dt);
        Discrete { turbulence, gusts: d.gusts.map(|g| g.advance(dt)), flaps, engine, systems, ..*d }
    }

    /// Failures that fall due, the instruments, the battery, strikes and the touchdown record.
    fn update_systems<E: Env>(&self, d: &Discrete, s: &Stores, env: &E, t: Time, m: &Motion, dt: f64) -> Systems {
        let old = &d.systems;
        let cg = mass::mass_props(&d.loading, [s[FUEL_LEFT], s[FUEL_RIGHT]]).1;
        let height = -env.surface(t, m.pos).depth;
        // `t` is the end of the tick just integrated.
        let now = t.seconds();
        let (static_true, total_true) = observe::pressures(env, t, m);
        let due = old.schedule.iter().flatten().filter(|f| match f.trigger {
            Trigger::At(at) => now >= at,
            Trigger::Above(h) => height > h,
        });
        let failed = due.fold(old.failed, |acc, f| acc | f.system.bit());
        let newly = |sys: System| failed & sys.bit() != 0 && !old.has(sys);
        let i = &old.instruments;
        // Pressures trapped at the moment of the blockage (PHAK ch. 8).
        let static_trapped = if newly(System::Static) { static_true } else { i.static_trapped };
        let pitot_trapped = if newly(System::PitotAndDrain) { total_true } else { i.pitot_trapped };
        let next = Systems { failed, instruments: Instruments { static_trapped, pitot_trapped, ..*i }, ..*old };
        let (static_seen, _) = observe::indicated_pressures(&next, static_true, total_true);
        let altitude = crate::air::Standard::new().pressure_altitude(static_seen.max(1.0));
        let rate = if dt > 0.0 { (altitude - i.last_altitude) / dt } else { 0.0 };
        let vsi = i.vsi + (rate - i.vsi) * (dt / systems::VSI_LAG).min(1.0);
        // The vacuum gyros run down after the pump fails and drift as they do.
        let vacuum = failed & System::Vacuum.bit() != 0;
        let spin = if vacuum { i.spin * (1.0 - dt / systems::GYRO_RUNDOWN) } else { 1.0 };
        let slack = 1.0 - spin;
        let ai_error = if vacuum {
            [i.ai_error[0] + systems::AI_DRIFT[0] * slack * dt, i.ai_error[1] + systems::AI_DRIFT[1] * slack * dt]
        } else {
            [0.0; 2]
        };
        let dg_error = if vacuum { i.dg_error + systems::DG_DRIFT * slack * dt } else { 0.0 };
        let battery =
            if failed & System::Alternator.bit() != 0 { (i.battery - systems::BUS_LOAD * dt).max(0.0) } else { systems::BATTERY_CAPACITY };
        let instruments = Instruments { static_trapped, pitot_trapped, vsi, last_altitude: altitude, spin, ai_error, dg_error, battery };
        // Strikes: the propeller's tip, the wingtips, the tail skid.
        let touching = |at: V<Body>| env.surface(t, m.pos + m.att.apply(at - cg)).depth > 0.0;
        let tip = |part: Part| self.structure.iter().find(|(p, _)| *p == part).is_some_and(|(_, at)| touching(*at));
        let legs: Vec<f64> = self.gear.iter().map(|g| GearLeg { at: g.at - cg, ..*g }.compression(env, t, m)).collect();
        let tail = legs.get(Wheel::Tail.code() as usize).is_some_and(|c| *c > 0.0);
        let struck = [
            (Strike::Propeller, touching(PROP_TIP)),
            (Strike::LeftWingtip, tip(Part::LeftWingtip)),
            (Strike::RightWingtip, tip(Part::RightWingtip)),
            (Strike::Tail, tail),
        ];
        let touching = struck.iter().filter(|(_, on)| *on).fold(0, |acc, (k, _)| acc | k.bit());
        let strikes = old.strikes | touching;
        // An event: a part that was clear last tick touches now.
        let began = touching & !old.touching;
        let (strike_time, strike_parts) = if began != 0 { (now, began) } else { (old.strike_time, old.strike_parts) };
        // Touchdown: the first contact after `MIN_AIR_TIME` in the air; the wheel most compressed is the one that
        // touched first.
        let contact = legs.iter().any(|c| *c > 0.0);
        let first = legs
            .iter()
            .enumerate()
            .filter(|(_, c)| **c > 0.0)
            .fold(None, |best: Option<(usize, f64)>, (k, c)| match best {
                Some((_, b)) if b >= *c => best,
                _ => Some((k, *c)),
            })
            .and_then(|(k, _)| Wheel::ALL.get(k).copied());
        let touchdown = match (contact && old.air_time >= systems::MIN_AIR_TIME, first) {
            (true, Some(first)) => {
                Some(Touchdown { time: now, pos: [m.pos.x, m.pos.y, m.pos.z], vel: [m.vel.x, m.vel.y, m.vel.z], att: m.att.wxyz(), first })
            }
            (true, None) | (false, _) => old.touchdown,
        };
        let air_time = if contact { 0.0 } else { old.air_time + dt };
        Systems { failed, instruments, strikes, touching, strike_time, strike_parts, touchdown, air_time, ..*old }
    }
}

/// The kernel's view of the C172: its forces under a command, in whatever scalar the step is run in.
pub struct Stepped<'a, T = f64> {
    pub vehicle: &'a C172,
    pub loading: Loading,
    /// Model parameters varied from the vehicle as built, or `None` for the vehicle itself (no arithmetic added).
    pub params: Option<&'a Params<T>>,
}

impl<T: Scalar> Forces<T> for Stepped<'_, T> {
    type Controls = Command<T>;
    type Stores = [T; STORES];
    fn mass(&self, s: &[T; STORES]) -> MassProps<T> {
        mass::mass_props_with(&self.loading, [s[FUEL_LEFT], s[FUEL_RIGHT]], self.params).0
    }
    fn load<E: Env<T>>(&self, t: Time, m: &Motion<T>, s: &[T; STORES], cmd: &Command<T>, env: &E) -> Load<[T; STORES], T> {
        let e = self.vehicle.evaluate_with(t, m, s, cmd, env, self.params);
        Load { wrench: e.wrench, flow: e.flow }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct State {
    pub body: RigidBody<Stores>,
    pub discrete: Discrete,
    pub status: Status,
}

impl State {
    pub fn tick(&self) -> Tick {
        self.body.tick
    }
}

/// Idle on the ground and cruise speed in the air for a running engine at spawn, rad/s. CHOSEN starting points: the
/// rotor's torque balance takes it to its own speed within a second.
const START_PARKED: f64 = 700.0 / engine::RPM;
const START_AIRBORNE: f64 = 2000.0 / engine::RPM;

/// The state at tick zero: parked on the gear or airborne, wings level, with the scenario's weather processes,
/// loading and fuel, and the engine running unless the scenario says it is stopped.
pub fn spawn<E: Env>(veh: &C172, env: &E, anchor: &Anchor, how: Spawn, scenario: &scenario::Scenario) -> State {
    let motion = initial_motion(env, anchor, how, veh.rest_height);
    let ambient = ambient_temperature(env, Time::EPOCH, motion.pos);
    let w = match (scenario.engine_running, how) {
        (false, _) => 0.0,
        (true, Spawn::Parked) => START_PARKED,
        (true, Spawn::Airborne { .. }) => START_AIRBORNE,
    };
    let fuel = scenario.fuel;
    let engine = EngineState {
        fuel_in_lines: FUEL_IN_LINES,
        ice: 0.0,
        oil: if scenario.engine_running { ambient + 0.6 * OIL_RISE } else { ambient },
        egt: ambient,
        icing: scenario.carb_icing,
    };
    let discrete = Discrete {
        turbulence: scenario.turbulence(),
        gusts: scenario.gusts(),
        flaps: [0.0; 2],
        engine,
        loading: scenario.loading,
        systems: scenario.systems(),
    };
    let (static_p, _) = observe::pressures(env, Time::EPOCH, &motion);
    let altitude = crate::air::Standard::new().pressure_altitude(static_p.max(1.0));
    let discrete = Discrete {
        systems: Systems {
            instruments: Instruments { last_altitude: altitude, ..discrete.systems.instruments },
            air_time: match how {
                Spawn::Parked => 0.0,
                Spawn::Airborne { .. } => systems::MIN_AIR_TIME,
            },
            ..discrete.systems
        },
        ..discrete
    };
    let mut stores = [0.0; STORES];
    (stores[ENGINE], stores[FUEL_LEFT], stores[FUEL_RIGHT]) = (w, fuel[0], fuel[1]);
    let mass = mass::mass_props(&scenario.loading, fuel).0;
    State { body: RigidBody { tick: Tick(0), motion, stores, mass }, discrete, status: Status::Flying }
}

fn judge<E: Env>(veh: &C172, env: &E, t: Time, m: &Motion, cg: V<Body>) -> Status {
    // A wingtip that touches is a strike (a status); one driven into the ground ends the flight.
    let limit = |part: &Part| match part {
        Part::LeftWingtip | Part::RightWingtip => WINGTIP_CRASH_DEPTH,
        Part::Nose | Part::Roof | Part::Tail | Part::Belly => 0.0,
    };
    let struck = veh
        .structure
        .iter()
        .find(|(part, at)| env.surface(t, m.pos + m.att.apply(*at - cg)).depth > limit(part))
        .map(|(part, _)| CrashCause::Struck(*part));
    let collapsed =
        veh.gear.iter().any(|g| GearLeg { at: g.at - cg, ..*g }.compression(env, t, m) > g.max_travel).then_some(CrashCause::GearCollapse);
    match struck.or(collapsed) {
        Some(cause) => Status::Crashed(cause),
        None => Status::Flying,
    }
}

/// Advance one tick: integrate, then advance the discrete state and judge. A crashed vehicle stays put.
pub fn step<E: Env>(veh: &C172, env: &E, s: &State, u: &Controls, dt: Dt) -> Result<State, SimError> {
    step_with(veh, env, s, &u.into(), u.flaps, None, dt)
}

/// `step` from the controls as real numbers (not only multiples of a thousandth) and the flap lever, with model
/// parameters varied (`None`: the vehicle as built, the step the simulator flies). The discrete update reads the
/// vehicle as built.
pub fn step_with<E: Env>(
    veh: &C172,
    env: &E,
    s: &State,
    u: &Inputs,
    lever: FlapLever,
    params: Option<&Params>,
    dt: Dt,
) -> Result<State, SimError> {
    match s.status {
        Status::Crashed(_) => return Ok(State { body: RigidBody { tick: s.body.tick.next(), ..s.body }, ..*s }),
        Status::Flying => {}
    }
    let cmd = Command { inputs: *u, discrete: s.discrete };
    let next = simkernel::step::step(&Stepped { vehicle: veh, loading: s.discrete.loading, params }, env, &s.body, &cmd, dt)
        .map_err(|StepError::Diverged { tick }| SimError::Diverged { tick })?;
    let t = Time::at(s.body.tick, dt, 1.0);
    let discrete = veh.update_with(&s.discrete, &next.stores, u, lever, env, t, &next.motion, dt.seconds());
    let cg = mass::mass_props_with(&discrete.loading, [next.stores[FUEL_LEFT], next.stores[FUEL_RIGHT]], params).1;
    Ok(State { body: next, discrete, status: judge(veh, env, t, &next.motion, cg) })
}

/// One tyre on the ground: the strut's spring and damper; rolling resistance and toe-brake friction from the runway
/// surface; and the tread's grip with its elastic state `z` (`vehicle::grip`: static holding, the side force of a
/// yawed rolling tyre by Smiley and Horne, NACA TN 4110 eqs. 33, 48, 64, 79 and 83, from the tyre's size and
/// pressure). The nosewheel is steered through its bungee and casters past the bungee's limit. The tail skid keeps
/// its own friction. Returns the wrench and the rates of `z`.
///
/// `at` is the leg's contact point from the centre of mass with the strut extended (the leg's own `at` is from the
/// reference one); the force acts where the wheel stands on the ground (`vehicle::standing`).
#[allow(clippy::too_many_arguments)]
pub fn tyre<T: Scalar, E: Env<T>>(
    leg: &GearLeg,
    at: V<Body, T>,
    surface: &systems::Friction,
    env: &E,
    t: Time,
    m: &Motion<T>,
    yaw: T,
    brake: T,
    z: Deflection<T>,
) -> (Wrench<T>, [T; 2]) {
    let probe = env.surface(t, m.pos + m.att.apply(at));
    let (k0, _) = leg.springs(T::ZERO);
    let off = || grip(k0, None, T::ZERO, T::ZERO, T::ZERO, z, T::ZERO, T::ZERO).1;
    if probe.depth <= 0.0 {
        return (Wrench::ZERO, off());
    }
    let n = probe.normal;
    let at = crate::vehicle::standing(at, m.att.inverse().apply(n), probe.depth);
    // The ground's velocity is taken where the wheel stands too (the Earth turns: 9 cm lower it moves 7 um/s faster).
    let slip = m.vel + m.att.apply(m.omega.cross(at)) - env.surface(t, m.pos + m.att.apply(at)).velocity;
    let closing = slip.dot(n);
    let load = (probe.depth * leg.stiffness - closing * leg.damping).max(0.0);
    let (steer, side_cap, wheel) = match leg.steering {
        Steering::Fixed => (T::ZERO, f64::INFINITY, matches!(leg.tread, Tread::Tyre(_))),
        Steering::Steered(max) => (yaw * max, NOSE_BUNGEE, true),
    };
    let (rolling, mu_side, mu_brake) = match (wheel, leg.braking) {
        (false, _) => (leg.rolling_friction, leg.side_friction, T::ZERO),
        (true, Braking::None) => (surface.rolling, surface.side, T::ZERO),
        (true, Braking::Brakes(_) | Braking::Toe { .. }) => (surface.rolling, surface.side, brake * surface.braking),
    };
    let heading = m.att.apply(v(num::cos(steer), num::sin(steer), T::ZERO));
    let (friction, rates) = match (heading - n * heading.dot(n)).unit() {
        None => (V::ZERO, off()),
        Some(fwd) => {
            let side = n.cross(fwd);
            let tangent = slip - n * closing;
            let (k, relaxation) = leg.springs(load);
            let (f, rates) = grip(k, relaxation, load, (mu_brake + rolling) * load, load * mu_side, z, tangent.dot(fwd), tangent.dot(side));
            // The bungee's limit on the nosewheel; the mains have none.
            let across = if side_cap.is_finite() { f[1].clamp(-(load * side_cap), load * side_cap) } else { f[1] };
            (fwd * f[0] + side * across, rates)
        }
    };
    (Wrench::at(at, m.att.inverse().apply(n * load + friction)), rates)
}

/// The kernel's fingerprint continued over the discrete state: equal fingerprints mean bit-identical flights.
pub fn fingerprint(s: &State) -> u64 {
    fingerprint_with(&s.body, s.discrete.words())
}

/// The wing's angle-of-attack rate times the wake's travel time to the tail, rad (`airframe_wrench_with`'s
/// `alpha_lag`). alpha = atan2(w, u) of the air-relative velocity in body axes; its rate from the body acceleration
/// d(v_b)/dt = F/m + g_b - omega x v_b (steady air). Faded in from 12.5 to 25 m/s (C1), where the angle of attack has a
/// meaning; exactly zero below.
pub fn downwash_lag<T: Scalar>(f: &Flow<T>, m: &Motion<T>, specific: V<Body, T>, gravity: V<Inertial, T>) -> T {
    let speed = f.speed();
    if speed <= LAG_FROM {
        return T::ZERO;
    }
    let x = ((speed - LAG_FROM) * (1.0 / LAG_FROM)).min(1.0);
    let ramp = x * x * (T::from_f64(3.0) - x * 2.0);
    let vb = f.velocity;
    let acc = specific + m.att.inverse().apply(gravity) - m.omega.cross(vb);
    let alpha_dot = (vb.x * acc.z - vb.z * acc.x) * (vb.x * vb.x + vb.z * vb.z).recip();
    // Rounded off above a pitch-up rate no airframe flies (C-infinity, 3 % at 0.3 rad/s): on the ground the rate is
    // that of the tyres' springs, stiff and fast, and the tail must not feed them.
    let alpha_dot = num::tanh(alpha_dot * (1.0 / LAG_RATE)) * LAG_RATE;
    alpha_dot * ramp * (T::from_f64(airframe::WAKE_TRAVEL) * speed.recip())
}

/// The length the world's wind gradients are differenced over, m: the wing's quarter chord to the tail's.
const GRADIENT_LENGTH: f64 = airframe::WAKE_TRAVEL;

/// Below this airspeed the downwash lag is zero, m/s; it is whole at twice this (below the 172's rotation speed
/// it is a ground roll's, where the angle of attack is the gear's).
const LAG_FROM: f64 = 12.5;
/// The angle-of-attack rate the lag rounds off at, rad/s.
const LAG_RATE: f64 = 1.0;
