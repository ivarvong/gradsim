//! The Lockheed SR-71A, built from public sources: NASA flight-test reports for its aerodynamics and mass
//! properties, the declassified flight manual (T.O. SR-71A-1) for limits, fuel and procedures, and a calibrated
//! cycle for its J58 engines and inlets. README section "The SR-71A" lists every source and every number that is
//! calibrated, chosen or unverified.
//!
//! Layers: `table` (validated data, monotone interpolation) -> `aero`, `propulsion`, `fuel` (the physics, pure
//! functions of state) -> this module (the vehicle as one `Forces`, its discrete state, the step, the judge) ->
//! `observe` (what a panel can read).
pub mod aero;
pub mod controls;
pub mod fuel;
pub mod observe;
pub mod propulsion;
pub mod table;

use self::aero::{Aero, Coefficients, Flow, Surfaces};
use self::controls::{ChuteHandle, Controls, GearLever, Switch, UnstartTest};
use self::fuel::{at_station, Tanks, TANKS};
use self::propulsion::{InletCondition, Propulsion, SideOutput};
use self::table::{Table, TableError, TableFile};
use crate::air;
use crate::controls::Axis;
use crate::env::{Atmosphere, Env};
use crate::frames::{v, Body, Rot, V};
use crate::num::{self, Angle};
use crate::sim::{CrashCause, SimError, Status};
use crate::time::{Dt, Tick, Time};
use crate::vehicle::{Braking, GearLeg, Part, Steering, Tread, Tyre};
use crate::world::{initial_motion, Anchor, Spawn};
use simkernel::body::{MassProps, Motion, Wrench};
use simkernel::step::{fingerprint_with, Forces, Load, RigidBody, StepError};

pub const LIMITS_DATA: &str = include_str!("../../data/sr71/limits.txt");

/// Integrated stores: fuel in each tank (kg), each engine's power state (lever-equivalent 0..1), then each gear
/// contact's elastic deflection along and across its wheels (m; `vehicle::grip`), in `struts` order.
pub const STORES: usize = TANKS + 2 + 2 * LEGS;
pub const LEGS: usize = 3;
pub const DEFLECTION: usize = TANKS + 2;
pub type Stores = [f64; STORES];

pub const KT: f64 = 1852.0 / 3600.0;
pub const FT: f64 = 0.3048;
pub const G0: f64 = 9.806_65;

/// Engine response to the power lever: first order, time constant s. CHOSEN (the J58 spools from idle to
/// military in a few seconds; afterburner light-off is not modelled separately).
const SPOOL_TIME: f64 = 1.5;
/// Thrust line: fuselage station (in) of the thrust and of the inlet spill drag, and the nacelle butt line.
/// The butt line is an ESTIMATE from the minimum distance between the tails, 22 ft 9 in (NASA TM-104330
/// figure 3), and the fins' inboard cant: nacelle centrelines about 8.4 m apart.
const THRUST_STATION: f64 = 1000.0;
const INLET_STATION: f64 = 700.0;
const NACELLE_BL: f64 = 165.0;
/// Inlet restart timing: the restart is captured 0.5 s after the unstart (YF-12 flight record, NASA CP-001
/// pt 1, NTRS 19770011073, "the restart occurs 0.5 second after the unstart"); the spike and bypass then
/// return to schedule over the "five to eight seconds" the manual gives for roughness to clear (section III).
const RESTART_SECONDS: f64 = 0.5;
const RECOVER_SECONDS: f64 = 6.0;
/// The restart excursion of the spike, m (15 in, cited in propulsion.txt).
const SPIKE_RESTART: f64 = 0.381;
/// Above this Mach both inlets enter the restart cycle when either unstarts (the cross-tie: manual section III,
/// "Above Mach 2.3, both inlets respond due to the inlet cross-tie feature").
const CROSSTIE_MACH: f64 = 2.3;
/// An inlet can unstart only when started, i.e. supersonic inside: the manual says unstarts may be met above
/// Mach 1.3 in reduced-rpm descents. Commanded unstarts below this are ignored.
const UNSTART_MIN_MACH: f64 = 1.3;
/// Limit-triggered unstart: sideslip or angle of attack beyond these with the inlet started above Mach 2.
/// CHOSEN: the manual warns that above Mach 2.8 excessive sideslip and bank after one unstart "could cause the
/// other inlet to unstart" and limits supersonic angle of attack to 8 deg; the thresholds are a little beyond.
const UNSTART_BETA_DEG: f64 = 3.5;
const UNSTART_ALPHA_DEG: f64 = 10.0;
const UNSTART_LIMIT_MACH: f64 = 2.0;
/// Landing gear travel time (manual: "Gear retraction requires 12 to 16 seconds").
const GEAR_SECONDS: f64 = 14.0;
/// Gear-down drag increment on the reference area. ESTIMATE (no published value).
const GEAR_CA: f64 = 0.010;
/// Drag chute area times drag coefficient, m^2. CALIBRATED: the manual says chute opening gives about half a g
/// (section II, after touchdown), here at 170 KIAS and 70 000 lb.
const CHUTE_CDS: f64 = 33.2;
/// Above this the chute fails if deployed (manual section II: "chute deploy limit speed (210 KIAS)").
const CHUTE_LIMIT_KIAS: f64 = 210.0;
const CHUTE_STATION: f64 = 1250.0;
/// Lift increase in ground effect: CN times 1 + 0.25 exp(-4 h / b). ESTIMATE for a low aspect-ratio delta.
const GROUND_EFFECT: f64 = 0.25;
/// Control-surface gearing, deg per unit of stick, pedal or trim. CHOSEN within the travel limits of
/// NASA/TP-2002-210718 table 1 (inboard elevons 35 up / 20 down, rudders 20 each way).
const ELEVON_PER_STICK: f64 = 24.0;
const AILERON_PER_STICK: f64 = 14.0;
const RUDDER_PER_PEDAL: f64 = 20.0;
const ELEVON_UP: f64 = 35.0;
const ELEVON_DOWN: f64 = 20.0;
/// The factor of safety between limit and ultimate load (NASA/TP-2000-209023 p. 6: "the normal SR-71 aircraft
/// design factor of safety of 1.50").
const ULTIMATE_FACTOR: f64 = 1.5;

/// One inlet's state. Exhaustive, so every consumer says what each phase means.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum InletState {
    Started,
    /// Shock expelled; the automatic restart has opened the bypass and moved the spike forward.
    Unstarted {
        ticks: u32,
    },
    /// The other inlet unstarted and the cross-tie put this one in the restart configuration too.
    CrossTied {
        ticks: u32,
    },
    /// Restarted; spike and bypass returning to schedule.
    Recovering {
        ticks: u32,
    },
}

impl InletState {
    pub const ALL_CODES: [&'static str; 4] = ["started", "unstarted", "cross-tied", "recovering"];
    pub fn code(self) -> u32 {
        match self {
            InletState::Started => 0,
            InletState::Unstarted { .. } => 1,
            InletState::CrossTied { .. } => 2,
            InletState::Recovering { .. } => 3,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GearState {
    Down,
    Up,
    Moving { toward: GearLever, ticks: u32 },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ChuteState {
    Stowed,
    Deployed,
    Jettisoned,
    /// Deployed above its limit speed and torn away.
    Failed,
}

/// The vehicle's discrete state: advanced once per tick after the integration, never inside it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Discrete {
    pub inlets: [InletState; 2],
    pub gear: GearState,
    pub chute: ChuteState,
    /// The unstart-test control as last seen, so a held command triggers once.
    pub last_test: UnstartTest,
}

impl Discrete {
    pub fn words(&self) -> [u64; 6] {
        let inlet = |s: InletState| -> u64 {
            let t = match s {
                InletState::Started => 0,
                InletState::Unstarted { ticks } | InletState::CrossTied { ticks } | InletState::Recovering { ticks } => ticks,
            };
            (s.code() as u64) << 32 | t as u64
        };
        let gear = match self.gear {
            GearState::Down => 0,
            GearState::Up => 1,
            GearState::Moving { toward: GearLever::Up, ticks } => 2 << 32 | ticks as u64,
            GearState::Moving { toward: GearLever::Down, ticks } => 3 << 32 | ticks as u64,
        };
        let chute = match self.chute {
            ChuteState::Stowed => 0,
            ChuteState::Deployed => 1,
            ChuteState::Jettisoned => 2,
            ChuteState::Failed => 3,
        };
        let test = match self.last_test {
            UnstartTest::None => 0,
            UnstartTest::Left => 1,
            UnstartTest::Right => 2,
        };
        [inlet(self.inlets[0]), inlet(self.inlets[1]), gear, chute, test, 0x5352_3731]
    }

    /// How many of `words` are the state: the last is a constant that tells this vehicle's fingerprint from another's.
    pub const STATE_WORDS: usize = 5;

    /// The inverse of `words` over its state words, for a saved state (`fork`). `None` for anything `words` cannot
    /// produce.
    pub fn from_words(w: [u64; Discrete::STATE_WORDS]) -> Option<Discrete> {
        let inlet = |w: u64| -> Option<InletState> {
            let ticks = w as u32;
            match (w >> 32, ticks) {
                (0, 0) => Some(InletState::Started),
                (1, _) => Some(InletState::Unstarted { ticks }),
                (2, _) => Some(InletState::CrossTied { ticks }),
                (3, _) => Some(InletState::Recovering { ticks }),
                _ => None,
            }
        };
        let gear = match (w[2] >> 32, w[2] as u32) {
            (0, 0) => GearState::Down,
            (0, 1) => GearState::Up,
            (2, ticks) => GearState::Moving { toward: GearLever::Up, ticks },
            (3, ticks) => GearState::Moving { toward: GearLever::Down, ticks },
            _ => return None,
        };
        let chute = match w[3] {
            0 => ChuteState::Stowed,
            1 => ChuteState::Deployed,
            2 => ChuteState::Jettisoned,
            3 => ChuteState::Failed,
            _ => return None,
        };
        let last_test = match w[4] {
            0 => UnstartTest::None,
            1 => UnstartTest::Left,
            2 => UnstartTest::Right,
            _ => return None,
        };
        Some(Discrete { inlets: [inlet(w[0])?, inlet(w[1])?], gear, chute, last_test })
    }
}

/// What the kernel steps with: the pilot's controls and the discrete state held over the step.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Command {
    pub controls: Controls,
    pub discrete: Discrete,
}

#[derive(Clone, Debug, PartialEq)]
pub enum BuildError {
    Aero(TableError),
    Propulsion(TableError),
    Limits(TableError),
}

#[derive(Clone, Debug, PartialEq)]
pub struct Sr71 {
    pub aero: Aero,
    pub propulsion: Propulsion,
    pub vh_keas: Table,
    pub vl_keas: Table,
}

/// A strut by fuselage station, butt line and height of the wheel contact point below the c.g. waterline.
struct Strut {
    station: f64,
    bl: f64,
    down: f64,
    leg: GearLeg,
}

/// Landing gear geometry. Main gear tread 16.67 ft (T.O. SR-71A-1 section I, dimensions). Wheelbase, gear
/// stations and heights are ESTIMATES (wheelbase 37.8 ft, from memory, unverified): the mains are placed
/// aft of the 22 % MAC ground c.g. limit, and the tail point (below) is set so the tail touches at 14 deg
/// pitch on the mains, the manual's touchdown limit ("must not exceed 14 degrees to avoid scraping the tail").
/// Spring rates give about 0.25 m static compression at 140 000 lb. ESTIMATES. The mains at station 920
/// (29.6 % MAC) stand about 23 deg behind the 20 % c.g. seen from the contact patch.
///
/// Tyres (FROM MEMORY, UNVERIFIED): mains 27.5 x 7.5-16 type VII, three to a truck, at 415 psi; nose 25 x 6.75,
/// two wheels, at about 250 psi. Rated pressure is taken as the inflation pressure. Their stiffness and relaxation
/// length follow from these by NACA TN 4110 (`vehicle::Tyre`).
fn struts() -> [Strut; 3] {
    const PSI: f64 = 6_894.757;
    const INCH: f64 = 0.0254;
    let main = GearLeg {
        tread: Tread::Tyre(Tyre::type_vii(27.5 * INCH, 7.5 * INCH, 415.0 * PSI, 415.0 * PSI, 3.0)),
        at: V::ZERO,
        stiffness: 1.05e6,
        damping: 2.0e5,
        max_travel: 0.45,
        rolling_friction: 0.02,
        side_friction: 0.7,
        steering: Steering::Fixed,
        braking: Braking::Brakes(0.35),
    };
    [
        Strut {
            station: 466.0,
            bl: 0.0,
            down: 2.3,
            leg: GearLeg {
                stiffness: 4.0e5,
                damping: 7.0e4,
                steering: Steering::Steered(0.2),
                braking: Braking::None,
                tread: Tread::Tyre(Tyre::type_vii(25.0 * INCH, 6.75 * INCH, 250.0 * PSI, 250.0 * PSI, 2.0)),
                ..main
            },
        },
        Strut { station: 920.0, bl: -100.0, down: 2.3, leg: main },
        Strut { station: 920.0, bl: 100.0, down: 2.3, leg: main },
    ]
}

/// Points that must never touch the ground (station in, butt line in, height m above the c.g. waterline).
/// ESTIMATES from the general arrangement (length 107.4 ft, span 55.6 ft: T.O. SR-71A-1 section I).
pub const STRUCTURE: [(Part, f64, f64, f64); 5] = [
    (Part::Nose, 40.0, 0.0, -0.3),
    (Part::Tail, 1250.0, 0.0, -0.20),
    (Part::LeftWingtip, 1150.0, -333.6, -0.3),
    (Part::RightWingtip, 1150.0, 333.6, -0.3),
    (Part::Belly, 900.0, 0.0, -1.35),
];
/// Pilot's eye (station in, height m). ESTIMATE.
pub const EYE: (f64, f64) = (230.0, 0.9);
/// Height of the c.g. above the ground at rest on the gear, m.
pub const REST_HEIGHT: f64 = 2.05;

/// Air data at one instant, in the forms the model needs.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct AirData {
    pub density: f64,
    pub temperature: f64,
    pub pressure: f64,
    pub sound: f64,
    /// Air-relative velocity in body axes.
    pub velocity: V<Body>,
}

impl AirData {
    pub fn of<E: Env>(env: &E, t: Time, m: &Motion) -> Option<AirData> {
        match env.atmosphere(t, m.pos) {
            Atmosphere::Vacuum => None,
            Atmosphere::Gas { density, speed_of_sound, velocity, .. } => {
                let temperature = speed_of_sound * speed_of_sound / (air::GAMMA * air::R);
                Some(AirData {
                    density,
                    temperature,
                    pressure: density * air::R * temperature,
                    sound: speed_of_sound,
                    velocity: m.att.inverse().apply(m.vel - velocity),
                })
            }
        }
    }
    pub fn speed(&self) -> f64 {
        self.velocity.norm()
    }
    pub fn mach(&self) -> f64 {
        self.speed() / self.sound
    }
    pub fn qbar(&self) -> f64 {
        0.5 * self.density * self.velocity.dot(self.velocity)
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
    pub fn keas(&self) -> f64 {
        air::equivalent_airspeed(self.density, self.speed())
    }
}

/// Everything the force model computes at one instant, kept for display and tests.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Evaluation {
    pub wrench: Wrench,
    pub flow: Stores,
    pub cg_station: f64,
    pub mass: MassProps,
    pub sides: [SideOutput; 2],
    pub coefficients: Coefficients,
    pub surfaces: Surfaces,
    pub air: Option<AirData>,
    pub supply: f64,
    pub contacts: u32,
}

/// Surface deflections from the controls, deg, with each elevon held within its travel so pitch and roll share
/// the authority as the real actuators do ("combined pitch and roll application is limited by actuating
/// cylinder stroke extremes at 20 down to 35 up", manual figure 1-50).
pub fn surfaces(u: &Controls) -> Surfaces {
    let pitch = (u.pitch.get() + u.trim.get()).clamp(-1.0, 1.0);
    let elevon = -pitch * ELEVON_PER_STICK;
    let aileron = u.roll.get() * AILERON_PER_STICK;
    let left = (elevon + aileron).clamp(-ELEVON_UP, ELEVON_DOWN);
    let right = (elevon - aileron).clamp(-ELEVON_UP, ELEVON_DOWN);
    Surfaces { elevon: 0.5 * (left + right), aileron: 0.5 * (left - right), rudder: -u.yaw.get() * RUDDER_PER_PEDAL }
}

fn smooth(x: f64) -> f64 {
    let x = x.clamp(0.0, 1.0);
    x * x * (3.0 - 2.0 * x)
}

impl Sr71 {
    pub fn build() -> Result<Sr71, BuildError> {
        let aero = Aero::parse(aero::AERO_DATA).map_err(BuildError::Aero)?;
        let propulsion = Propulsion::parse(propulsion::PROPULSION_DATA).map_err(BuildError::Propulsion)?;
        let mut limits = TableFile::parse(LIMITS_DATA).map_err(BuildError::Limits)?;
        let vh_keas = limits.take("vh_keas").map_err(BuildError::Limits)?;
        let vl_keas = limits.take("vl_keas").map_err(BuildError::Limits)?;
        limits.finish().map_err(BuildError::Limits)?;
        Ok(Sr71 { aero, propulsion, vh_keas, vl_keas })
    }

    pub fn tanks(s: &Stores) -> Tanks {
        core::array::from_fn(|i| s[i])
    }

    /// Stores for a fuel load (kg per tank) with both engines at `power`.
    pub fn stores(tanks: &Tanks, power: f64) -> Stores {
        core::array::from_fn(|i| {
            if i < TANKS {
                tanks[i]
            } else if i < DEFLECTION {
                power
            } else {
                0.0
            }
        })
    }

    pub fn inlet_condition(state: InletState, restart: Switch, dt: f64) -> InletCondition {
        let base = match state {
            InletState::Started => InletCondition::STARTED,
            InletState::Unstarted { .. } => InletCondition { unstarted: 1.0, spike_forward: SPIKE_RESTART, bypass: 1.0 },
            InletState::CrossTied { .. } => InletCondition { unstarted: 0.5, spike_forward: SPIKE_RESTART, bypass: 1.0 },
            InletState::Recovering { ticks } => {
                let s = smooth(ticks as f64 * dt / RECOVER_SECONDS);
                InletCondition { unstarted: 0.5 * (1.0 - s), spike_forward: SPIKE_RESTART * (1.0 - s), bypass: 1.0 - s }
            }
        };
        match restart {
            Switch::Off => base,
            // Restart switches on: spike full forward, bypass fully open, on both inlets.
            Switch::On => {
                InletCondition { unstarted: base.unstarted.max(0.5), spike_forward: SPIKE_RESTART.max(base.spike_forward), bypass: 1.0 }
            }
        }
    }

    /// The whole force model at one instant.
    pub fn evaluate<E: Env>(&self, t: Time, m: &Motion, s: &Stores, cmd: &Command, env: &E, dt: f64) -> Evaluation {
        let u = &cmd.controls;
        let d = &cmd.discrete;
        let tanks = Self::tanks(s);
        let (cg, mass) = fuel::mass(&tanks);
        let here = |station: f64, bl: f64, up: f64| at_station(cg, station, bl, up);
        let reference = here(fuel::REFERENCE_STATION, 0.0, 0.0);
        let air = AirData::of(env, t, m);
        let surf = surfaces(u);
        let mach = air.map_or(0.0, |a| a.mach());

        // Aerodynamics about the 25 % MAC reference, moved to the c.g.
        let (aero_wrench, coefficients) = match air {
            None => (Wrench::ZERO, Coefficients { ca: 0.0, cn: 0.0, cy: 0.0, cl: 0.0, cm: 0.0, cn_yaw: 0.0 }),
            Some(a) => {
                let speed = a.speed().max(10.0);
                let flow = Flow {
                    mach,
                    alpha_deg: Angle::from_radians(a.alpha()).degrees(),
                    beta_deg: Angle::from_radians(a.beta()).degrees(),
                    p_hat: m.omega.x * aero::SPAN / (2.0 * speed),
                    q_hat: m.omega.y * aero::CHORD / (2.0 * speed),
                    r_hat: m.omega.z * aero::SPAN / (2.0 * speed),
                };
                let mut c = self.aero.coefficients(&flow, &surf);
                let height = -env.surface(t, m.pos + m.att.apply(reference)).depth;
                if height > 0.0 {
                    c.cn *= 1.0 + GROUND_EFFECT * num::exp(-4.0 * height / aero::SPAN);
                }
                let gear_drag = match d.gear {
                    GearState::Up => 0.0,
                    GearState::Down | GearState::Moving { .. } => GEAR_CA,
                };
                c.ca += gear_drag;
                let qs = a.qbar() * aero::S;
                let force: V<Body> = v(-c.ca * qs, c.cy * qs, -c.cn * qs);
                let moment: V<Body> = v(c.cl * qs * aero::SPAN, c.cm * qs * aero::CHORD, c.cn_yaw * qs * aero::SPAN);
                (Wrench { force, moment: moment + reference.cross(force) }, c)
            }
        };

        // Drag chute, pulling against the air-relative velocity at the tail.
        let chute = match (d.chute, air) {
            (ChuteState::Deployed, Some(a)) => match a.velocity.unit() {
                Some(dir) => Wrench::at(here(CHUTE_STATION, 0.0, 0.0), dir * (-a.qbar() * CHUTE_CDS)),
                None => Wrench::ZERO,
            },
            (ChuteState::Deployed | ChuteState::Stowed | ChuteState::Jettisoned | ChuteState::Failed, _) => Wrench::ZERO,
        };

        // Propulsion, per side, with the fuel the tanks can supply.
        let (ambient_t, ambient_p) = air.map_or((216.65, 0.0), |a| (a.temperature, a.pressure));
        let cg_percent = fuel::percent_mac(cg);
        let (_, supply) = fuel::draw(&tanks, 1.0, cg_percent, fuel::target_cg(mach));
        let sides: [SideOutput; 2] = core::array::from_fn(|i| {
            let inlet = Self::inlet_condition(d.inlets[i], u.restart, dt);
            self.propulsion.side(mach, ambient_t, ambient_p.max(1.0), s[TANKS + i], supply, &inlet)
        });
        let demand = sides[0].fuel + sides[1].fuel;
        let (tank_rates, _) = fuel::draw(&tanks, demand / supply.max(1e-9), cg_percent, fuel::target_cg(mach));
        let qs = air.map_or(0.0, |a| a.qbar() * aero::S);
        let propulsion = (0..2).fold(Wrench::ZERO, |acc, i| {
            let side = if i == 0 { -1.0 } else { 1.0 };
            let inlet = Self::inlet_condition(d.inlets[i], u.restart, dt);
            let thrust = Wrench::at(here(THRUST_STATION, side * NACELLE_BL, 0.0), v(sides[i].thrust, 0.0, 0.0));
            let spill =
                Wrench::at(here(INLET_STATION, side * NACELLE_BL, 0.0), v(-propulsion::UNSTART_SPILL_CA * inlet.unstarted * qs, 0.0, 0.0));
            acc.plus(thrust).plus(spill)
        });

        // Landing gear: struts in contact only when down and locked.
        let mut grip_rates = [0.0; 2 * LEGS];
        let (gear, contacts) = match d.gear {
            GearState::Down => struts().iter().enumerate().fold((Wrench::ZERO, 0), |(acc, n), (k, st)| {
                let leg = GearLeg { at: here(st.station, st.bl, -st.down), ..st.leg };
                let touching = leg.compression(env, t, m) > 0.0;
                let z = [s[DEFLECTION + 2 * k], s[DEFLECTION + 2 * k + 1]];
                let (wrench, rates) = leg.contact(env, t, m, u.yaw.get(), u.brake.get(), z);
                (grip_rates[2 * k], grip_rates[2 * k + 1]) = (rates[0], rates[1]);
                (acc.plus(wrench), n + touching as u32)
            }),
            // Off the ground and stowed, a deflection left from the last contact lets go.
            GearState::Up | GearState::Moving { .. } => {
                for (k, rate) in grip_rates.iter_mut().enumerate() {
                    *rate = -s[DEFLECTION + k] / crate::vehicle::GRIP_TAU;
                }
                (Wrench::ZERO, 0)
            }
        };

        let spool: [f64; 2] = core::array::from_fn(|i| (u.power[i].get() - s[TANKS + i]) / SPOOL_TIME);
        let flow: Stores = core::array::from_fn(|i| {
            if i < TANKS {
                tank_rates[i]
            } else if i < DEFLECTION {
                spool[i - TANKS]
            } else {
                grip_rates[i - DEFLECTION]
            }
        });
        Evaluation {
            wrench: aero_wrench.plus(chute).plus(propulsion).plus(gear),
            flow,
            cg_station: cg,
            mass,
            sides,
            coefficients,
            surfaces: surf,
            air,
            supply,
            contacts,
        }
    }

    /// Advance the discrete state by one tick, from the state the integration ended in.
    pub fn update<E: Env>(&self, d: &Discrete, u: &Controls, env: &E, t: Time, m: &Motion, dt: f64) -> Discrete {
        let ticks = |seconds: f64| (seconds / dt).round() as u32;
        let air = AirData::of(env, t, m);
        let mach = air.map_or(0.0, |a| a.mach());
        // Inlets: timers, then commanded and limit-triggered unstarts, then the cross-tie.
        let mut inlets = d.inlets.map(|s| match s {
            InletState::Started => InletState::Started,
            InletState::Unstarted { ticks: n } if n + 1 >= ticks(RESTART_SECONDS) => InletState::Recovering { ticks: 0 },
            InletState::Unstarted { ticks: n } => InletState::Unstarted { ticks: n + 1 },
            InletState::CrossTied { ticks: n } if n + 1 >= ticks(RESTART_SECONDS) => InletState::Recovering { ticks: 0 },
            InletState::CrossTied { ticks: n } => InletState::CrossTied { ticks: n + 1 },
            InletState::Recovering { ticks: n } if n + 1 >= ticks(RECOVER_SECONDS) => InletState::Started,
            InletState::Recovering { ticks: n } => InletState::Recovering { ticks: n + 1 },
        });
        let commanded = match (u.unstart, d.last_test) {
            (UnstartTest::Left, UnstartTest::None | UnstartTest::Right) => [true, false],
            (UnstartTest::Right, UnstartTest::None | UnstartTest::Left) => [false, true],
            (UnstartTest::None, _) | (UnstartTest::Left, UnstartTest::Left) | (UnstartTest::Right, UnstartTest::Right) => [false, false],
        };
        let exceeded = air.is_some_and(|a| {
            mach > UNSTART_LIMIT_MACH
                && (Angle::from_radians(a.beta()).degrees().abs() > UNSTART_BETA_DEG
                    || Angle::from_radians(a.alpha()).degrees() > UNSTART_ALPHA_DEG)
        });
        let mut fresh = [false; 2];
        for i in 0..2 {
            let started = matches!(inlets[i], InletState::Started);
            if started && mach > UNSTART_MIN_MACH && (commanded[i] || exceeded) {
                inlets[i] = InletState::Unstarted { ticks: 0 };
                fresh[i] = true;
            }
        }
        if mach > CROSSTIE_MACH {
            for i in 0..2 {
                if fresh[1 - i] && matches!(inlets[i], InletState::Started | InletState::Recovering { .. }) && !fresh[i] {
                    inlets[i] = InletState::CrossTied { ticks: 0 };
                }
            }
        }
        let gear = match (d.gear, u.gear) {
            (GearState::Down, GearLever::Down) | (GearState::Up, GearLever::Up) => d.gear,
            (GearState::Down, GearLever::Up) | (GearState::Up, GearLever::Down) => GearState::Moving { toward: u.gear, ticks: 0 },
            (GearState::Moving { toward, ticks: n }, lever) if lever == toward => {
                if n + 1 >= ticks(GEAR_SECONDS) {
                    match toward {
                        GearLever::Up => GearState::Up,
                        GearLever::Down => GearState::Down,
                    }
                } else {
                    GearState::Moving { toward, ticks: n + 1 }
                }
            }
            // Lever reversed mid-travel: reverse, taking as long as it has travelled.
            (GearState::Moving { ticks: n, .. }, lever) => {
                GearState::Moving { toward: lever, ticks: ticks(GEAR_SECONDS).saturating_sub(n) }
            }
        };
        let kias = air.map_or(0.0, |a| calibrated_airspeed(a.pressure, a.mach()) / KT);
        let chute = match (d.chute, u.chute) {
            (ChuteState::Stowed, ChuteHandle::Deploy) if kias > CHUTE_LIMIT_KIAS => ChuteState::Failed,
            (ChuteState::Stowed, ChuteHandle::Deploy) => ChuteState::Deployed,
            (ChuteState::Stowed | ChuteState::Deployed, ChuteHandle::Jettison) => ChuteState::Jettisoned,
            (state, _) => state,
        };
        Discrete { inlets, gear, chute, last_test: u.unstart }
    }
}

/// Calibrated airspeed from static pressure and Mach: the pitot pressure a probe sees (normal shock when
/// supersonic) converted with the sea-level calibration of an airspeed indicator.
pub fn calibrated_airspeed(pressure: f64, mach: f64) -> f64 {
    let qc = pressure * (air::pitot_pressure_ratio(mach) - 1.0);
    if qc.partial_cmp(&0.0) != Some(core::cmp::Ordering::Greater) {
        return 0.0;
    }
    air::a0() * num::sqrt(5.0 * (num::pow(qc / air::P0 + 1.0, 2.0 / 7.0) - 1.0))
}

/// A fixed `dt` is part of the vehicle's force model only through the inlet timers; the kernel sees this.
pub struct Stepped<'a> {
    pub vehicle: &'a Sr71,
    pub dt: f64,
}

impl Forces for Stepped<'_> {
    type Controls = Command;
    type Stores = Stores;
    fn mass(&self, s: &Stores) -> MassProps {
        fuel::mass(&Sr71::tanks(s)).1
    }
    fn load<E: Env>(&self, t: Time, m: &Motion, s: &Stores, cmd: &Command, env: &E) -> Load<Stores> {
        let e = self.vehicle.evaluate(t, m, s, cmd, env, self.dt);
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

/// A fuel load by tank, kg. `parse` takes the per-tank values a log or host gives and refuses what does not fit.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct FuelLoad(Tanks);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FuelError {
    /// Negative, non-finite or above the tank's capacity.
    Tank { index: usize },
}

impl FuelLoad {
    pub fn parse(kg: [f64; TANKS]) -> Result<FuelLoad, FuelError> {
        let cap = fuel::full();
        match (0..TANKS).find(|&i| !(kg[i].is_finite() && kg[i] >= 0.0 && kg[i] <= cap[i] * 1.000_001)) {
            Some(index) => Err(FuelError::Tank { index }),
            None => Ok(FuelLoad(kg)),
        }
    }
    pub fn full() -> FuelLoad {
        FuelLoad(fuel::full())
    }
    /// `total_kg` distributed over the tanks in proportion to their capacities.
    pub fn proportional(total_kg: f64) -> Result<FuelLoad, FuelError> {
        let cap = fuel::full();
        let f = (total_kg / fuel::total(&cap)).clamp(0.0, 1.0);
        FuelLoad::parse(cap.map(|c| c * f))
    }
    pub fn tanks(&self) -> Tanks {
        self.0
    }
}

/// The state at tick zero: parked (idle power, gear down) or airborne (gear up, engines at the given power).
pub fn spawn<E: Env>(env: &E, anchor: &Anchor, how: Spawn, load: &FuelLoad, power: f64) -> State {
    let motion = initial_motion(env, anchor, how, REST_HEIGHT);
    let tanks = load.tanks();
    let (gear, power) = match how {
        Spawn::Parked => (GearState::Down, 0.0),
        Spawn::Airborne { .. } => (GearState::Up, power.clamp(0.0, 1.0)),
    };
    let stores = Sr71::stores(&tanks, power);
    State {
        body: RigidBody { tick: Tick(0), motion, stores, mass: fuel::mass(&tanks).1 },
        discrete: Discrete { inlets: [InletState::Started; 2], gear, chute: ChuteState::Stowed, last_test: UnstartTest::None },
        status: Status::Flying,
    }
}

/// An airborne start trimmed for straight and level flight: pitched to the angle of attack at which the forces hold
/// the weight, with the pitch trim that zeroes the pitching moment (wings level, velocity and power kept), so the
/// flight begins near equilibrium instead of in a bunt that seeds a phugoid. Returns the state and the controls with
/// that trim (to the wire's thousandths). Parked states, and solutions that do not improve on the start, are returned
/// unchanged. Newton's method on (pitch, trim) with a fixed number of steps: deterministic.
pub fn trimmed<E: Env>(veh: &Sr71, env: &E, s: &State, u: &Controls) -> (State, Controls) {
    if matches!(s.discrete.gear, GearState::Down) {
        return (*s, *u);
    }
    let t = Time::EPOCH;
    let with_trim = |trim: f64| {
        let mut c = *u;
        c.trim = Axis::parse("trim", (trim.clamp(-1.0, 1.0) * 1000.0).round() as i32).unwrap_or(u.trim);
        c
    };
    let pitched = |theta: f64| {
        let mut out = *s;
        let (c, sn) = (num::cos(theta), num::sin(theta));
        let r: Rot<Body, Body> = Rot::from_axes(v(c, 0.0, -sn), v(0.0, 1.0, 0.0), v(sn, 0.0, c));
        out.body.motion.att = r.then(s.body.motion.att);
        out
    };
    // Vertical acceleration (m/s^2) and pitch acceleration (rad/s^2) with the trim as the wire would carry it.
    let residual = |theta: f64, trim: f64| -> [f64; 2] {
        let p = pitched(theta);
        let m = &p.body.motion;
        let e = veh.evaluate(t, m, &p.body.stores, &Command { controls: with_trim(trim), discrete: p.discrete }, env, 0.0);
        let vertical = match m.pos.unit() {
            Some(up) => m.att.apply(e.wrench.force).dot(up) / e.mass.mass + env.gravity(t, m.pos).dot(up),
            None => 0.0,
        };
        [vertical, e.mass.inertia.angular_acceleration(e.wrench.moment, m.omega).y]
    };
    let size = |r: [f64; 2]| r[0].abs() + 10.0 * r[1].abs();
    let start = residual(0.0, u.trim.get());
    let mut x = [0.0, u.trim.get()];
    for _ in 0..8 {
        let r = residual(x[0], x[1]);
        // The trim step spans several of the wire's thousandths, so the difference sees the quantised trim move.
        let (h0, h1) = (1e-3, 4e-3);
        let a = residual(x[0] + h0, x[1]);
        let b = residual(x[0], x[1] + h1);
        let j = [[(a[0] - r[0]) / h0, (b[0] - r[0]) / h1], [(a[1] - r[1]) / h0, (b[1] - r[1]) / h1]];
        let det = j[0][0] * j[1][1] - j[0][1] * j[1][0];
        if !det.is_finite() || det == 0.0 {
            break;
        }
        let d0 = (-r[0] * j[1][1] + r[1] * j[0][1]) / det;
        let d1 = (-r[1] * j[0][0] + r[0] * j[1][0]) / det;
        x = [(x[0] + d0.clamp(-0.05, 0.05)).clamp(-0.05, 0.25), (x[1] + d1.clamp(-0.2, 0.2)).clamp(-1.0, 1.0)];
    }
    // The wire carries trim in thousandths: quantise it, then re-solve the pitch alone for the lift.
    let controls = with_trim(x[1]);
    let lift = |theta: f64| residual(theta, controls.trim.get())[0];
    let (mut a, mut b) = (x[0] - 0.002, x[0]);
    let (mut fa, mut fb) = (lift(a), lift(b));
    for _ in 0..4 {
        if fb == fa {
            break;
        }
        let c = (b - fb * (b - a) / (fb - fa)).clamp(-0.05, 0.25);
        (a, fa) = (b, fb);
        b = c;
        fb = lift(b);
    }
    let end = residual(b, controls.trim.get());
    if end[0].is_finite() && end[1].is_finite() && size(end) < size(start) {
        (pitched(b), controls)
    } else {
        (*s, *u)
    }
}

/// The limit load factor (positive) for the conditions, from the manual's rule of thumb (section V, "Load
/// factor limits"): Mach 2.0 or less 2.5 g up to 124 000 lb and 2.0 g above; Mach 2.0 to 2.6, 2.0 g;
/// Mach 2.6 to 3.2, 1.5 g.
pub fn limit_load_factor(mach: f64, weight_lb: f64) -> f64 {
    if mach > 2.6 {
        1.5
    } else if mach > 2.0 || weight_lb > 124_000.0 {
        2.0
    } else {
        2.5
    }
}

fn judge<E: Env>(e: &Evaluation, d: &Discrete, env: &E, t: Time, m: &Motion) -> Status {
    let struck = STRUCTURE
        .iter()
        .filter(|(part, ..)| match (part, d.gear) {
            // With the gear down the belly is held clear by it; its contact is the struts'.
            (Part::Belly, GearState::Down) => false,
            (Part::Belly, GearState::Up | GearState::Moving { .. }) => true,
            (Part::Nose | Part::Tail | Part::LeftWingtip | Part::RightWingtip | Part::Roof, _) => true,
        })
        .find(|(_, station, bl, up)| env.surface(t, m.pos + m.att.apply(at_station(e.cg_station, *station, *bl, *up))).depth > 0.0)
        .map(|(part, ..)| CrashCause::Struck(*part));
    let collapsed = match d.gear {
        GearState::Down => struts().iter().any(|st| {
            let leg = GearLeg { at: at_station(e.cg_station, st.station, st.bl, -st.down), ..st.leg };
            leg.compression(env, t, m) > leg.max_travel
        }),
        GearState::Up | GearState::Moving { .. } => false,
    }
    .then_some(CrashCause::GearCollapse);
    let mach = e.air.map_or(0.0, |a| a.mach());
    let n = -e.wrench.force.z / (e.mass.mass * G0);
    let weight_lb = e.mass.mass / fuel::LB;
    let overstress = (n > ULTIMATE_FACTOR * limit_load_factor(mach, weight_lb)).then_some(CrashCause::Overstress);
    match struck.or(collapsed).or(overstress) {
        Some(cause) => Status::Crashed(cause),
        None => Status::Flying,
    }
}

/// Advance one tick: integrate, then advance the discrete state and judge. A crashed vehicle stays put.
pub fn step<E: Env>(veh: &Sr71, env: &E, s: &State, u: &Controls, dt: Dt) -> Result<State, SimError> {
    match s.status {
        Status::Crashed(_) => return Ok(State { body: RigidBody { tick: s.body.tick.next(), ..s.body }, ..*s }),
        Status::Flying => {}
    }
    let cmd = Command { controls: *u, discrete: s.discrete };
    let forces = Stepped { vehicle: veh, dt: dt.seconds() };
    let next =
        simkernel::step::step(&forces, env, &s.body, &cmd, dt).map_err(|StepError::Diverged { tick }| SimError::Diverged { tick })?;
    let t = Time::at(s.body.tick, dt, 1.0);
    let discrete = veh.update(&s.discrete, u, env, t, &next.motion, dt.seconds());
    let e = veh.evaluate(t, &next.motion, &next.stores, &Command { controls: *u, discrete }, env, dt.seconds());
    let status = judge(&e, &discrete, env, t, &next.motion);
    Ok(State { body: next, discrete, status })
}

/// The kernel's fingerprint continued over the discrete state: equal fingerprints mean bit-identical flights.
pub fn fingerprint(s: &State) -> u64 {
    fingerprint_with(&s.body, s.discrete.words().into_iter())
}
