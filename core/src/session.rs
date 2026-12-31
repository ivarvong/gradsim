//! One vehicle, one world, one clock. The only stateful object in the crate,
//! and it changes only by calling the pure step of the vehicle it holds.
use crate::c172::scenario::Scenario;
use crate::c172::{self, C172};
use crate::controls::{ControlError, Controls};
use crate::earth::Earth;
use crate::env::Geodetic;
use crate::num::Angle;
use crate::sim::SimError;
use crate::snapshot::{observe, observe_sr71, Provenance, Snapshot};
use crate::sr71::{self, FuelLoad, Sr71};
use crate::terrain::Terrain;
use crate::time::{Dt, Tick, TimeError};
use crate::world::{Anchor, Spawn};

pub const TICK_HZ: u32 = 120;

/// Which vehicle, by its log and wire name. Exhaustive: a new vehicle is a compile-time tour of every host seam.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    C172,
    Sr71,
}

impl Kind {
    pub const ALL: [Kind; 2] = [Kind::C172, Kind::Sr71];
    pub fn name(self) -> &'static str {
        match self {
            Kind::C172 => "c172",
            Kind::Sr71 => "sr71",
        }
    }
    pub fn parse(name: &str) -> Option<Kind> {
        Kind::ALL.into_iter().find(|k| k.name() == name)
    }
    pub fn code(self) -> u32 {
        Kind::ALL.iter().position(|k| *k == self).map_or(0, |i| i as u32)
    }
    /// The controls on the wire, in order.
    pub const fn controls(self) -> &'static [&'static str] {
        match self {
            Kind::C172 => &crate::controls::NAMES,
            Kind::Sr71 => &sr71::controls::NAMES,
        }
    }
}

/// How an SR-71 starts: its fuel by tank and, when airborne, its engines' power (lever-equivalent 0..1).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Sr71Start {
    pub fuel: FuelLoad,
    pub power: f64,
}

#[derive(Clone, Debug, PartialEq)]
pub enum SessionError {
    Timestep(TimeError),
    /// The SR-71's data files did not parse (a build defect; the tests catch it).
    Data(sr71::BuildError),
    /// The C172's data files did not parse (a build defect; the tests catch it).
    C172Data(c172::data::DataError),
    /// The start stands on ground that is not loaded (`country`).
    GroundWanted(crate::country::Cell),
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum AdvanceError {
    /// Wire controls of the wrong count or out of range for this vehicle.
    Controls(ControlError),
    WrongCount {
        expected: usize,
        got: usize,
    },
    Sim(SimError),
}

/// Why a `set` was refused.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SetError {
    /// No such item.
    Unknown,
    /// Out of its range or spacing.
    Value,
    /// This vehicle has no such panel.
    Vehicle,
    /// A tank is filled standing on the wheels, whole, with the propeller stopped.
    NotStanding,
}

// One session per process: the variants' sizes do not matter.
#[allow(clippy::large_enum_variant)]
#[derive(Clone, Debug)]
enum Craft {
    C172 { vehicle: Box<C172>, state: c172::State, controls: Controls },
    Sr71 { vehicle: Box<Sr71>, state: sr71::State, controls: sr71::controls::Controls },
}

#[derive(Clone)]
pub struct Session {
    craft: Craft,
    env: Earth,
    anchor: Anchor,
    dt: Dt,
    provenance: Provenance,
    /// Hash of the scenario's directives (`fork::scenario_hash`), for checking a saved state against this session.
    scenario: u64,
    /// The core build a saved state must match (`fork::core_build` until the host names its own).
    build: u64,
    /// How the scenario's `trim` went at the start, if it asked for one (C172).
    trim: Option<Result<c172::trim::Trimmed, c172::trim::TrimError>>,
}

impl Session {
    /// Put a C172 into a world with the given terrain, on the ground (or above it) at `at`.
    /// The C172 flies in the 1976 standard atmosphere referenced to mean sea level (`AirModel::Msl`).
    pub fn new(
        terrain: Terrain,
        at: Geodetic,
        heading: Angle,
        how: Spawn,
        hz: u32,
        provenance: Provenance,
    ) -> Result<Session, SessionError> {
        Session::c172(terrain, at, heading, how, &Scenario::default(), hz, provenance)
    }

    /// Put a C172 into a world with the given terrain and scenario (weather, and later loading and failures).
    pub fn c172(
        terrain: Terrain,
        at: Geodetic,
        heading: Angle,
        how: Spawn,
        scenario: &Scenario,
        hz: u32,
        provenance: Provenance,
    ) -> Result<Session, SessionError> {
        let dt = Dt::from_hz(hz).map_err(SessionError::Timestep)?;
        if let Terrain::Country(c) = &terrain {
            c.forget_wanted();
        }
        let vehicle = C172::build().map_err(SessionError::C172Data)?;
        let env = Earth::over(terrain).on_day(scenario.day).with_wind(scenario.wind.clone());
        // The day's real air when the scenario gives it (`wx` directives), centred on the flight's start.
        let env = match crate::atmos::scenario::weather_of(scenario).and_then(|spec| spec.build(at).ok().map(|w| (spec.terrain, w))) {
            Some((true, weather)) => {
                let weather = weather.with_terrain(&env.terrain);
                env.with_weather(weather)
            }
            Some((false, weather)) => env.with_weather(weather),
            None => env,
        };
        let anchor = Anchor::on_ground(&env, at, heading);
        let spawned = c172::spawn(&vehicle, &env, &anchor, how, scenario);
        // An airborne start the scenario trims begins in steady flight, the session holding the controls that keep it.
        let (state, controls, trim) = c172::trim::at_spawn(&vehicle, &env, spawned, how, scenario, dt);
        if let Some(cell) = env.terrain.missing() {
            return Err(SessionError::GroundWanted(cell));
        }
        let craft = Craft::C172 { vehicle: Box::new(vehicle), state, controls };
        Ok(Session {
            craft,
            env,
            anchor,
            dt,
            provenance,
            scenario: crate::fork::scenario_hash(&scenario.text),
            build: crate::fork::core_build(),
            trim,
        })
    }

    /// Put an SR-71A into a world with the 1976 standard atmosphere.
    pub fn sr71(
        terrain: Terrain,
        at: Geodetic,
        heading: Angle,
        how: Spawn,
        start: Sr71Start,
        hz: u32,
        provenance: Provenance,
    ) -> Result<Session, SessionError> {
        let dt = Dt::from_hz(hz).map_err(SessionError::Timestep)?;
        if let Terrain::Country(c) = &terrain {
            c.forget_wanted();
        }
        let vehicle = Sr71::build().map_err(SessionError::Data)?;
        let env = Earth::level(0.0).with_us1976();
        let env = Earth { terrain, ..env };
        let anchor = Anchor::on_ground(&env, at, heading);
        let mut controls = sr71::controls::Controls::PARKED;
        if let Spawn::Airborne { .. } = how {
            controls.gear = sr71::controls::GearLever::Up;
            // The levers where the engines are spooled, so the trim is solved with that thrust.
            let lever = crate::controls::Lever::parse("power", (start.power.clamp(0.0, 1.0) * 1000.0).round() as i32);
            controls.power = [lever.unwrap_or(crate::controls::Lever::OFF); 2];
        }
        // Airborne starts trimmed: pitch for the lift, and the trim the session's controls (and snapshot) carry.
        let (state, controls) = sr71::trimmed(&vehicle, &env, &sr71::spawn(&env, &anchor, how, &start.fuel, start.power), &controls);
        if let Some(cell) = env.terrain.missing() {
            return Err(SessionError::GroundWanted(cell));
        }
        let craft = Craft::Sr71 { vehicle: Box::new(vehicle), state, controls };
        Ok(Session { craft, env, anchor, dt, provenance, scenario: 0, build: crate::fork::core_build(), trim: None })
    }

    pub fn kind(&self) -> Kind {
        match self.craft {
            Craft::C172 { .. } => Kind::C172,
            Craft::Sr71 { .. } => Kind::Sr71,
        }
    }

    /// Advance a C172 `ticks` steps holding one set of controls. On error the session keeps its last good state.
    pub fn advance(&mut self, controls: &Controls, ticks: u64) -> Result<(), SimError> {
        match &mut self.craft {
            Craft::C172 { vehicle, state, controls: held } => {
                *held = *controls;
                for _ in 0..ticks {
                    let next = c172::step(vehicle, &self.env, state, controls, self.dt);
                    if let Some(cell) = self.env.terrain.missing() {
                        return Err(SimError::GroundWanted { tick: state.tick(), cell });
                    }
                    *state = next?;
                }
                Ok(())
            }
            Craft::Sr71 { .. } => Ok(()),
        }
    }

    /// Set a C172's panel item or failure `i` (`c172::settable`) to `value`, now, between ticks. A host records it as a
    /// log's `set` line at the current tick, so a replay sets it at the same point.
    pub fn set(&mut self, i: usize, value: i32) -> Result<(), SetError> {
        if c172::tank(i).is_some() && !self.stands() {
            return Err(SetError::NotStanding);
        }
        match &mut self.craft {
            Craft::C172 { state, controls, .. } => {
                let fuel_on = !matches!(controls.fuel_selector, crate::controls::FuelSelector::Off);
                c172::set(state, i, value, fuel_on).map_err(|e| match e {
                    c172::panel::PanelError::Unknown => SetError::Unknown,
                    c172::panel::PanelError::Value => SetError::Value,
                })
            }
            Craft::Sr71 { .. } => Err(SetError::Vehicle),
        }
    }

    /// On the wheels, whole, not moving, the propeller stopped: a fuel truck can come.
    fn stands(&self) -> bool {
        let s = self.snapshot();
        s.contacts > 0
            && s.status == crate::sim::Status::Flying
            && s.ground_speed < 0.3
            && self.c172_state().is_some_and(|s| s.body.stores[0].abs() < 0.5)
    }

    /// The C172's panel, when this session flies one.
    pub fn panel(&self) -> Option<&c172::panel::Panel> {
        self.c172_state().map(|s| &s.discrete.panel)
    }

    /// Advance an SR-71 `ticks` steps holding one set of controls.
    pub fn advance_sr71(&mut self, controls: &sr71::controls::Controls, ticks: u64) -> Result<(), SimError> {
        match &mut self.craft {
            Craft::Sr71 { vehicle, state, controls: held } => {
                *held = *controls;
                for _ in 0..ticks {
                    let next = sr71::step(vehicle, &self.env, state, controls, self.dt);
                    if let Some(cell) = self.env.terrain.missing() {
                        return Err(SimError::GroundWanted { tick: state.tick(), cell });
                    }
                    *state = next?;
                }
                Ok(())
            }
            Craft::C172 { .. } => Ok(()),
        }
    }

    /// Advance with controls as wire integers in this vehicle's order.
    pub fn advance_wire(&mut self, wire: &[i32], ticks: u64) -> Result<(), AdvanceError> {
        match self.kind() {
            Kind::C172 => {
                let n = crate::controls::COUNT;
                let raw: [i32; crate::controls::COUNT] =
                    wire.try_into().map_err(|_| AdvanceError::WrongCount { expected: n, got: wire.len() })?;
                let u = Controls::parse(raw).map_err(AdvanceError::Controls)?;
                self.advance(&u, ticks).map_err(AdvanceError::Sim)
            }
            Kind::Sr71 => {
                let n = sr71::controls::COUNT;
                let raw: [i32; sr71::controls::COUNT] =
                    wire.try_into().map_err(|_| AdvanceError::WrongCount { expected: n, got: wire.len() })?;
                let u = sr71::controls::Controls::parse(raw).map_err(AdvanceError::Controls)?;
                self.advance_sr71(&u, ticks).map_err(AdvanceError::Sim)
            }
        }
    }

    pub fn tick(&self) -> Tick {
        match &self.craft {
            Craft::C172 { state, .. } => state.tick(),
            Craft::Sr71 { state, .. } => state.tick(),
        }
    }

    /// Equal fingerprints mean bit-identical flights.
    pub fn fingerprint(&self) -> u64 {
        match &self.craft {
            Craft::C172 { state, .. } => c172::fingerprint(state),
            Craft::Sr71 { state, .. } => sr71::fingerprint(state),
        }
    }

    /// The C172's state, when this session flies one.
    pub fn c172_state(&self) -> Option<&c172::State> {
        match &self.craft {
            Craft::C172 { state, .. } => Some(state),
            Craft::Sr71 { .. } => None,
        }
    }

    /// The C172, its world, its state and the controls it holds, for the library's trim and linearisation
    /// (`c172::trim`, `c172::linear`), when this session flies one.
    pub fn c172_parts(&self) -> Option<(&C172, &Earth, &c172::State, &Controls)> {
        match &self.craft {
            Craft::C172 { vehicle, state, controls } => Some((vehicle, &self.env, state, controls)),
            Craft::Sr71 { .. } => None,
        }
    }

    /// The ground flown over.
    pub fn terrain(&self) -> &Terrain {
        &self.env.terrain
    }

    pub fn dt(&self) -> Dt {
        self.dt
    }

    /// Where the flight was spawned and on what heading: the frame the snapshot's runway terms are in.
    pub fn anchor(&self) -> &Anchor {
        &self.anchor
    }

    /// The controls the session holds, on the wire, in this vehicle's order.
    pub fn held(&self) -> Vec<i32> {
        match &self.craft {
            Craft::C172 { controls, .. } => controls.wire().to_vec(),
            Craft::Sr71 { controls, .. } => controls.wire().to_vec(),
        }
    }

    /// How the start's trim went, when the scenario asked for one.
    pub fn trim(&self) -> Option<&Result<c172::trim::Trimmed, c172::trim::TrimError>> {
        self.trim.as_ref()
    }

    pub fn sr71_state(&self) -> Option<&sr71::State> {
        match &self.craft {
            Craft::Sr71 { state, .. } => Some(state),
            Craft::C172 { .. } => None,
        }
    }

    /// Name the build of the core this session runs on. A saved state carries it and restores only where it matches.
    /// The WebAssembly host names the binary's own hash (`sim_build`); a native host may name its executable.
    pub fn set_build(&mut self, build: u64) {
        self.build = build;
    }

    pub fn build(&self) -> u64 {
        self.build
    }

    fn context(&self) -> crate::fork::Context {
        crate::fork::Context {
            vehicle: self.kind().code() as u64,
            hz: (1.0 / self.dt.seconds()).round() as u64,
            scenario: self.scenario,
            anchor: [
                self.anchor.at.lat().radians().to_bits(),
                self.anchor.at.lon().radians().to_bits(),
                self.anchor.heading.radians().to_bits(),
            ],
            build: self.build,
            terrain: self.env.terrain.identity(),
        }
    }

    /// The whole state as a blob (`fork`), to start another session from.
    pub fn save(&self) -> Vec<u8> {
        let cx = self.context();
        crate::fork::to_bytes(&match &self.craft {
            Craft::C172 { state, controls, .. } => crate::fork::save_c172(&cx, state, controls),
            Craft::Sr71 { state, controls, .. } => crate::fork::save_sr71(&cx, state, controls),
        })
    }

    /// Put the aircraft where a saved state had it, moving as it moved: position, velocity, attitude and body rates.
    /// The tick comes with them (the position is inertial). Everything else (engine, systems, fuel, weather) stays
    /// this session's own, so this is a new flight from the old one's kinematics, not a continuation. The state may be from another build, terrain,
    /// scenario or start; it must be the same vehicle. On error the session is unchanged.
    ///
    /// The tyres start unstrained (their deflections zero), as at a spawn: the saved ones belong to another model
    /// and are not read. Standing on level ground that is the settled state; on a slope or in a crosswind they take
    /// up their load within a few hundredths of a second, with no stored energy to release.
    pub fn adopt_motion(&mut self, blob: &[u8]) -> Result<(), crate::fork::ForkError> {
        let words = crate::fork::from_bytes(blob)?;
        let (tick, motion) = crate::fork::motion_of(self.kind().code() as u64, &words)?;
        match &mut self.craft {
            Craft::C172 { state, .. } => {
                (state.body.tick, state.body.motion) = (tick, motion);
                state.body.stores[crate::c172::DEFLECTION..].fill(0.0);
            }
            Craft::Sr71 { state, .. } => {
                (state.body.tick, state.body.motion) = (tick, motion);
                state.body.stores[crate::sr71::DEFLECTION..].fill(0.0);
            }
        }
        Ok(())
    }

    /// Continue from a saved state: this session must fly the same vehicle on the same core build and terrain, and
    /// have been built with the same scenario, anchor and tick rate. On error the session is unchanged.
    pub fn restore(&mut self, blob: &[u8]) -> Result<(), crate::fork::ForkError> {
        let cx = self.context();
        let words = crate::fork::from_bytes(blob)?;
        match &mut self.craft {
            Craft::C172 { state, controls, .. } => {
                let (s, u) = crate::fork::load_c172(&cx, &words)?;
                (*state, *controls) = (s, u);
            }
            Craft::Sr71 { state, controls, .. } => {
                let (s, u) = crate::fork::load_sr71(&cx, &words)?;
                (*state, *controls) = (s, u);
            }
        }
        Ok(())
    }

    pub fn snapshot(&self) -> Snapshot {
        match &self.craft {
            Craft::C172 { vehicle, state, controls } => {
                observe(vehicle, &self.env, &self.anchor, self.dt, state, controls, self.provenance)
            }
            Craft::Sr71 { vehicle, state, controls } => {
                observe_sr71(vehicle, &self.env, &self.anchor, self.dt, state, controls, self.provenance)
            }
        }
    }
}
