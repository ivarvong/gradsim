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
pub mod avionics;
pub mod checklist;
pub mod coach;
pub mod data;
pub mod electrical;
pub mod engine;
pub mod fuel;
pub mod grad;
pub mod ident;
pub mod instruments;
pub mod linear;
pub mod mass;
pub mod observe;
pub mod panel;
pub mod powerplant;
pub mod propeller;
pub mod radios;
pub mod scenario;
pub mod systems;
pub mod trim;
pub mod turbulence;

use self::aero::{Flow, Fuselage, Hinge, Plane, Section, Side, Slipstream, Strip, StripState, WingState};
use self::data::{Data, DataError, FlapIncrement};
use self::electrical::Electrical;
use self::engine::{EngineOutput, Intake};
use self::fuel::FuelSystem;
use self::mass::Loading;
use self::panel::{id, Panel};
use self::powerplant::Powerplant;
use self::propeller::Propeller;
use self::systems::{Instruments, Strike, System, Systems, Touchdown, Trigger, Wheel};
use self::turbulence::{Gust, Gusts, Turbulence};
use crate::controls::{Controls, FlapLever, FuelSelector, Inputs};
use crate::env::{Atmosphere, Env};
use crate::frames::{v, Body, Inertial, Rot, V};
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
/// An induction blockage (a collapsed air box or a blocked filter with the alternate air stuck): the share of the
/// throttle bore's area it takes. CHOSEN (a partial power loss of about half at full throttle).
pub const INDUCTION_BLOCKAGE: f64 = 0.7;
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
    /// The rest of the engine's slow state: heads, oil, the wet intake, plugs, damage, the air's moisture.
    pub plant: Powerplant,
}

impl EngineState {
    /// Oil pressure now, psi.
    pub fn oil_pressure(&self, w: f64) -> f64 {
        powerplant::oil_pressure(w, self.oil, self.plant.oil_quantity)
    }
}

/// The nosewheel: steered through a spring bungee by the rudder pedals to 10 degrees each side, free to caster
/// beyond (to 30 degrees, with differential braking). FROM MEMORY, UNVERIFIED (172P handbook, section 7). The
/// bungee can hold the wheel against only so much side force: `NOSE_BUNGEE` of the nosewheel's load (CHOSEN);
/// beyond that the wheel castes and its side force stays at that limit.
pub const NOSE_STEERING: f64 = 0.1745;
pub const NOSE_BUNGEE: f64 = 0.35;
/// How deep a wingtip may dig before the flight ends (a strike above that is a status), m. CHOSEN.
pub const WINGTIP_CRASH_DEPTH: f64 = 0.25;
/// Propeller tip at the bottom of its arc, body axes from the reference c.g.: 11 3/4 in (0.298 m) above the ground at rest
/// on the gear (172N handbook, 1978, figure 1-1), 5 degrees nose up, where the ground is 1.327 m under this station (the
/// force model's `HUB` is a thrust-line estimate, not this geometry), so a hard nose-first landing or a strut bottomed
/// under braking strikes it.
pub const PROP_TIP: V<Body> = v(HUB.x, 0.0, 1.327 - 0.298);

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
    /// The cockpit's switches, knobs, breakers and radios (`panel`).
    pub panel: Panel,
    pub electrical: Electrical,
    pub fuel: FuelSystem,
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
            .chain(e.plant.words())
            .chain([l.front, l.rear, l.baggage1, l.baggage2].map(f64::to_bits))
            .chain(self.systems.words())
            .chain(self.panel.words())
            .chain(self.electrical.words())
            .chain(self.fuel.words())
    }

    /// The engine's failures as its slow state reads them.
    pub fn engine_faults(&self) -> powerplant::Faults {
        let has = |s: System| self.systems.has(s);
        powerplant::Faults {
            magneto: [has(System::MagnetoLeft), has(System::MagnetoRight)],
            oil_leak: has(System::OilLeak),
            stuck_valve: has(System::StuckValve),
        }
    }

    /// What the combustion sees this tick at crankshaft speed `w` and ambient pressure `pressure`.
    pub fn condition(&self, w: f64, pressure: f64) -> engine::Condition {
        let e = &self.engine;
        powerplant::condition(
            &e.plant,
            w,
            e.oil,
            pressure,
            &self.engine_faults(),
            self.electrical.starter_supply(&self.panel),
            e.oil_pressure(w),
        )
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
            Hinge::Elevator { effect, up, down } => Hinge::Elevator { effect: effect * self.elevator_effect, up, down },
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
    /// How far nose up it stands, rad (`airframe::NOSE_REACH`): a parked aircraft starts there.
    pub rest_pitch: f64,
    /// Tabulated data: flap increments, airspeed calibration, engine.
    pub data: Data,
    /// The Earth's magnetic field (WMM2025), for the compass.
    pub magnetic: crate::wmm::Model,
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

/// The fuel each tank gives at a total demand, kg/s, and whether any selected tank can feed (`fuel::draw`: the
/// outlets, vents and the BOTH split in `sys`).
pub fn fuel_draw<T: Scalar>(selector: FuelSelector, fuel: [T; 2], demand: T, sys: &FuelSystem) -> ([T; 2], bool) {
    fuel::draw(selector, fuel, demand, sys)
}

/// The engine's slow state with the air's water as the world has it here. A world with weather sets it; a world
/// without keeps the scenario's (its `dew_point` or `humidity`, fixed at spawn), and so does the `carb_icing` training
/// condition (saturated air, wherever the aircraft flies). In a world with weather the weather's water wins over a
/// scenario's `dew_point` or `humidity` line: the column is the fuller description of the same air.
pub fn breathing(plant: &Powerplant, icing: bool, world: Option<f64>) -> Powerplant {
    match world {
        Some(moisture) if !icing => Powerplant { moisture, ..*plant },
        _ => *plant,
    }
}

fn ambient_temperature<E: Env>(env: &E, t: Time, pos: V<Inertial>) -> f64 {
    match env.atmosphere(t, pos) {
        Atmosphere::Gas { temperature, .. } => temperature,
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
            rest_pitch: a.rest_pitch,
            data,
            magnetic: crate::wmm::Model::wmm2025(),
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
        // The wing is integrated first, so the tailplane and fin meet its lift and its separated fraction.
        let mut sep_area = T::ZERO;
        let mut wing_area = T::ZERO;
        let mut slope_area = T::ZERO;
        let mut plain_area = T::ZERO;
        // What the flaps add to the wing's lift, over the free stream's dynamic pressure (`aero::FLAP_DOWNWASH`).
        let mut flap_lift = T::ZERO;
        // The wing's leading-edge thrust, and the wing's separated fraction as the airframe behind it feels it.
        let mut thrust = Wrench::ZERO;
        let mut separated = T::ZERO;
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
                // Below `SEPARATION_ONSET` the logistic tail of the stall gate is numerical noise: the gate rises from
                // zero with a continuous slope.
                separated = aero::onset(sep, aero::SEPARATION_ONSET);
                wing.lift_coefficient = cl;
                // The lag, in the wing's lift coefficient: its attached lift slope (the strips' area-weighted
                // finite-wing slope) fading as the wing separates.
                let lag = if alpha_lag == 0.0 || plain_area == 0.0 {
                    T::ZERO
                } else {
                    -(slope_area / plain_area) * (T::ONE - separated) * alpha_lag
                };
                wing.downwash_cl =
                    cl / (separated * aero::DOWNWASH_SHED + 1.0) + lag + flap_lift * (1.0 / airframe::WING_AREA) * aero::FLAP_DOWNWASH;
                if let Some(p) = params {
                    wing.downwash_cl = wing.downwash_cl * p.downwash;
                }
            }
            let q_scale = aero::shade(&flow_here, here.plane);
            let (force, moment, state, strip_lift) = here.wrench(&flow_here, u, &wing, &flap, q_scale);
            if is_wing {
                lift += strip_lift;
                let qs = (flow.qbar() * here.area).max(1.0);
                let f = here.chord_dir * (aero::smooth_max(force.dot(here.chord_dir) / qs, T::ZERO, aero::SUCTION_ROUNDING) * qs);
                thrust = thrust.plus(Wrench { force: f, moment: here.at.cross(f) });
                // The tail sits behind the inboard wing, so the separation it feels is the inboard one, not the average
                // out to the tips.
                let influence = num::exp((here.at.y / 1.8) * -0.5 * (here.at.y / 1.8));
                wing_area += here.area * influence;
                slope_area += here.section.lift_slope * here.area;
                plain_area += here.area;
                sep_area += state.separated * here.area * influence;
                flap_lift += here.section.lift_slope * here.loading * -flap.alpha0 * (T::ONE - state.separated) * here.area;
            }
            w = w.plus(Wrench { force, moment });
            states.push(state);
        }
        // What the still attached part of a stalled wing goes without (`aero::SUCTION_LOST`).
        let lost = -separated * aero::SUCTION_LOST;
        w = w.plus(Wrench { force: thrust.force * lost, moment: thrust.moment * lost });
        let (force, moment) = match params {
            None => self.fuselage.wrench(flow, separated),
            Some(p) => {
                self.fuselage.wrench_with(flow, [p.fuselage_drag, p.fuselage_side, p.fuselage_side_x, p.munk_pitch, p.munk_yaw], separated)
            }
        };
        // Opposes roll rate only. A spin's yaw rate is untouched, so pro-spin yaw can still drive the roll
        // through the strips; this stops the notch from snapping the airplane over before the yaw couples.
        // -q S b Cl(p^), p^ = p b / 2V (`aero::STALLED_ROLL_DAMPING`).
        let span = airframe::WING_SPAN;
        let half = flow.speed().max(1.0).recip() * (span * 0.5);
        let (p_hat, r_hat) = (flow.omega.x * half, flow.omega.z * half);
        let cl = p_hat * (p_hat * p_hat * aero::STALLED_ROLL_CUBIC + aero::STALLED_ROLL_DAMPING);
        let qs = -flow.qbar() * airframe::WING_AREA * separated;
        // A separated wing's lift gathers toward its windward tip (`aero::STALLED_SIDESLIP`).
        let windward = qs * span * wing.lift_coefficient * flow.velocity.y * flow.speed().max(1.0).recip() * aero::STALLED_SIDESLIP;
        // Nose down in a spin either way (`aero::ROTARY_PITCH`).
        let rotary = v(qs * span * cl + windward, qs * airframe::MEAN_CHORD * p_hat * r_hat * aero::ROTARY_PITCH, T::ZERO);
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
        let blocked = if d.systems.has(System::Induction) { INDUCTION_BLOCKAGE } else { 0.0 };
        let intake = Intake {
            pressure,
            temperature,
            qbar: flow.qbar(),
            fuel: (feeds || d.engine.fuel_in_lines > 0.0) && d.fuel.slug <= 0.0,
            failed: d.systems.has(System::Engine) || d.systems.strikes & Strike::Propeller.bit() != 0,
            ice: if blocked > 0.0 { (d.engine.ice + blocked).min(1.0) } else { d.engine.ice },
            condition: d.condition(s[ENGINE].value(), pressure.value()),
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
        let (_, feeds) = fuel_draw(u.fuel_selector, [s[FUEL_LEFT], s[FUEL_RIGHT]], T::ONE, &d.fuel);
        let still = WingState { lift_coefficient: T::ZERO, downwash_cl: T::ZERO, ground_effect: T::ZERO };
        let (aero, strips, wing, propulsion, washed) = match flow {
            None => (Wrench::ZERO, Vec::new(), still, Propulsion::none(s[ENGINE]), None),
            Some(f) => {
                let p = self.propulsion(t, m, s, u, d, &f, env, feeds);
                let jet = propeller::slipstream(p.propeller.thrust, p.propeller.torque, f.density, f.velocity.x);
                let turning = p.propeller.thrust > 0.0;
                let wash = Flow { slipstream: turning.then_some(Slipstream::behind(self.propeller.hub.lift(), jet, f.velocity)), ..f };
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
            // A hot brake fades (`systems::brake_fade`); under its onset nothing is computed.
            let brake = match brake_side(leg.braking).map(|k| self.brake_share(d, k)) {
                Some(f) if f < 1.0 => brake * T::from_f64(f),
                _ => brake,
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
        // A stopped engine's compression and friction hold the propeller until the air's torque on it beats them. Its starter,
        // geared to it, turns it through them however weak a cold or tired battery makes it.
        let net = propulsion.engine.shaft_torque() - propulsion.propeller.torque;
        let held =
            s[ENGINE] < STOPPED_SPEED && net.abs() < BREAKAWAY && !propulsion.engine.running && propulsion.engine.starter_torque <= 0.0;
        let accel = if held { -s[ENGINE] / 0.05 } else { accel };
        let (draw, _) = fuel_draw(u.fuel_selector, [s[FUEL_LEFT], s[FUEL_RIGHT]], propulsion.engine.fuel_flow, &d.fuel);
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

    /// Advance the discrete state by one tick, from the state the integration ended in (`m`) and the one it began
    /// in (`before`).
    #[allow(clippy::too_many_arguments)]
    pub fn update<E: Env>(
        &self,
        d: &Discrete,
        s: &Stores,
        u: &Controls,
        env: &E,
        t: Time,
        before: &Motion,
        m: &Motion,
        dt: f64,
    ) -> Discrete {
        self.update_with(d, s, &u.into(), u.flaps, env, t, before, m, dt)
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
        before: &Motion,
        m: &Motion,
        dt: f64,
    ) -> Discrete {
        // The sideways specific force over the tick, in g (body y, + right): the change of velocity less gravity's.
        let lateral = if dt > 0.0 {
            let accel = (m.vel - before.vel) * (1.0 / dt) - env.gravity(t, m.pos);
            m.att.inverse().apply(accel).y / crate::air::G0
        } else {
            0.0
        };
        let still = Gust::NONE;
        let flow = self.flow(t, m, &still, None, env);
        let (speed, height) = flow.map_or((0.0, 0.0), |f| (f.speed(), f.height));
        let turbulence = d.turbulence.map(|tb| tb.advance(speed, height, airframe::WING_SPAN, dt));
        // The flap motor runs toward the selected detent at a speed in proportion to the bus voltage it had last tick
        // (exactly `FLAP_RATE` at the regulated voltage); a jammed side stays; without power or its breaker it stops.
        let target = lever.degrees();
        let bus = d.electrical.bus;
        let step = if bus == electrical::REGULATED { FLAP_RATE * dt } else { FLAP_RATE * dt * (bus / electrical::REGULATED) };
        let jammed = [d.systems.has(System::FlapLeft), d.systems.has(System::FlapRight)];
        let powered = d.electrical.alive() && d.panel.on(id::CB_FLAP) && !d.systems.has(System::FlapMotor);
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
        let flap_motor = powered && (0..2).any(|i| !jammed[i] && d.flaps[i] != target);
        // Engine: fuel in the lines (a water slug empties them), the slow states (`powerplant`), the EGT probe.
        let e = &d.engine;
        let (_, feeds) = fuel_draw(u.fuel_selector, [s[FUEL_LEFT], s[FUEL_RIGHT]], 1.0, &d.fuel);
        let fuel_in_lines = if d.fuel.slug > 0.0 {
            0.0
        } else if feeds {
            FUEL_IN_LINES
        } else {
            (e.fuel_in_lines - dt).max(0.0)
        };
        // The slow states follow the engine alone: the propeller's blade elements are not needed here.
        let p = flow.map(|f| self.engine(t, m, s, u, d, &f, env, feeds).0);
        let egt_target = p.map_or(e.egt, |p| p.egt);
        let ambient = ambient_temperature(env, t, m.pos);
        let (pressure, density) = match env.atmosphere(t, m.pos) {
            Atmosphere::Gas { density, speed_of_sound, .. } => (density * speed_of_sound * speed_of_sound / crate::air::GAMMA, density),
            Atmosphere::Vacuum => (0.0, 0.0),
        };
        let air = powerplant::Ambient { pressure, temperature: ambient, density, airspeed: speed };
        let w = s[ENGINE];
        // The intake breathes the air it flies through: with weather, the column's water at this height, every tick
        // (`breathing`). A plain f64 of the position, like the wind's gradients: the same on every replay.
        let plant_in = breathing(&e.plant, e.icing, env.moisture(t, m.pos));
        let (plant, oil, ice) = powerplant::advance(
            &plant_in,
            p.as_ref(),
            u,
            (false, false),
            false,
            w,
            e.oil,
            e.ice,
            &air,
            &d.engine_faults(),
            e.oil_pressure(w),
            dt,
        );
        let egt = e.egt + (egt_target - e.egt) * (dt / EGT_TAU);
        let engine = EngineState { fuel_in_lines, ice, oil, egt, plant, ..*e };
        // The circuit, with what the flap motor and the starter ask of it.
        let mut panel = d.panel;
        let demand = electrical::Demand {
            engine: w,
            cranking: matches!(u.magnetos, crate::controls::Magnetos::Start),
            flap_motor,
            turn_gyro: d.systems.instruments.tc_spin,
            temperature: ambient,
        };
        let electrical = electrical::solve(&d.electrical, &mut panel, &demand, &self.electrical_faults(d), dt);
        // Fuel: what each tank gave this tick, the sideways force that sloshes it, the gauges.
        let fuel_flow = p.map_or(0.0, |p| p.fuel_flow);
        let (rates, _) = fuel_draw(u.fuel_selector, [s[FUEL_LEFT], s[FUEL_RIGHT]], fuel_flow, &d.fuel);
        let gauge_power =
            if panel.on(id::CB_INSTRUMENTS) && electrical.alive() { (electrical.bus / electrical::REGULATED).min(1.1) } else { 0.0 };
        let fuel = fuel::advance(
            &d.fuel,
            [s[FUEL_LEFT], s[FUEL_RIGHT]],
            rates.map(|r| r * dt),
            lateral,
            &self.fuel_faults(d),
            &fuel::Sampling::default(),
            gauge_power,
            dt,
        );
        let sensed = self.sensed(&d.systems, s, &panel, &electrical, d.engine.plant.moisture, env, t, before, m, dt);
        let systems = self.update_systems(d, s, env, t, m, dt, &sensed);
        let systems = Systems { brakes: self.brake_heat(d, s, u, env, t, m, speed, ambient, dt), ..systems };
        let autopilot = self.autopilot(&systems, &d.systems, &panel, &electrical, &sensed, env, t, m, dt);
        let systems = Systems { autopilot, ..systems };
        let (power, _) = self.radio_power(&systems, &panel, &electrical);
        let at = self.position(env, t, m, 0.0);
        let heading = instruments::true_attitude(&sensed)[2] / core::f64::consts::PI * 180.0;
        // The Sun, for the ADF's night effect, only while it points (the world knows the time with a weather record).
        let sun = if power.adf && panel.get(id::ADF_MODE) == radios::ADF_ADF { env.sun_elevation(t, m.pos) } else { None };
        let radios = radios::advance(&d.systems.radios, &panel, &power, &at, heading, sun, t.seconds(), dt);
        let systems = Systems { radios, ..systems };
        Discrete { turbulence, gusts: d.gusts.map(|g| g.advance(dt)), flaps, engine, systems, panel, electrical, fuel, ..*d }
    }

    /// The electrical faults in a discrete state's failure set.
    pub fn electrical_faults(&self, d: &Discrete) -> electrical::Faults {
        let has = |s: System| d.systems.has(s);
        electrical::Faults {
            alternator: has(System::Alternator),
            regulator: has(System::Regulator),
            battery: has(System::Battery),
            short: if has(System::ShortLandingLight) {
                Some(id::CB_LANDING_LIGHT)
            } else if has(System::ShortPitotHeat) {
                Some(id::CB_PITOT_HEAT)
            } else {
                None
            },
        }
    }

    /// The fuel system's faults in a discrete state's failure set.
    pub fn fuel_faults(&self, d: &Discrete) -> fuel::Faults {
        fuel::Faults { vent: [d.systems.has(System::VentLeft), d.systems.has(System::VentRight)] }
    }

    /// Each brake disc's temperature rise after a tick: heated by the power its friction takes out of the wheel's
    /// travel (the braked tyre's along-track force less the unbraked one's, times the wheel's ground speed), cooled
    /// toward the air faster the faster the air moves past it.
    #[allow(clippy::too_many_arguments)]
    fn brake_heat<E: Env>(
        &self,
        d: &Discrete,
        s: &Stores,
        u: &Inputs,
        env: &E,
        t: Time,
        m: &Motion,
        airspeed: f64,
        _ambient: f64,
        dt: f64,
    ) -> [f64; 2] {
        let old = d.systems.brakes;
        let pressed = u.brake_left > 0.0 || u.brake_right > 0.0;
        if !pressed && old == [0.0; 2] {
            return old;
        }
        let cg = mass::mass_props(&d.loading, [s[FUEL_LEFT], s[FUEL_RIGHT]]).1;
        let friction = d.systems.surface.friction();
        let mut power = [0.0; 2];
        for (leg_index, leg) in self.gear.iter().enumerate() {
            let Some(side) = brake_side(leg.braking) else { continue };
            let brake = if side == 0 { u.brake_left } else { u.brake_right } * self.brake_share(d, side);
            if brake <= 0.0 {
                continue;
            }
            let at = leg.at - cg;
            let k = DEFLECTION + 2 * leg_index;
            let z = [s[k], s[k + 1]];
            let (braked, _) = tyre(leg, at, &friction, env, t, m, u.yaw, brake, z);
            let (free, _) = tyre(leg, at, &friction, env, t, m, u.yaw, 0.0, z);
            let ground = env.surface(t, m.pos + m.att.apply(at)).velocity;
            let along = m.att.inverse().apply(m.vel + m.att.apply(m.omega.cross(at)) - ground).x;
            power[side] += ((braked.force.x - free.force.x) * along).abs();
        }
        let tau = systems::BRAKE_COOLING / (1.0 + airspeed / systems::BRAKE_COOLING_SPEED);
        core::array::from_fn(|k| {
            let rise = old[k] + (power[k] / systems::BRAKE_HEAT_CAPACITY - old[k] / tau) * dt;
            // Cooled to within a hundredth of a kelvin it is cold (the state's words return to zero).
            if rise < 0.01 && power[k] == 0.0 {
                0.0
            } else {
                rise.max(0.0)
            }
        })
    }

    /// The share of its friction brake `k` (0 left, 1 right) gives: its fade, or none with its fluid lost.
    fn brake_share(&self, d: &Discrete, k: usize) -> f64 {
        let lost = if k == 0 { System::BrakeLeft } else { System::BrakeRight };
        if d.systems.has(lost) {
            0.0
        } else {
            systems::brake_fade(d.systems.brakes[k])
        }
    }

    /// Where the receivers are, for `c172::avionics`.
    pub fn position<E: Env>(&self, env: &E, t: Time, m: &Motion, variation: f64) -> avionics::Position {
        let local = env.locate(t, m.pos);
        avionics::Position {
            lat: local.at.lat().degrees(),
            lon: local.at.lon().degrees(),
            altitude: local.altitude - local.geoid,
            height: -env.surface(t, m.pos).depth,
            variation: variation / core::f64::consts::PI * 180.0,
        }
    }

    /// The nav receivers as the panel tunes them, powered from the avionics bus through their breakers.
    #[allow(clippy::too_many_arguments)]
    pub fn receivers<E: Env>(
        &self,
        systems: &Systems,
        panel: &panel::Panel,
        electrical: &Electrical,
        env: &E,
        t: Time,
        m: &Motion,
        variation: f64,
    ) -> [avionics::Receiver; 2] {
        let at = self.position(env, t, m, variation);
        let bus = electrical.avionics >= electrical::DROPOUT;
        [(0, id::CB_NAV_COM_1, System::Nav1), (1, id::CB_NAV_COM_2, System::Nav2)]
            .map(|(k, cb, fault)| avionics::receiver(panel, k, bus && panel.on(cb) && !systems.has(fault), &at))
    }

    /// Which radios have power and work (the avionics bus, their breakers, their failures): the DME, the ADF and the
    /// audio panel; and the transponder.
    pub fn radio_power(&self, systems: &Systems, panel: &panel::Panel, electrical: &Electrical) -> (radios::Power, bool) {
        let bus = electrical.avionics >= electrical::DROPOUT;
        let power = radios::Power {
            dme: bus && panel.on(id::CB_DME) && !systems.has(System::Dme),
            adf: bus && panel.on(id::CB_ADF) && !systems.has(System::Adf),
            audio: bus && panel.on(id::CB_AUDIO),
        };
        (power, bus && panel.on(id::CB_TRANSPONDER) && !systems.has(System::Transponder))
    }

    /// What the DME, the ADF and the marker lamps show, and what the transponder sends.
    #[allow(clippy::too_many_arguments)]
    pub fn radios<E: Env>(
        &self,
        systems: &Systems,
        panel: &panel::Panel,
        electrical: &Electrical,
        env: &E,
        t: Time,
        m: &Motion,
    ) -> (radios::Dme, radios::Adf, radios::Transponder, radios::Audio) {
        let (power, xpdr) = self.radio_power(systems, panel, electrical);
        let encoder = !systems.has(System::Encoder);
        let at = self.position(env, t, m, 0.0);
        let nav = self.receivers(systems, panel, electrical, env, t, m, 0.0);
        (
            radios::dme(&systems.radios),
            radios::adf(&systems.radios, panel, &power, &at),
            radios::transponder(&systems.radios, panel, xpdr, encoder, systems.instruments.last_altitude),
            radios::audio(&systems.radios, panel, &power, &nav, &at),
        )
    }

    /// The autopilot after a tick, from the instruments it reads (`new` the systems after it, `old` before).
    #[allow(clippy::too_many_arguments)]
    fn autopilot<E: Env>(
        &self,
        new: &Systems,
        old: &Systems,
        panel: &panel::Panel,
        electrical: &Electrical,
        x: &instruments::Sensed,
        env: &E,
        t: Time,
        m: &Motion,
        dt: f64,
    ) -> avionics::Autopilot {
        let a = &old.autopilot;
        // A runaway trim motor drives nose down while its breaker is in and the avionics bus is live.
        let runaway = new.has(System::TrimRunaway) && panel.on(id::CB_AUTOPILOT) && electrical.avionics >= electrical::DROPOUT;
        if !panel.on(id::AUTOPILOT) && a.engaged == 0.0 && a.servo == [0.0; 2] && !runaway {
            return *a;
        }
        let a = &if runaway { avionics::Autopilot { trim: (a.trim - avionics::RUNAWAY_RATE * dt).max(-1.0), ..*a } } else { *a };
        let gauges = instruments::readout(&new.instruments, x, &self.magnetic);
        let [nav1, _] = self.receivers(new, panel, electrical, env, t, m, gauges.variation);
        let sensed = avionics::Sensed {
            powered: electrical.avionics >= electrical::DROPOUT,
            turn_gyro: !gauges.turn_flag,
            turn_rate: gauges.turn * instruments::STANDARD_RATE,
            heading: gauges.heading / core::f64::consts::PI * 180.0,
            altitude: new.instruments.last_altitude,
            last_altitude: old.instruments.last_altitude,
            ground_speed: num::sqrt(x.velocity[0] * x.velocity[0] + x.velocity[1] * x.velocity[1]),
            nav1,
        };
        avionics::advance(a, panel, &sensed, dt)
    }

    /// What the instruments sense over a tick from `before` to `m`, with the panel and circuit as they now are.
    #[allow(clippy::too_many_arguments)]
    pub fn sensed<E: Env>(
        &self,
        systems: &Systems,
        s: &Stores,
        panel: &panel::Panel,
        electrical: &Electrical,
        moisture: f64,
        env: &E,
        t: Time,
        before: &Motion,
        m: &Motion,
        dt: f64,
    ) -> instruments::Sensed {
        let local = env.locate(t, m.pos);
        let to_ned = local.ned.inverse();
        let ned = |v: V<Inertial>| {
            let n = to_ned.apply(v);
            [n.x, n.y, n.z]
        };
        let force = if dt > 0.0 { (m.vel - before.vel) * (1.0 / dt) - env.gravity(t, m.pos) } else { -env.gravity(t, m.pos) };
        let axis = |b: V<Body>| ned(m.att.apply(b));
        let (pressure, temperature, airspeed) = match env.atmosphere(t, m.pos) {
            Atmosphere::Gas { density, speed_of_sound, velocity, temperature } => {
                (density * speed_of_sound * speed_of_sound / crate::air::GAMMA, temperature, (m.vel - velocity).norm())
            }
            Atmosphere::Vacuum => (0.0, 216.65, 0.0),
        };
        instruments::Sensed {
            lat_deg: local.at.lat().degrees(),
            lon_deg: local.at.lon().degrees(),
            height: local.altitude,
            velocity: ned(m.vel - local.frame_velocity),
            specific_force: ned(force),
            body: [axis(v(1.0, 0.0, 0.0)), axis(v(0.0, 1.0, 0.0)), axis(v(0.0, 0.0, 1.0))],
            rates: [m.omega.x, m.omega.y, m.omega.z],
            rpm: s[ENGINE] * engine::RPM,
            vacuum_failed: systems.has(System::Vacuum),
            bus: electrical.bus,
            tc_breaker: panel.on(id::CB_TURN_COORDINATOR),
            pitot_heat: panel.on(id::CB_PITOT_HEAT) && panel.on(id::PITOT_HEAT) && electrical.alive(),
            temperature,
            pressure,
            moisture,
            airspeed,
            attitude_knob: panel.get(id::ATTITUDE_KNOB) as f64,
            failed: [systems.has(System::AttitudeIndicator), systems.has(System::HeadingIndicator), systems.has(System::TurnCoordinator)],
        }
    }

    /// Failures that fall due, the instruments, the battery, strikes and the touchdown record.
    #[allow(clippy::too_many_arguments)]
    fn update_systems<E: Env>(&self, d: &Discrete, s: &Stores, env: &E, t: Time, m: &Motion, dt: f64, x: &instruments::Sensed) -> Systems {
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
        // A failure set by an instructor (`fail.<name>`) arrives already in `old`: it traps on the first tick it has
        // nothing trapped (no line holds zero pressure). Repaired, the line holds nothing again.
        let trap = |sys: System, held: f64, now: f64| match (failed & sys.bit() != 0, newly(sys) || held == 0.0) {
            (true, true) => now,
            (true, false) => held,
            (false, _) => 0.0,
        };
        let static_trapped = trap(System::Static, i.static_trapped, static_true);
        let pitot_trapped = trap(System::PitotAndDrain, i.pitot_trapped, total_true);
        let gyros = instruments::advance(i, x, &self.magnetic, dt);
        let next = Systems { failed, instruments: Instruments { static_trapped, pitot_trapped, ..gyros }, ..*old };
        let (static_seen, _) = observe::indicated_pressures(&next, &d.panel, static_true, total_true);
        let altitude = crate::air::Standard::new().pressure_altitude(static_seen.max(1.0));
        let rate = if dt > 0.0 { (altitude - i.last_altitude) / dt } else { 0.0 };
        let vsi = i.vsi + (rate - i.vsi) * (dt / systems::VSI_LAG).min(1.0);
        let instruments = Instruments { static_trapped, pitot_trapped, vsi, last_altitude: altitude, ..gyros };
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
    let mut motion = initial_motion(env, anchor, how, veh.rest_height);
    if how == Spawn::Parked {
        let (sin, cos) = (num::sin(veh.rest_pitch), num::cos(veh.rest_pitch));
        let up: Rot<Body, Body> = Rot::from_axes(v(cos, 0.0, -sin), v(0.0, 1.0, 0.0), v(sin, 0.0, cos));
        motion.att = up.then(motion.att);
        motion.omega = up.inverse().apply(motion.omega);
    }
    let ambient = ambient_temperature(env, Time::EPOCH, motion.pos);
    let w = match (scenario.engine_running(), how) {
        (false, _) => 0.0,
        (true, Spawn::Parked) => START_PARKED,
        (true, Spawn::Airborne { .. }) => START_AIRBORNE,
    };
    let fuel = scenario.fuel;
    let (static_p, _) = observe::pressures(env, Time::EPOCH, &motion);
    // The weather's water where the world has weather (`breathing`, the same rule every tick after), else the scenario's.
    let moisture = match env.moisture(Time::EPOCH, motion.pos) {
        Some(r) if !scenario.carb_icing => r,
        _ => scenario.moisture(ambient, static_p),
    };
    let (oil, plant) = match scenario.engine {
        scenario::EngineStart::Running => (ambient + 0.6 * OIL_RISE, Powerplant::warm(moisture)),
        scenario::EngineStart::Cold => (ambient, Powerplant::cold(ambient, moisture)),
        scenario::EngineStart::Hot => (273.15 + 85.0, Powerplant { cht: 273.15 + 190.0, ..Powerplant::warm(moisture) }),
    };
    let plant = Powerplant { oil_quantity: scenario.oil_quarts, ..plant };
    let engine = EngineState { fuel_in_lines: FUEL_IN_LINES, ice: 0.0, oil, egt: ambient, icing: scenario.carb_icing, plant };
    let panel = if scenario.cold_and_dark { Panel::cold() } else { Panel::running() };
    let discrete = Discrete {
        turbulence: scenario.turbulence(),
        gusts: scenario.gusts(),
        flaps: [0.0; 2],
        engine,
        loading: scenario.loading,
        systems: scenario.systems(),
        panel,
        electrical: Electrical::new(scenario.battery),
        fuel: FuelSystem::new(fuel, scenario.water),
    };
    // The circuit as it stands at the start (no time passes).
    let mut panel = discrete.panel;
    let demand = electrical::Demand { engine: w, cranking: false, flap_motor: false, turn_gyro: 1.0, temperature: ambient };
    let electrical = electrical::solve(&discrete.electrical, &mut panel, &demand, &veh.electrical_faults(&discrete), 0.0);
    let discrete =
        Discrete { electrical: Electrical { alternator_switch: panel.on(id::MASTER_ALTERNATOR), ..electrical }, panel, ..discrete };
    let altitude = crate::air::Standard::new().pressure_altitude(static_p.max(1.0));
    let mut stores_now = [0.0; STORES];
    (stores_now[ENGINE], stores_now[FUEL_LEFT], stores_now[FUEL_RIGHT]) = (w, fuel[0], fuel[1]);
    let sensed = veh.sensed(
        &discrete.systems,
        &stores_now,
        &discrete.panel,
        &discrete.electrical,
        moisture,
        env,
        Time::EPOCH,
        &motion,
        &motion,
        0.0,
    );
    let gauges = instruments::at_start(&discrete.systems.instruments, &sensed, &veh.magnetic, scenario.engine_running());
    let discrete = Discrete {
        systems: Systems {
            instruments: Instruments { last_altitude: altitude, ..gauges },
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

/// What a `set` can name: a panel item (`panel::ITEMS`, by index), or a failure (index `panel::COUNT` plus the
/// failure's code: an instructor's failure, 1 to fail it, 0 to repair it), or after those a tank filled from a truck
/// (`FUELLING`: tenths of a US gallon in the tank afterwards).
pub fn settable(name: &str) -> Option<usize> {
    panel::index(name)
        .or_else(|| name.strip_prefix("fail.").and_then(System::parse).map(|s| panel::COUNT + s.code() as usize))
        .or_else(|| FUELLING.iter().position(|f| *f == name).map(|t| FIRST_TANK + t))
}

/// The left and right tanks as `set` names them. A tank only takes fuel, standing on the wheels with the propeller
/// stopped (`Session::set` looks).
const FUELLING: [&str; 2] = ["fuel.left", "fuel.right"];
const FIRST_TANK: usize = panel::COUNT + System::ALL.len();
/// How many names `set` knows.
pub const SETTABLE: usize = FIRST_TANK + FUELLING.len();

/// The tank that settable index `i` fills (0 left, 1 right), if it fills one.
pub fn tank(i: usize) -> Option<usize> {
    i.checked_sub(FIRST_TANK).filter(|t| *t < FUELLING.len())
}

/// The name of settable index `i`.
pub fn settable_name(i: usize) -> Option<String> {
    match panel::ITEMS.get(i) {
        Some(item) => Some(item.name.to_string()),
        None => match tank(i) {
            Some(t) => Some(FUELLING[t].to_string()),
            None => System::ALL.get(i - panel::COUNT).map(|s| format!("fail.{}", s.name())),
        },
    }
}

/// The pilot (or an instructor) sets item `i` to `value` between ticks: a switch, knob, breaker or radio of the panel,
/// or a failure. Buttons act and read 0 again. The primer fills as it is pulled out (if the selector gives it fuel:
/// `fuel_on`) and sprays into the intake as it is pushed in; a breaker still hot from a trip will not stay in; the
/// heading indicator's knob turns its card by the change; a sump drain takes a sample. On an error the state is
/// unchanged.
pub fn set(s: &mut State, i: usize, value: i32, fuel_on: bool) -> Result<(), panel::PanelError> {
    if let Some(t) = tank(i) {
        let (kg, held) = (value as f64 / 10.0 * mass::GALLON_KG, &mut s.body.stores[FUEL_LEFT + t]);
        if !(*held..=mass::full_tank()).contains(&kg) {
            return Err(panel::PanelError::Value);
        }
        *held = kg;
        // The cap has been off: a tank that a blocked vent had stopped feeds again until as much has been drawn.
        s.discrete.fuel.drawn[t] = 0.0;
        return Ok(());
    }
    if i >= panel::COUNT {
        let system = System::ALL.get(i - panel::COUNT).ok_or(panel::PanelError::Unknown)?;
        let y = &mut s.discrete.systems;
        match value {
            0 => y.failed &= !system.bit(),
            1 => y.failed |= system.bit(),
            _ => return Err(panel::PanelError::Value),
        }
        return Ok(());
    }
    Panel::valid(i, value)?;
    let d = &mut s.discrete;
    let old = d.panel.get(i);
    let swap = |p: &mut Panel, a: usize, b: usize| p.values.swap(a, b);
    match panel::ITEMS[i].kind {
        panel::Kind::Button => {
            if value == 1 {
                match i {
                    _ if i == id::COM1_TRANSFER => swap(&mut d.panel, id::COM1_ACTIVE, id::COM1_STANDBY),
                    _ if i == id::NAV1_TRANSFER => swap(&mut d.panel, id::NAV1_ACTIVE, id::NAV1_STANDBY),
                    _ if i == id::COM2_TRANSFER => swap(&mut d.panel, id::COM2_ACTIVE, id::COM2_STANDBY),
                    _ if i == id::NAV2_TRANSFER => swap(&mut d.panel, id::NAV2_ACTIVE, id::NAV2_STANDBY),
                    _ if i == id::SUMP_LEFT => d.fuel.water[0] = (d.fuel.water[0] - fuel::SAMPLE).max(0.0),
                    _ if i == id::SUMP_RIGHT => d.fuel.water[1] = (d.fuel.water[1] - fuel::SAMPLE).max(0.0),
                    _ if i == id::SUMP_STRAINER => d.fuel.strainer = (d.fuel.strainer - fuel::SAMPLE).max(0.0),
                    _ if i == id::TRANSPONDER_IDENT => d.systems.radios.spi = radios::SPI_TIME,
                    _ => {}
                }
            }
            return Ok(());
        }
        panel::Kind::Breaker(_) if value == 1 && old == 0 && !electrical::may_reset(&d.electrical, i) => return Ok(()),
        _ => {}
    }
    if i == id::PRIMER {
        let plant = &mut d.engine.plant;
        match (old, value) {
            (0, 1) => plant.primer = if fuel_on { powerplant::PRIMER_STROKE } else { 0.0 },
            (1, 0) => {
                plant.film += plant.primer;
                plant.primer = 0.0;
            }
            _ => {}
        }
    }
    if i == id::HEADING_KNOB {
        let turned = (value - old) as f64 * core::f64::consts::PI / 180.0;
        d.systems.instruments.dg_error += turned;
    }
    d.panel.values[i] = value;
    Ok(())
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
    // The autopilot's servos and trim join the pilot's controls (nothing changes while it has never moved them).
    let u = &s.discrete.systems.autopilot.apply(u);
    let cmd = Command { inputs: *u, discrete: s.discrete };
    let next = simkernel::step::step(&Stepped { vehicle: veh, loading: s.discrete.loading, params }, env, &s.body, &cmd, dt)
        .map_err(|StepError::Diverged { tick }| SimError::Diverged { tick })?;
    let t = Time::at(s.body.tick, dt, 1.0);
    let discrete = veh.update_with(&s.discrete, &next.stores, u, lever, env, t, &s.body.motion, &next.motion, dt.seconds());
    let cg = mass::mass_props_with(&discrete.loading, [next.stores[FUEL_LEFT], next.stores[FUEL_RIGHT]], params).1;
    Ok(State { body: next, discrete, status: judge(veh, env, t, &next.motion, cg) })
}

/// Which brake a leg has: 0 left, 1 right; `None` without one (the one-control `Brakes` heat the left's disc).
fn brake_side(b: Braking) -> Option<usize> {
    match b {
        Braking::None => None,
        Braking::Toe { side: Side::Left, .. } | Braking::Brakes(_) => Some(0),
        Braking::Toe { side: Side::Right, .. } => Some(1),
    }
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
