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
pub mod linear;
pub mod mass;
pub mod observe;
pub mod propeller;
pub mod scenario;
pub mod systems;
pub mod trim;
pub mod turbulence;

use self::aero::{Flow, Fuselage, Plane, Side, Slipstream, Strip, StripState, WingState, WingWake};
use self::data::{Data, DataError, FlapIncrement};
use self::engine::{EngineOutput, Intake};
use self::mass::Loading;
use self::propeller::Propeller;
use self::systems::{Instruments, Strike, System, Systems, Touchdown, Trigger, Wheel};
use self::turbulence::{Gust, Gusts, Turbulence};
use crate::controls::{Controls, FuelSelector, Inputs};
use crate::env::{Atmosphere, Env};
use crate::frames::{v, Body, Inertial, V};
use crate::num;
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
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Command {
    pub inputs: Inputs,
    pub discrete: Discrete,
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
pub struct Propulsion {
    pub engine: EngineOutput,
    pub propeller: propeller::Output,
    /// Crankshaft speed, rad/s.
    pub speed: f64,
    /// The separate moments, body axes, N m: torque reaction, P-factor (the disc's uneven loading about the hub),
    /// gyroscopic.
    pub torque_reaction: V<Body>,
    pub p_factor: V<Body>,
    pub gyroscopic: V<Body>,
}

impl Propulsion {
    fn none(speed: f64) -> Propulsion {
        Propulsion {
            engine: EngineOutput {
                gas_torque: 0.0,
                friction_torque: 0.0,
                starter_torque: 0.0,
                manifold_pressure: 0.0,
                fuel_flow: 0.0,
                phi: 0.0,
                running: false,
                brake_power: 0.0,
                egt: 0.0,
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
pub struct Evaluation {
    pub wrench: Wrench,
    pub flow: Stores,
    pub mass: MassProps,
    /// Centre of mass offset from the reference one, body axes, m.
    pub cg: V<Body>,
    /// Gear contact points touching the ground.
    pub contacts: u32,
    /// The air as the airframe met it, or `None` in vacuum.
    pub air: Option<Flow>,
    /// Each strip's angle of attack and margin to its stall, in `strips` order.
    pub strips: Vec<StripState>,
    /// The wing's lift coefficient and ground-effect factor at its root.
    pub wing: WingState,
    pub propulsion: Propulsion,
    /// Fuel the tanks can feed through the selector now.
    pub fuel_feeds: bool,
}

/// The fuel each tank gives at a total demand, kg/s, and whether any selected tank can feed.
pub fn fuel_draw(selector: FuelSelector, fuel: [f64; 2], demand: f64) -> ([f64; 2], bool) {
    let has = |i: usize| fuel[i] > mass::unusable();
    match (selector, has(0), has(1)) {
        (FuelSelector::Off, _, _) => ([0.0; 2], false),
        (FuelSelector::Left, true, _) => ([demand, 0.0], true),
        (FuelSelector::Right, _, true) => ([0.0, demand], true),
        (FuelSelector::Both, true, true) => ([0.5 * demand, 0.5 * demand], true),
        (FuelSelector::Both, true, false) => ([demand, 0.0], true),
        (FuelSelector::Both, false, true) => ([0.0, demand], true),
        (FuelSelector::Left, false, _) | (FuelSelector::Right, _, false) | (FuelSelector::Both, false, false) => ([0.0; 2], false),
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
    pub fn flow<E: Env>(&self, t: Time, m: &Motion, gust: &Gust, gusts: Option<&Gusts>, env: &E) -> Option<Flow> {
        let Atmosphere::Gas { density, velocity: air, .. } = env.atmosphere(t, m.pos) else {
            return None;
        };
        let down = env.surface(t, m.pos);
        let up_i: V<Inertial> = down.normal;
        let to_body = m.att.inverse();
        // The steady wind's change with height, by difference over one metre (zero when the wind is calm).
        let (w0, w1) = (env.wind(t, m.pos), env.wind(t, m.pos + up_i));
        let shear = if w0 == V::ZERO && w1 == V::ZERO { V::ZERO } else { to_body.apply(w1 - w0) };
        let gusting = gust.linear != [0.0; 3] || gusts.is_some_and(|g| g.speed() != 0.0);
        let gust_air: V<Inertial> = if gusting {
            let local = env.locate(t, m.pos);
            let nose = local.ned.inverse().apply(m.att.apply(v(1.0, 0.0, 0.0)));
            let heading = num::atan2(nose.y, nose.x);
            let (s, c) = (num::sin(heading), num::cos(heading));
            let [u, vv, w] = gust.linear;
            let discrete = gusts.map_or(0.0, |g| g.speed());
            let toward = gusts.map_or([0.0, 0.0], |g| g.toward);
            local.ned.apply(v(u * c - vv * s + discrete * toward[0], u * s + vv * c + discrete * toward[1], w))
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
            gust_gradient: gust.gradient,
            height: -down.depth,
            slipstream: None,
        })
    }

    /// The aerodynamic wrench of the airframe alone (lifting strips and fuselage) in a given flow, with the flaps at
    /// `flaps` degrees (left, right), about the centre of mass `cg` (offset from the reference one). The wing's
    /// strips come first, so the tail meets the downwash of the wing's lift.
    pub fn airframe_wrench_about(
        &self,
        flow: &Flow,
        u: impl Into<Inputs>,
        flaps: [f64; 2],
        cg: V<Body>,
    ) -> (Wrench, Vec<StripState>, WingState) {
        let u = &u.into();
        let sigma_wing = self.strips.iter().find(|s| matches!(s.plane, Plane::Wing { .. })).map_or(0.0, |s| s.sigma(flow));
        let increments = [self.data.flaps.at(flaps[0]), self.data.flaps.at(flaps[1])];
        let mut wing = WingState { lift_coefficient: 0.0, downwash_cl: 0.0, ground_effect: sigma_wing };
        let mut lift = 0.0;
        let mut states = Vec::with_capacity(self.strips.len());
        let mut w = Wrench::ZERO;
        let moved = cg != V::ZERO;
        let local = |strip: &Strip| if moved { Strip { at: strip.at - cg, ..*strip } } else { *strip };
        let flow_here = Flow { slipstream: flow.slipstream.map(|ss| Slipstream { hub: ss.hub - cg, ..ss }), ..*flow };
        // The wing is integrated first. Its separated fraction, trailing edge and lift close the wake before any
        // tail strip is evaluated, so the tailplane and fin meet the stalled wing.
        let mut te_sum = V::ZERO;
        let mut te_area = 0.0;
        let mut chord_sum = 0.0;
        let mut sep_area = 0.0;
        let mut wing_area = 0.0;
        let mut wake = WingWake::CLEAR;
        let mut wing_closed = false;
        for strip in &self.strips {
            let flap = match strip.flap {
                None => FlapIncrement::NONE,
                Some(Side::Left) => increments[0],
                Some(Side::Right) => increments[1],
            };
            let here = local(strip);
            let is_wing = matches!(strip.plane, Plane::Wing { .. });
            if !is_wing && !wing_closed {
                wing_closed = true;
                let qs = flow.qbar() * airframe::WING_AREA;
                let cl = if qs > 1.0 { lift / qs } else { 0.0 };
                let sep = if wing_area > 0.0 { sep_area / wing_area } else { 0.0 };
                // Below this the logistic tail of the stall gate is numerical noise. Gating it keeps an unstalled
                // flight bit-for-bit (no wake, downwash from the real lift).
                let sep_eff = if sep < 1.0e-3 { 0.0 } else { sep };
                wing.lift_coefficient = cl;
                // The stalled wake keeps turning the flow at the tail, so the downwash does not follow the
                // collapsed lift all the way. A deflected flap's extra downwash is bound to the flap and does
                // collapse with the flapped section: retention falls as the flaps come down, which is the
                // flaps-down nose drop.
                let flap = 0.5 * (flaps[0] + flaps[1]) / 30.0;
                let retain = aero::DOWNWASH_RETAINED * (1.0 - 0.75 * flap.clamp(0.0, 1.0));
                let held = if sep_eff == 0.0 { cl } else { cl / (1.0 - retain * sep_eff).max(0.12) };
                let per_cl = self.strips.iter().find_map(|s| match s.wash {
                    aero::Wash::BehindWing { per_cl } => Some(per_cl),
                    _ => None,
                });
                let cap = per_cl.map_or(held, |p| if p > 0.0 { aero::DOWNWASH_CAP / p } else { held });
                wing.downwash_cl = if sep_eff == 0.0 { cl } else { held.min(cap) };
                wake = WingWake {
                    te: if te_area > 0.0 { te_sum * (1.0 / te_area) } else { V::ZERO },
                    velocity: flow.velocity,
                    separated: sep_eff,
                    chord: if te_area > 0.0 { chord_sum / te_area } else { 1.5 },
                };
            }
            let q_scale = if is_wing { 1.0 } else { wake.on_strip(&flow_here, &here) };
            let (force, moment, state, strip_lift) = here.wrench(&flow_here, u, &wing, &flap, q_scale);
            if is_wing {
                lift += strip_lift;
                // The tail sits behind the inboard wing, so the wake it meets is the inboard separation,
                // not the average out to the tips (the tips stall later and their wake misses the tail).
                let influence = num::exp(-0.5 * (here.at.y / 1.8) * (here.at.y / 1.8));
                wing_area += here.area * influence;
                sep_area += state.separated * here.area * influence;
                let te = here.at - here.chord_dir * (0.75 * here.chord);
                te_sum = te_sum + te * here.area;
                te_area += here.area;
                chord_sum += here.chord * here.area;
            }
            w = w.plus(Wrench { force, moment });
            states.push(state);
        }
        let (force, moment) = self.fuselage.wrench(flow);
        let forebody = self.fuselage.forebody(flow, wake.separated);
        // Opposes roll rate only. A spin's yaw rate is untouched, so pro-spin yaw can still drive the roll
        // through the strips; this stops the notch from snapping the airplane over before the yaw couples.
        let rotary = v(-flow.qbar() * aero::STALLED_ROLL_DAMPING * wake.separated * flow.omega.x, 0.0, 0.0);
        (w.plus(Wrench { force, moment: moment + forebody + rotary }), states, wing)
    }

    /// The airframe's aerodynamics about the reference centre of mass, no slipstream.
    pub fn airframe_wrench(&self, flow: &Flow, u: impl Into<Inputs>, flaps: [f64; 2]) -> (Wrench, Vec<StripState>, WingState) {
        self.airframe_wrench_about(flow, u, flaps, V::ZERO)
    }

    /// The engine at one instant, and the speed of sound of the air it breathes (which the propeller needs too).
    #[allow(clippy::too_many_arguments)]
    pub fn engine<E: Env>(
        &self,
        t: Time,
        m: &Motion,
        s: &Stores,
        u: &Inputs,
        d: &Discrete,
        flow: &Flow,
        env: &E,
        feeds: bool,
    ) -> (EngineOutput, f64) {
        let (pressure, temperature, sound) = match env.atmosphere(t, m.pos) {
            Atmosphere::Gas { density, speed_of_sound, .. } => {
                let temp = speed_of_sound * speed_of_sound / (crate::air::GAMMA * crate::air::R);
                (density * crate::air::R * temp, temp, speed_of_sound)
            }
            Atmosphere::Vacuum => (0.0, 216.65, 295.0),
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
    pub fn propulsion<E: Env>(
        &self,
        t: Time,
        m: &Motion,
        s: &Stores,
        u: &Inputs,
        d: &Discrete,
        flow: &Flow,
        env: &E,
        feeds: bool,
    ) -> Propulsion {
        let w = s[ENGINE];
        let (engine, sound) = self.engine(t, m, s, u, d, flow, env, feeds);
        let hub_air = flow.velocity + flow.omega.cross(self.propeller.hub);
        let prop = self.propeller.evaluate(w, flow.density, sound, hub_air);
        let shaft = engine.shaft_torque();
        Propulsion {
            engine,
            propeller: prop,
            speed: w,
            torque_reaction: v(-shaft, 0.0, 0.0),
            p_factor: prop.moment,
            gyroscopic: -(flow.omega.cross(v(engine::ROTOR_INERTIA * w, 0.0, 0.0))),
        }
    }

    /// The whole force model at one instant.
    pub fn evaluate<E: Env>(&self, t: Time, m: &Motion, s: &Stores, cmd: &Command, env: &E) -> Evaluation {
        let u = &cmd.inputs;
        let d = &cmd.discrete;
        let (mass, cg) = mass::mass_props(&d.loading, [s[FUEL_LEFT], s[FUEL_RIGHT]]);
        let gust = d.turbulence.map_or(Gust::NONE, |t| t.gust);
        let flow = self.flow(t, m, &gust, d.gusts.as_ref(), env);
        let (_, feeds) = fuel_draw(u.fuel_selector, [s[FUEL_LEFT], s[FUEL_RIGHT]], 1.0);
        let still = WingState { lift_coefficient: 0.0, downwash_cl: 0.0, ground_effect: 0.0 };
        let (aero, strips, wing, propulsion) = match flow {
            None => (Wrench::ZERO, Vec::new(), still, Propulsion::none(s[ENGINE])),
            Some(f) => {
                let p = self.propulsion(t, m, s, u, d, &f, env, feeds);
                let (increase, radius, swirl) = propeller::slipstream(p.propeller.thrust, p.propeller.torque, f.density, f.velocity.x);
                let turning = p.propeller.thrust > 0.0;
                let wash = Flow { slipstream: turning.then_some(Slipstream { hub: self.propeller.hub, increase, radius, swirl }), ..f };
                let (a, strips, wing) = self.airframe_wrench_about(&wash, u, d.flaps, cg);
                (a, strips, wing, p)
            }
        };
        let hub = self.propeller.hub - cg;
        let prop_force = v(propulsion.propeller.thrust, propulsion.propeller.normal.y, propulsion.propeller.normal.z);
        let thrust = Wrench {
            force: prop_force,
            moment: hub.cross(prop_force) + propulsion.p_factor + propulsion.torque_reaction + propulsion.gyroscopic,
        };
        let mut gear = Wrench::ZERO;
        let mut contacts = 0;
        let mut rates_out = [0.0; STORES];
        let friction = d.systems.surface.friction();
        for (leg_index, leg) in self.gear.iter().enumerate() {
            let brake = match leg.braking {
                Braking::None => 0.0,
                Braking::Toe { side: Side::Left, .. } => u.brake_left,
                Braking::Toe { side: Side::Right, .. } => u.brake_right,
                Braking::Brakes(_) => 0.5 * (u.brake_left + u.brake_right),
            };
            let at = GearLeg { at: leg.at - cg, ..*leg };
            let k = DEFLECTION + 2 * leg_index;
            let (wrench, rates) = tyre(&at, &friction, env, t, m, u.yaw, brake, [s[k], s[k + 1]]);
            gear = gear.plus(wrench);
            (rates_out[k], rates_out[k + 1]) = (rates[0], rates[1]);
            contacts += (at.compression(env, t, m) > 0.0) as u32;
        }
        // Stores: the rotor's torque balance, the tanks feeding the engine.
        let accel = (propulsion.engine.shaft_torque() - propulsion.propeller.torque) / engine::ROTOR_INERTIA;
        let accel = if s[ENGINE] <= 0.0 && accel < 0.0 { 0.0 } else { accel };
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
        let still = Gust::NONE;
        let flow = self.flow(t, m, &still, None, env);
        let (speed, height) = flow.map_or((0.0, 0.0), |f| (f.speed(), f.height));
        let turbulence = d.turbulence.map(|tb| tb.advance(speed, height, airframe::WING_SPAN, dt));
        // The flap motor runs toward the selected detent; a jammed side stays.
        let target = u.flaps.degrees();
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
        let p = flow.map(|f| self.engine(t, m, s, &u.into(), d, &f, env, feeds).0);
        let (running, power, egt_target) = p.map_or((false, 0.0, e.egt), |p| (p.running, p.brake_power, p.egt));
        // Ice grows in the icing condition with the heat off and part throttle; heat melts it (rates CHOSEN to give a
        // gradual rpm loss over a few minutes, the documented symptom: PHAK FAA-H-8083-25C ch. 7, carburetor icing).
        let heat = u.carb_heat.get();
        let grows = e.icing && running && heat < 0.5 && u.throttle.get() < 0.9;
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

/// The kernel's view of the C172: its forces under a command.
pub struct Stepped<'a> {
    pub vehicle: &'a C172,
    pub loading: Loading,
}

impl Forces for Stepped<'_> {
    type Controls = Command;
    type Stores = Stores;
    fn mass(&self, s: &Stores) -> MassProps {
        mass::mass_props(&self.loading, [s[FUEL_LEFT], s[FUEL_RIGHT]]).0
    }
    fn load<E: Env>(&self, t: Time, m: &Motion, s: &Stores, cmd: &Command, env: &E) -> Load<Stores> {
        let e = self.vehicle.evaluate(t, m, s, cmd, env);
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
    match s.status {
        Status::Crashed(_) => return Ok(State { body: RigidBody { tick: s.body.tick.next(), ..s.body }, ..*s }),
        Status::Flying => {}
    }
    let cmd = Command { inputs: u.into(), discrete: s.discrete };
    let next = simkernel::step::step(&Stepped { vehicle: veh, loading: s.discrete.loading }, env, &s.body, &cmd, dt)
        .map_err(|StepError::Diverged { tick }| SimError::Diverged { tick })?;
    let t = Time::at(s.body.tick, dt, 1.0);
    let discrete = veh.update(&s.discrete, &next.stores, u, env, t, &next.motion, dt.seconds());
    let cg = mass::mass_props(&discrete.loading, [next.stores[FUEL_LEFT], next.stores[FUEL_RIGHT]]).1;
    Ok(State { body: next, discrete, status: judge(veh, env, t, &next.motion, cg) })
}

/// One tyre on the ground: the strut's spring and damper; rolling resistance and toe-brake friction from the runway
/// surface; and the tread's grip with its elastic state `z` (`vehicle::grip`: static holding, the side force of a
/// yawed rolling tyre by Smiley and Horne, NACA TN 4110 eqs. 33, 48, 64, 79 and 83, from the tyre's size and
/// pressure). The nosewheel is steered through its bungee and casters past the bungee's limit. The tail skid keeps
/// its own friction. Returns the wrench and the rates of `z`.
#[allow(clippy::too_many_arguments)]
fn tyre<E: Env>(
    leg: &GearLeg,
    surface: &systems::Friction,
    env: &E,
    t: Time,
    m: &Motion,
    yaw: f64,
    brake: f64,
    z: Deflection,
) -> (Wrench, [f64; 2]) {
    let probe = env.surface(t, m.pos + m.att.apply(leg.at));
    let (k0, _) = leg.springs(0.0);
    if probe.depth <= 0.0 {
        return (Wrench::ZERO, grip(k0, None, 0.0, 0.0, 0.0, z, 0.0, 0.0).1);
    }
    let n = probe.normal;
    let slip = m.vel + m.att.apply(m.omega.cross(leg.at)) - probe.velocity;
    let closing = slip.dot(n);
    let load = (leg.stiffness * probe.depth - leg.damping * closing).max(0.0);
    let (steer, side_cap, wheel) = match leg.steering {
        Steering::Fixed => (0.0, f64::INFINITY, matches!(leg.tread, Tread::Tyre(_))),
        Steering::Steered(max) => (yaw * max, NOSE_BUNGEE, true),
    };
    let (rolling, mu_side, mu_brake) = match (wheel, leg.braking) {
        (false, _) => (leg.rolling_friction, leg.side_friction, 0.0),
        (true, Braking::None) => (surface.rolling, surface.side, 0.0),
        (true, Braking::Brakes(_) | Braking::Toe { .. }) => (surface.rolling, surface.side, surface.braking * brake),
    };
    let heading = m.att.apply(v(num::cos(steer), num::sin(steer), 0.0));
    let (friction, rates) = match (heading - n * heading.dot(n)).unit() {
        None => (V::ZERO, grip(k0, None, 0.0, 0.0, 0.0, z, 0.0, 0.0).1),
        Some(fwd) => {
            let side = n.cross(fwd);
            let tangent = slip - n * closing;
            let (k, relaxation) = leg.springs(load);
            let (f, rates) = grip(k, relaxation, load, (rolling + mu_brake) * load, mu_side * load, z, tangent.dot(fwd), tangent.dot(side));
            // The bungee's limit on the nosewheel; the mains have none.
            let across = if side_cap.is_finite() { f[1].clamp(-side_cap * load, side_cap * load) } else { f[1] };
            (fwd * f[0] + side * across, rates)
        }
    };
    (Wrench::at(leg.at, m.att.inverse().apply(n * load + friction)), rates)
}

/// The kernel's fingerprint continued over the discrete state: equal fingerprints mean bit-identical flights.
pub fn fingerprint(s: &State) -> u64 {
    fingerprint_with(&s.body, s.discrete.words())
}
