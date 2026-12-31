//! Trajectories: a flight written out as rows of numbers, for training data and analysis.
//!
//! A flight log (`log`) is an action log: start conditions, control changes, one sealed fingerprint. This module
//! turns a flight into a table instead: one row every `stride` ticks, each row the tick, the integrated state, the
//! observation (every field of `snapshot::WIRE`) and the action (the controls on the wire). It also flies flights
//! with no human in them: a seeded pilot (`Pilot`) and a seeded draw of start and scenario (`randomize`).
//!
//! Everything here is pure: no files, no clock, no threads, no platform random source. All randomness is SplitMix64
//! (`c172::turbulence::Rng`) from an explicit seed, and every transcendental goes through `num`, so the same seed
//! gives the same bytes on every target. `bin/simrun.rs` is the host: files, threads, timing.
//!
//! Row convention (the usual observation-then-action pairing): the row at tick `t` holds the state at `t`, the
//! observation at `t` as the pilot saw it (so the fields that depend on the held controls, `specific_force_*`,
//! `trim` and `throttle`, reflect the controls held coming into `t`), and the action applied from `t` on.
use crate::c172::linear::{self, Linear};
use crate::c172::observe::{category, Category};
use crate::c172::scenario::Scenario;
use crate::c172::trim::{TrimError, Trimmed};
use crate::c172::turbulence::Rng;
use crate::c172::{self, mass};
use crate::controls::{self, Controls, Inputs, SCALE};
use crate::env::Geodetic;
use crate::log::{Flight, Log, ReplayError, TerrainRef, Verdict};
use crate::num::{self, Angle};
use crate::session::{AdvanceError, Kind, Session, SessionError, Sr71Start, TICK_HZ};
use crate::sim::Status;
use crate::snapshot::{self, Provenance, Snapshot, WIRE};
use crate::sr71::{self, FuelLoad};
use crate::terrain::{Terrain, Tile};
use crate::time::Time;
use crate::weather::KT;
use crate::world::Spawn;

pub const FORMAT: &str = "gradsim-trajectory-2";
/// The reference world of the headless tests: level ground at First Flight Airport.
pub const DEFAULT_PLACE: (f64, f64, f64) = (36.013_615, -75.672_877_6, 3.54);

/// One column of a row: its name, which part of the row it belongs to, its unit and the frame it is expressed in.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Column {
    pub name: String,
    pub group: &'static str,
    pub unit: &'static str,
    pub frame: &'static str,
}

/// The tyres' elastic deflections follow the engine and the tanks: along and across each wheel, in gear order.
const C172_STORES: [(&str, &str); c172::STORES] = [
    ("engine_speed", "rad/s"),
    ("fuel_left", "kg"),
    ("fuel_right", "kg"),
    ("tyre_nose_along", "m"),
    ("tyre_nose_across", "m"),
    ("tyre_left_along", "m"),
    ("tyre_left_across", "m"),
    ("tyre_right_along", "m"),
    ("tyre_right_across", "m"),
    ("tail_skid_along", "m"),
    ("tail_skid_across", "m"),
];
const SR71_STORES: [(&str, &str); sr71::STORES] = [
    ("fuel_1a", "kg"),
    ("fuel_1", "kg"),
    ("fuel_2", "kg"),
    ("fuel_3", "kg"),
    ("fuel_4", "kg"),
    ("fuel_5", "kg"),
    ("fuel_6a", "kg"),
    ("fuel_6b", "kg"),
    ("power_left", "fraction"),
    ("power_right", "fraction"),
    ("tyre_nose_along", "m"),
    ("tyre_nose_across", "m"),
    ("tyre_left_along", "m"),
    ("tyre_left_across", "m"),
    ("tyre_right_along", "m"),
    ("tyre_right_across", "m"),
];

/// The unit and frame of an observation field (`snapshot::WIRE`). Angles are radians and everything else SI unless
/// the unit says otherwise; `code` and `bitmask` fields are small integers whose labels are in the manifest's schema.
pub fn describe(field: &str) -> (&'static str, &'static str) {
    const NED: &str = "local north-east-down at the aircraft";
    const ANCHOR: &str = "north-east-down at the session's anchor (the spawn point on the ground)";
    const BODY: &str = "body (x forward, y right, z down)";
    match field {
        "tick" => ("tick", ""),
        "provenance" | "status" | "vehicle" | "inlet_left" | "inlet_right" | "gear" | "chute" | "category" | "touchdown_wheel" => {
            ("code", "")
        }
        "limits" | "c172_limits" | "failed_systems" | "strikes" | "strike_parts" => ("bitmask", ""),
        "contacts" => ("count", ""),
        "lat" | "lon" => ("rad", "WGS-84 geodetic"),
        "altitude" => ("m", "above the WGS-84 ellipsoid"),
        "altitude_msl" => ("m", "above the geoid (mean sea level)"),
        "agl" => ("m", "above the ground under the centre of mass"),
        "north" | "east" | "eye_north" | "eye_east" | "eye_down" => ("m", ANCHOR),
        "roll" | "pitch" | "attitude_pitch" | "attitude_roll" | "touchdown_pitch" | "touchdown_roll" => ("rad", NED),
        "heading" | "heading_indicator" | "ground_track" => ("rad", "clockwise from true north, 0..2 pi"),
        "indicated_airspeed" | "true_airspeed" | "equivalent_airspeed" | "calibrated_airspeed" => ("m/s", "relative to the air"),
        "ground_speed" | "touchdown_ground_speed" => ("m/s", "relative to the ground"),
        "vertical_speed" | "vsi" => ("m/s", "up positive"),
        "touchdown_sink_rate" => ("m/s", "down positive"),
        "alpha" | "beta" | "touchdown_crab" => ("rad", ""),
        "static_pressure" | "impact_pressure" | "static_indicated" | "altimeter_setting" | "manifold_pressure" | "oil_pressure"
        | "cip_left" | "cip_right" => ("Pa", ""),
        "roll_rate" | "pitch_rate" | "yaw_rate" => ("rad/s", "body, relative to inertial space"),
        "specific_force_x" | "specific_force_y" | "specific_force_z" => ("m/s^2", BODY),
        "trim" | "throttle" | "power_left" | "power_right" | "buffet" | "carb_ice" | "gyro_spin" | "bypass_left" | "bypass_right"
        | "share_inlet" | "share_engine" | "share_nozzle" | "cg_mac" => ("fraction", ""),
        "view_w" | "view_x" | "view_y" | "view_z" => ("quaternion", "rotation from body to the anchor's north-east-down"),
        "fingerprint_hi" | "fingerprint_lo" => ("u32", "half of the state's 64-bit fingerprint"),
        "mach" => ("1", ""),
        "load_factor" => ("g", "along body -z"),
        "total_temperature" | "outside_air_temperature" | "egt" | "oil_temperature" | "cit_left" | "cit_right" => ("K", ""),
        "fuel_total" | "fuel_1a" | "fuel_1" | "fuel_2" | "fuel_3" | "fuel_4" | "fuel_5" | "fuel_6a" | "fuel_6b" | "fuel_left"
        | "fuel_right" | "fuel_gauge_left" | "fuel_gauge_right" | "mass" => ("kg", ""),
        "fuel_flow" => ("kg/s", ""),
        "afterburner_left" | "afterburner_right" | "stall_warning" | "engine_running" | "low_voltage" | "touchdown" => ("bool", ""),
        "thrust_left" | "thrust_right" => ("N", ""),
        "spike_left" | "spike_right" => ("m", "spike travel aft"),
        "pressure_altitude" | "density_altitude" | "altimeter_altitude" => ("m", "1976 standard atmosphere"),
        "flap_left" | "flap_right" => ("deg", ""),
        "engine_rpm" => ("rpm", ""),
        "cg_station" => ("in", "fuselage station"),
        "cg_lateral" => ("m", "body y"),
        "torque_reaction" | "p_factor_pitch" | "p_factor_yaw" | "gyroscopic_pitch" | "gyroscopic_yaw" => ("N m", BODY),
        "bus_voltage" | "avionics_bus" => ("V", ""),
        "cht" | "carburettor_temperature" => ("K", ""),
        "oil_quantity" => ("US qt", ""),
        "intake_fuel" | "primer_fuel" | "strainer_water" | "water_slug" => ("kg", ""),
        "engine_roughness" | "detonation" | "engine_damage" | "battery_charge" => ("fraction", ""),
        "charge_phi" => ("1", "equivalence ratio (1 stoichiometric)"),
        "air_moisture" => ("kg/kg", "water mixing ratio"),
        "tank_left_feeds" | "tank_right_feeds" | "over_voltage" => ("bool", ""),
        "alternator_current" | "starter_current" => ("A", ""),
        "ammeter" => ("A", "charging positive"),
        "suction" => ("inHg", "vacuum gauge"),
        "turn_needle" => ("standard rates", "right positive; 1 on the standard-rate mark"),
        "turn_flag" => ("bool", ""),
        "ball" => ("rad", "right positive"),
        "compass" => ("rad", "magnetic compass card, 0..2 pi"),
        "magnetic_variation" => ("rad", "east positive (WMM2025)"),
        "magnetic_dip" => ("rad", "down positive (WMM2025)"),
        "pitot_ice" => ("fraction", "of the pitot's opening"),
        "nav1_needle" | "nav2_needle" => ("1", "CDI, -1..1, positive: fly right"),
        "nav1_flag" | "nav2_flag" => ("code", "0 TO, 1 FROM (or localizer received), 2 OFF"),
        "nav1_glideslope" | "nav2_glideslope" => ("1", "-1..1, positive: above the path"),
        "nav1_glideslope_valid" | "nav2_glideslope_valid" | "autopilot_engaged" | "autopilot_glideslope" => ("bool", ""),
        "autopilot_trim" => ("fraction", "trim run in by the autopilot, added to the pilot's"),
        "autopilot_roll_servo" | "autopilot_pitch_servo" => ("fraction", "servo travel added to the pilot's roll and pitch"),
        "dme_valid" | "adf_signal" | "marker_outer" | "marker_middle" | "marker_inner" | "transponder_replying" => ("bool", ""),
        "transponder_ident_active" | "transponder_lamp" | "transponder_altitude_valid" => ("bool", ""),
        "dme_range" => ("nm", "slant range to the DME's antenna"),
        "audio_nav1" | "audio_nav2" | "audio_adf" | "audio_dme" => {
            ("code", "station heard: its number in the schema's stations plus one; 0 silent")
        }
        "audio_marker" => ("code", "0 silent, 1 outer, 2 middle, 3 inner, 4 TEST"),
        "dme_ground_speed" => ("kt", "the slant range's closure rate, smoothed"),
        "dme_minutes" => ("min", "to the station at the DME's ground speed (0 when not closing)"),
        "adf_needle" => ("deg", "relative to the nose, clockwise"),
        "adf_bearing" => ("deg", "read on the ADF card under the needle"),
        "transponder_reply_code" => ("code", "four octal digits as the decimal number they read as"),
        "transponder_altitude" => ("ft", "mode C: pressure altitude, to the nearest 100"),
        "strike_time" | "touchdown_time" => ("s", "since tick zero"),
        "height_above_runway" => ("m", "above the anchor"),
        "runway_along" | "runway_across" | "touchdown_along" | "touchdown_across" => ("m", "along and right of the anchor's heading"),
        "touchdown_drift" => ("m/s", "across the anchor's heading, right positive"),
        _ => ("", ""),
    }
}

fn action_unit(name: &str) -> &'static str {
    match name {
        "flaps" | "magnetos" | "fuel_selector" | "gear" | "chute" | "unstart_test" | "restart" | "sas" => "position index",
        "altimeter" => "inHg x 100",
        _ => "thousandths of travel",
    }
}

/// The columns of a row for a vehicle, in order: `tick`, `state.*`, `obs.*`, `action.*`.
pub fn columns(kind: Kind) -> Vec<Column> {
    const ECI: &str = "inertial (Earth-centred, not rotating; coincides with Earth-fixed at tick zero)";
    let col = |name: String, group: &'static str, unit: &'static str, frame: &'static str| Column { name, group, unit, frame };
    let mut out = vec![col("tick".into(), "tick", "tick", "")];
    for (axis, unit, frame) in [("pos", "m", ECI), ("vel", "m/s", ECI)] {
        for c in ["x", "y", "z"] {
            out.push(col(format!("state.{axis}_{c}"), "state", unit, frame));
        }
    }
    for c in ["w", "x", "y", "z"] {
        out.push(col(format!("state.att_{c}"), "state", "quaternion", "rotation from body to inertial"));
    }
    for c in ["x", "y", "z"] {
        out.push(col(format!("state.omega_{c}"), "state", "rad/s", "body, relative to inertial space"));
    }
    out.push(col("state.mass".into(), "state", "kg", ""));
    let stores: &[(&str, &str)] = match kind {
        Kind::C172 => &C172_STORES,
        Kind::Sr71 => &SR71_STORES,
    };
    out.extend(stores.iter().map(|(name, unit)| col(format!("state.{name}"), "state", unit, "")));
    out.extend(WIRE.iter().map(|(name, _)| {
        let (unit, frame) = describe(name);
        col(format!("obs.{name}"), "obs", unit, frame)
    }));
    out.extend(kind.controls().iter().map(|name| col(format!("action.{name}"), "action", action_unit(name), "")));
    out
}

/// Which linear model a row carries (C172 only), about the row's own state and action.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Linearization {
    /// `c172::linear::linearize`: A = d(dz/dt)/dz, B = d(dz/dt)/du, and f = dz/dt.
    Rates,
    /// `c172::linear::linearize_step`: A = dz[k+1]/dz[k], B = dz[k+1]/du[k], and f = z[k+1], over one tick.
    Step,
}

impl Linearization {
    pub fn name(self) -> &'static str {
        match self {
            Linearization::Rates => "rates",
            Linearization::Step => "step",
        }
    }
    pub fn parse(name: &str) -> Option<Linearization> {
        [Linearization::Rates, Linearization::Step].into_iter().find(|l| l.name() == name)
    }
}

/// The columns a linearisation adds to a row, after the action: the point `lin.z.*` (flight coordinates,
/// `c172::linear::NAMES`; north and east are measured from the row's own position, so they are zero), what the
/// model maps it to `lin.f.*`, then `lin.A.<out>.<in>` row by row and `lin.B.<out>.<control>` row by row.
pub fn linear_columns() -> Vec<Column> {
    const FRAME: &str = "flight coordinates (c172::linear)";
    let col = |name: String, unit: &'static str| Column { name, group: "lin", unit, frame: FRAME };
    let names = linear::NAMES;
    let mut out: Vec<Column> = names.iter().map(|(n, unit)| col(format!("lin.z.{n}"), unit)).collect();
    out.extend(names.iter().map(|(n, _)| col(format!("lin.f.{n}"), "see linearization.f")));
    for (i, _) in names {
        out.extend(names.iter().map(|(j, _)| col(format!("lin.A.{i}.{j}"), "see linearization.A")));
    }
    for (i, _) in names {
        out.extend(linear::CONTROL_NAMES.iter().map(|j| col(format!("lin.B.{i}.{j}"), "see linearization.B")));
    }
    out
}

/// The columns of a row with an optional linearisation.
pub fn columns_with(kind: Kind, linearization: Option<Linearization>) -> Vec<Column> {
    let mut out = columns(kind);
    if linearization.is_some() && kind == Kind::C172 {
        out.extend(linear_columns());
    }
    out
}

/// Where and how a flight starts, in the terms a log header carries, so a flown episode can be written as a log.
#[derive(Clone, Debug, PartialEq)]
pub struct Setup {
    pub kind: Kind,
    pub terrain: Terrain,
    /// Anchor, degrees.
    pub lat: f64,
    pub lon: f64,
    pub heading: f64,
    pub spawn: Spawn,
    /// C172 scenario directives (`c172::scenario`), one per entry. Must be empty for an SR-71.
    pub scenario: Vec<String>,
    /// SR-71 fuel by tank (kg) and initial power state (0..1). Ignored for a C172.
    pub fuel: [f64; sr71::fuel::TANKS],
    pub power: f64,
    pub hz: u32,
}

#[derive(Clone, Debug, PartialEq)]
pub enum SetupError {
    Place,
    Scenario { line: usize, expected: &'static str },
    ScenarioNotSupported,
    Fuel,
    Session(SessionError),
}

impl Setup {
    /// A C172 over the default level world, airborne at 600 m and 50 m/s heading north, calm and standard.
    pub fn default_for(kind: Kind) -> Setup {
        let (lat, lon, elevation) = DEFAULT_PLACE;
        let (spawn, fuel, power) = match kind {
            Kind::C172 => (Spawn::Airborne { height: 600.0, speed: 50.0 }, [0.0; sr71::fuel::TANKS], 0.0),
            Kind::Sr71 => {
                let (height, mach, fuel_kg) = (23_700.0, 3.2, 18_000.0);
                (Spawn::Airborne { height, speed: mach * sound(height) }, proportional(fuel_kg), SR71_CRUISE_POWER)
            }
        };
        Setup { kind, terrain: Terrain::Level { elevation }, lat, lon, heading: 0.0, spawn, scenario: Vec::new(), fuel, power, hz: TICK_HZ }
    }

    /// The setup a log was flown from. `tiles` must hold every tile the log names.
    pub fn from_log(log: &Log, tiles: &[Tile]) -> Result<Setup, ReplayError> {
        let find = |fingerprint: u64| -> Result<Tile, ReplayError> {
            match tiles.iter().find(|t| t.fingerprint() == fingerprint) {
                Some(t) => Ok(t.clone()),
                None => match tiles.first() {
                    None => Err(ReplayError::TerrainNeeded { fingerprint }),
                    Some(t) => Err(ReplayError::WrongTerrain { wanted: fingerprint, given: t.fingerprint() }),
                },
            }
        };
        let terrain = match &log.terrain {
            TerrainRef::Level { elevation } => Terrain::Level { elevation: *elevation },
            TerrainRef::Tile { fingerprint } => Terrain::Tile(find(*fingerprint)?),
            TerrainRef::Layered { tiles: prints, outside } => {
                Terrain::Layered { tiles: prints.iter().map(|p| find(*p)).collect::<Result<Vec<_>, _>>()?, outside: *outside }
            }
            TerrainRef::Country { root, .. } => return Err(ReplayError::TerrainNeeded { fingerprint: *root }),
        };
        let (scenario, fuel, power) = match &log.flight {
            Flight::C172 { scenario, .. } => (scenario.text.clone(), [0.0; sr71::fuel::TANKS], 0.0),
            Flight::Sr71 { start, .. } => (Vec::new(), start.fuel.tanks(), start.power),
        };
        Ok(Setup {
            kind: log.flight.kind(),
            terrain,
            lat: log.at.lat().degrees(),
            lon: log.at.lon().degrees(),
            heading: log.heading.degrees(),
            spawn: log.spawn,
            scenario,
            fuel,
            power,
            hz: log.hz,
        })
    }

    pub fn terrain_ref(&self) -> TerrainRef {
        match &self.terrain {
            Terrain::Level { elevation } => TerrainRef::Level { elevation: *elevation },
            Terrain::Tile(t) => TerrainRef::Tile { fingerprint: t.fingerprint() },
            Terrain::Layered { tiles, outside } => {
                TerrainRef::Layered { tiles: tiles.iter().map(|t| t.fingerprint()).collect(), outside: *outside }
            }
            Terrain::Country(c) => TerrainRef::Country { root: c.root(), coarse: c.coarse_fingerprint() },
        }
    }

    /// A session at this start. The anchor is parsed from the degrees a log would carry, as a replay does.
    pub fn open(&self, provenance: Provenance) -> Result<Session, SetupError> {
        let at = Geodetic::parse(self.lat, self.lon).map_err(|_| SetupError::Place)?;
        self.session(at, Angle::from_degrees(self.heading), provenance)
    }

    fn session(&self, at: Geodetic, heading: Angle, provenance: Provenance) -> Result<Session, SetupError> {
        match self.kind {
            Kind::C172 => {
                let scenario =
                    Scenario::parse(&self.scenario.join("\n")).map_err(|e| SetupError::Scenario { line: e.line, expected: e.expected })?;
                Session::c172(self.terrain.clone(), at, heading, self.spawn, &scenario, self.hz, provenance).map_err(SetupError::Session)
            }
            Kind::Sr71 => {
                if !self.scenario.is_empty() {
                    return Err(SetupError::ScenarioNotSupported);
                }
                let start = Sr71Start { fuel: FuelLoad::parse(self.fuel).map_err(|_| SetupError::Fuel)?, power: self.power };
                Session::sr71(self.terrain.clone(), at, heading, self.spawn, start, self.hz, provenance).map_err(SetupError::Session)
            }
        }
    }

    /// The header of a format 4 log for this setup (everything before the first `row`). The numbers are written
    /// with Rust's shortest round-trip formatting, so the log's reader recovers the same bits.
    pub fn log_header(&self, build: &str) -> String {
        let hex = |f: u64| format!("{f:016x}");
        let terrain = match self.terrain_ref() {
            TerrainRef::Level { elevation } => format!("level {elevation}"),
            TerrainRef::Tile { fingerprint } => format!("tile {}", hex(fingerprint)),
            TerrainRef::Layered { tiles, outside } => {
                format!("layered {} {outside}", tiles.iter().map(|t| hex(*t)).collect::<Vec<_>>().join(","))
            }
            TerrainRef::Country { root, coarse } => {
                format!("country {}{}", hex(root), coarse.map_or(String::new(), |f| format!(" {}", hex(f))))
            }
        };
        let spawn = match self.spawn {
            Spawn::Parked => format!("parked {} {} {}", self.lat, self.lon, self.heading),
            Spawn::Airborne { height, speed } => format!("airborne {} {} {} {height} {speed}", self.lat, self.lon, self.heading),
        };
        let mut text = format!(
            "simlog {}\ncore {} {build}\nhz {}\nvehicle {}\nterrain {terrain}\nspawn {spawn}\n",
            crate::log::FORMAT,
            snapshot::CORE_VERSION,
            self.hz,
            self.kind.name()
        );
        match self.kind {
            Kind::C172 => {
                for line in &self.scenario {
                    text += &format!("scenario {line}\n");
                }
            }
            Kind::Sr71 => {
                text += &format!("fuel {}\npower {}\n", self.fuel.map(|kg| kg.to_string()).join(" "), self.power);
            }
        }
        text
    }
}

/// How an episode ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Ended {
    /// It ran its ticks.
    Completed,
    /// The vehicle crashed; the last row is the first sampled row that shows it.
    Crashed,
    /// The integration produced a non-finite value; the rows stop at the last good sample.
    Diverged,
}

impl Ended {
    pub fn label(self) -> &'static str {
        match self {
            Ended::Completed => "completed",
            Ended::Crashed => "crashed",
            Ended::Diverged => "diverged",
        }
    }
}

/// A flight as a table, with the log that reproduces it.
#[derive(Clone, Debug, PartialEq)]
pub struct Episode {
    pub kind: Kind,
    /// Row-major, `cols` values a row.
    pub data: Vec<f64>,
    pub cols: usize,
    pub end_tick: u64,
    /// The fingerprint of the state at `end_tick`: what a log of this flight seals.
    pub fingerprint: u64,
    pub status: Status,
    pub ended: Ended,
    /// The flight as a format 4 log (`log`), sealed with `fingerprint`.
    pub log: String,
    /// How the start's trim went, when the scenario asked for one (`trim level` and its kin).
    pub trim: Option<Result<Trimmed, TrimError>>,
}

impl Episode {
    pub fn rows(&self) -> usize {
        self.data.len().checked_div(self.cols).unwrap_or(0)
    }
    /// The table as little-endian IEEE 754 doubles, row-major: the bytes of the trajectory file.
    pub fn bytes(&self) -> Vec<u8> {
        self.data.iter().flat_map(|x| x.to_le_bytes()).collect()
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum FlyError {
    Setup(SetupError),
    /// Stride and control stride must be at least one tick.
    Stride,
    /// The SR-71's pilots fly it from an airborne start only.
    Sr71Parked,
    Controls(AdvanceError),
    Replay(ReplayError),
    /// Linearisation and the feedback pilot are the C172's.
    C172Only,
    /// The feedback policy needs its gains (`Options::feedback`).
    Gains,
}

/// What `fly_with` and `export_with` can add to a flight.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Options<'a> {
    /// Append a linear model to every row (C172).
    pub linearization: Option<Linearization>,
    /// The gains of the `Policy::Feedback` pilot.
    pub feedback: Option<&'a Feedback>,
}

/// A linear state-feedback law in the flight coordinates of `c172::linear`: u = u0 - K (z - z0), for the four
/// controls of `linear::CONTROL_NAMES` (pitch stick, roll, yaw, throttle; every other control stays as the session
/// started). North and east in `z0` are offsets from where the episode starts; the heading error is taken the short
/// way round. The controls are clamped to their travel and rounded to the wire.
#[derive(Clone, Debug, PartialEq)]
pub struct Feedback {
    /// Row-major, `linear::M` rows of `linear::N`.
    pub k: Vec<f64>,
    pub z0: [f64; linear::N],
    pub u0: [f64; linear::M],
}

impl Feedback {
    /// The number of doubles in a gains file: K (4 x 13, row-major), then z0 (13), then u0 (4).
    pub const LEN: usize = linear::M * linear::N + linear::N + linear::M;

    /// A gains file: `LEN` little-endian IEEE 754 doubles, all finite.
    pub fn parse(bytes: &[u8]) -> Option<Feedback> {
        if bytes.len() != Feedback::LEN * 8 {
            return None;
        }
        let x: Vec<f64> = bytes.chunks_exact(8).map(|c| f64::from_le_bytes(c.try_into().unwrap_or([0; 8]))).collect();
        if x.iter().any(|v| !v.is_finite()) {
            return None;
        }
        let nk = linear::M * linear::N;
        let mut z0 = [0.0; linear::N];
        let mut u0 = [0.0; linear::M];
        z0.copy_from_slice(&x[nk..nk + linear::N]);
        u0.copy_from_slice(&x[nk + linear::N..]);
        Some(Feedback { k: x[..nk].to_vec(), z0, u0 })
    }

    /// The controls on the wire for flight coordinates `z`, the other controls as `held`.
    pub fn act(&self, z: &[f64; linear::N], held: &[i32]) -> Vec<i32> {
        let pi = core::f64::consts::PI;
        let mut wire = held.to_vec();
        for (row, slot) in [0usize, 1, 2, 4].into_iter().enumerate() {
            let mut u = self.u0[row];
            for (j, (z, z0)) in z.iter().zip(&self.z0).enumerate() {
                let mut d = z - z0;
                if j == linear::HEADING {
                    d = if d > pi {
                        d - 2.0 * pi
                    } else if d < -pi {
                        d + 2.0 * pi
                    } else {
                        d
                    };
                }
                u -= self.k[row * linear::N + j] * d;
            }
            if let Some(w) = wire.get_mut(slot) {
                *w = quantise(u, if slot == 4 { 0.0 } else { -1.0 });
            }
        }
        wire
    }
}

/// The C172's flight coordinates in a session, north and east from `origin`.
fn flight_coordinates(session: &Session, origin: &linear::Origin) -> Option<[f64; linear::N]> {
    let (_, env, state, _) = session.c172_parts()?;
    let t = Time::at(state.body.tick, session.dt(), 0.0);
    Some(linear::to_flight(env, t, origin, &state.body.motion, &state.body.stores))
}

/// The linear model about a session's state under the controls `action`, as the columns of `linear_columns`.
fn push_linear(out: &mut Vec<f64>, session: &Session, action: &[i32], kind: Linearization) {
    let model: Option<Linear> = session.c172_parts().and_then(|(veh, env, state, _)| {
        let raw: [i32; controls::COUNT] = action.try_into().ok()?;
        let inputs = Inputs::from(&Controls::parse(raw).ok()?);
        if state.status != Status::Flying {
            return None;
        }
        Some(match kind {
            Linearization::Rates => linear::linearize(veh, env, state, &inputs, session.dt(), 1.0),
            Linearization::Step => linear::linearize_step(veh, env, state, &inputs, session.dt(), 1.0),
        })
    });
    match model {
        Some(m) => {
            out.extend(m.z);
            out.extend(m.f);
            out.extend(m.a);
            out.extend(m.b);
        }
        // A crashed vehicle has no dynamics to linearise.
        None => out.extend(core::iter::repeat_n(f64::NAN, linear_columns().len())),
    }
}

fn push_row(out: &mut Vec<f64>, session: &Session, snap: &Snapshot, action: &[i32]) {
    out.push(session.tick().0 as f64);
    let mut body = |m: &simkernel::body::Motion, mass: f64, stores: &[f64]| {
        out.extend([m.pos.x, m.pos.y, m.pos.z, m.vel.x, m.vel.y, m.vel.z]);
        out.extend(m.att.wxyz());
        out.extend([m.omega.x, m.omega.y, m.omega.z, mass]);
        out.extend_from_slice(stores);
    };
    if let Some(s) = session.c172_state() {
        body(&s.body.motion, s.body.mass.mass, &s.body.stores);
    }
    if let Some(s) = session.sr71_state() {
        body(&s.body.motion, s.body.mass.mass, &s.body.stores);
    }
    out.extend(WIRE.iter().map(|(_, get)| get(snap)));
    out.extend(action.iter().map(|x| *x as f64));
}

/// Fly `ticks` ticks from `setup` with a seeded pilot, sampling a row every `stride` ticks (and the pilot deciding
/// every `control_stride` ticks). The same arguments give the same episode, bit for bit.
pub fn fly(
    setup: &Setup,
    policy: Policy,
    seed: u64,
    ticks: u64,
    stride: u64,
    control_stride: u64,
    build: &str,
) -> Result<Episode, FlyError> {
    fly_with(setup, policy, seed, ticks, stride, control_stride, build, &Options::default())
}

/// `fly` with a linear model on every row, or flown by a feedback law (`Options`).
#[allow(clippy::too_many_arguments)]
pub fn fly_with(
    setup: &Setup,
    policy: Policy,
    seed: u64,
    ticks: u64,
    stride: u64,
    control_stride: u64,
    build: &str,
    options: &Options,
) -> Result<Episode, FlyError> {
    if stride == 0 || control_stride == 0 {
        return Err(FlyError::Stride);
    }
    if setup.kind != Kind::C172 && (options.linearization.is_some() || policy == Policy::Feedback) {
        return Err(FlyError::C172Only);
    }
    let gains = match (policy, options.feedback) {
        (Policy::Feedback, None) => return Err(FlyError::Gains),
        (Policy::Feedback, gains) => gains,
        (Policy::Hold | Policy::Random, _) => None,
    };
    if setup.kind == Kind::Sr71 && setup.spawn == Spawn::Parked {
        return Err(FlyError::Sr71Parked);
    }
    let mut session = setup.open(Provenance::Integrated).map_err(FlyError::Setup)?;
    let cols = columns_with(setup.kind, options.linearization).len();
    let mut data = Vec::with_capacity(cols * (ticks / stride + 1) as usize);
    let mut log = setup.log_header(build);
    let trim = session.trim().copied();
    let held = session.held();
    let trimmed = matches!(trim, Some(Ok(_)));
    let mut pilot = Pilot::new(setup.kind, policy, seed, &session.snapshot(), control_stride as f64 / setup.hz as f64, &held, trimmed);
    // The feedback law measures north and east from where the episode starts.
    let origin = session.c172_parts().map(|(_, env, state, _)| linear::Origin::here(env, Time::EPOCH, state.body.motion.pos));
    let mut action: Vec<i32> = Vec::new();
    let mut ended = Ended::Completed;
    let mut tick = 0u64;
    loop {
        let snap = session.snapshot();
        if tick.is_multiple_of(control_stride) {
            let z = origin.as_ref().and_then(|o| flight_coordinates(&session, o));
            let next = match (gains, z) {
                (Some(law), Some(z)) => law.act(&z, &held),
                _ => pilot.act(&snap),
            };
            if next != action {
                log += &format!("row {tick} {}\n", next.iter().map(|x| x.to_string()).collect::<Vec<_>>().join(" "));
                action = next;
            }
        }
        if tick.is_multiple_of(stride) {
            push_row(&mut data, &session, &snap, &action);
            if let Some(kind) = options.linearization {
                push_linear(&mut data, &session, &action, kind);
            }
        }
        if snap.status != Status::Flying {
            ended = Ended::Crashed;
            break;
        }
        if tick >= ticks {
            break;
        }
        let next_event = ((tick / control_stride + 1) * control_stride).min((tick / stride + 1) * stride).min(ticks);
        match session.advance_wire(&action, next_event - tick) {
            Ok(()) => tick = next_event,
            // The session keeps its last good state: the episode ends there.
            Err(AdvanceError::Sim(_)) => {
                ended = Ended::Diverged;
                break;
            }
            Err(e) => return Err(FlyError::Controls(e)),
        }
    }
    let end_tick = session.tick().0;
    let fingerprint = session.fingerprint();
    log += &format!("end {end_tick} {fingerprint:016x}\n");
    Ok(Episode { kind: setup.kind, data, cols, end_tick, fingerprint, status: session.snapshot().status, ended, log, trim })
}

/// Re-fly a log and sample it: the log's flight as a table. The verdict says whether the replay reached the
/// fingerprint the log sealed; the episode's own `fingerprint` is where the replay ended.
pub fn export(log: &Log, tiles: &[Tile], stride: u64, build: &str) -> Result<(Episode, Verdict), FlyError> {
    export_with(log, tiles, stride, build, &Options::default())
}

/// `export` with a linear model on every row (`Options::linearization`; C172 logs).
pub fn export_with(log: &Log, tiles: &[Tile], stride: u64, build: &str, options: &Options) -> Result<(Episode, Verdict), FlyError> {
    if stride == 0 {
        return Err(FlyError::Stride);
    }
    if log.flight.kind() != Kind::C172 && options.linearization.is_some() {
        return Err(FlyError::C172Only);
    }
    let setup = Setup::from_log(log, tiles).map_err(FlyError::Replay)?;
    let mut session = setup.session(log.at, log.heading, Provenance::Replayed).map_err(FlyError::Setup)?;
    let rows: Vec<(u64, Vec<i32>)> = match &log.flight {
        Flight::C172 { rows, .. } => rows.iter().map(|(t, u)| (*t, u.wire().to_vec())).collect(),
        Flight::Sr71 { rows, .. } => rows.iter().map(|(t, u)| (*t, u.wire().to_vec())).collect(),
    };
    let cols = columns_with(setup.kind, options.linearization).len();
    let mut data = Vec::with_capacity(cols * (log.end_tick / stride + 1) as usize);
    let mut text = setup.log_header(build);
    let trim = session.trim().copied();
    for (tick, wire) in &rows {
        text += &format!("row {tick} {}\n", wire.iter().map(|x| x.to_string()).collect::<Vec<_>>().join(" "));
    }
    let mut ended = Ended::Completed;
    let mut tick = 0u64;
    let mut segment = 0usize;
    loop {
        while rows.get(segment + 1).is_some_and(|(from, _)| *from <= tick) {
            segment += 1;
        }
        let action = rows.get(segment).map_or(&[][..], |(_, wire)| wire.as_slice());
        if tick.is_multiple_of(stride) {
            push_row(&mut data, &session, &session.snapshot(), action);
            if let Some(kind) = options.linearization {
                push_linear(&mut data, &session, action, kind);
            }
        }
        if tick >= log.end_tick {
            break;
        }
        let next_row = rows.get(segment + 1).map_or(log.end_tick, |(from, _)| *from);
        let next_event = next_row.min((tick / stride + 1) * stride).min(log.end_tick);
        match session.advance_wire(action, next_event - tick) {
            Ok(()) => tick = next_event,
            Err(AdvanceError::Sim(_)) => {
                ended = Ended::Diverged;
                break;
            }
            Err(e) => return Err(FlyError::Controls(e)),
        }
    }
    let end_tick = session.tick().0;
    let fingerprint = session.fingerprint();
    let status = session.snapshot().status;
    if ended == Ended::Completed && status != Status::Flying {
        ended = Ended::Crashed;
    }
    text += &format!("end {end_tick} {fingerprint:016x}\n");
    let verdict = if fingerprint == log.end_fingerprint && end_tick == log.end_tick {
        Verdict::Match
    } else {
        Verdict::Diverged { recorded: log.end_fingerprint, replayed: fingerprint }
    };
    Ok((Episode { kind: setup.kind, data, cols, end_tick, fingerprint, status, ended, log: text, trim }, verdict))
}

// ---------------------------------------------------------------------------------------------------------------
// Pilots.

/// Who flies an episode.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Policy {
    /// Hold the start's altitude and speed, wings level, ball centred: the tests' `level` law (aileron for the
    /// wings, rudder for the ball) with pitch for altitude and throttle for speed.
    Hold,
    /// The hold law chasing wandering targets (bank, altitude, speed, power) with band-limited stick and pedal
    /// noise on top, all from the seed. Protections for low height and low speed keep most episodes flying.
    Random,
    /// A linear state-feedback law read from a gains file (`Feedback`; C172).
    Feedback,
}

impl Policy {
    pub fn name(self) -> &'static str {
        match self {
            Policy::Hold => "hold",
            Policy::Random => "random",
            Policy::Feedback => "feedback",
        }
    }
    pub fn parse(name: &str) -> Option<Policy> {
        [Policy::Hold, Policy::Random, Policy::Feedback].into_iter().find(|p| p.name() == name)
    }
}

/// A first-order Gauss-Markov (Ornstein-Uhlenbeck) process: band-limited noise with standard deviation `sigma`
/// and correlation time `tau` seconds, advanced by the exact-in-distribution Euler step.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Wander {
    x: f64,
    sigma: f64,
    tau: f64,
}

impl Wander {
    fn new(sigma: f64, tau: f64) -> Wander {
        Wander { x: 0.0, sigma, tau }
    }
    fn step(&mut self, rng: &mut Rng, dt: f64) -> f64 {
        let k = (dt / self.tau).min(1.0);
        self.x = self.x * (1.0 - k) + self.sigma * num::sqrt(2.0 * k) * rng.normal();
        self.x
    }
}

/// The seeded pilot. Its whole state is here; `act` is a pure function of it and the snapshot.
#[derive(Clone, Debug, PartialEq)]
pub struct Pilot {
    kind: Kind,
    policy: Policy,
    rng: Rng,
    /// Seconds between decisions.
    dt: f64,
    /// What the hold law holds: altitude above mean sea level (m), speed (indicated m/s for the C172, Mach for the
    /// SR-71), and for the SR-71 the trimmed pitch attitude, trim and power the session started with.
    altitude: f64,
    speed: f64,
    pitch: f64,
    trim: i32,
    power: f64,
    /// The C172's stick, aileron, pedal and throttle that the laws work about: the trimmed controls the session
    /// started with, or the gate circuit's constants for an untrimmed start.
    about: [f64; 4],
    /// The C172's pitch attitude for level flight: the trimmed attitude, or two hundredths of a radian.
    level: f64,
    bank: Wander,
    climb: Wander,
    faster: Wander,
    push: Wander,
    stick: [Wander; 3],
}

fn quantise(x: f64, low: f64) -> i32 {
    (x.clamp(low, 1.0) * SCALE as f64).round() as i32
}

/// SR-71 cruise power the gate's cruise flight uses (lever-equivalent).
pub const SR71_CRUISE_POWER: f64 = 0.72;

impl Pilot {
    /// `start` is the snapshot at tick zero; `dt` the seconds between decisions; `held` the controls the session
    /// starts with (`Session::held`) and `trimmed` whether they are a trim's (`Session::trim`).
    pub fn new(kind: Kind, policy: Policy, seed: u64, start: &Snapshot, dt: f64, held: &[i32], trimmed: bool) -> Pilot {
        let wire = |i: usize| held.get(i).map_or(0.0, |x| *x as f64 / SCALE as f64);
        let c172_trimmed = trimmed && kind == Kind::C172;
        let parked = start.contacts > 0;
        let (altitude, speed) = match kind {
            // From the ground: climb 300 m and fly at 40 m/s (78 kt).
            Kind::C172 if parked => (start.altitude_msl + 300.0, 40.0),
            Kind::C172 => (start.altitude_msl, start.indicated_airspeed.clamp(C172_SPEED.0, C172_SPEED.1)),
            Kind::Sr71 => (start.altitude_msl, start.mach),
        };
        let wander = |sigma: f64, tau: f64| Wander::new(if policy == Policy::Random { sigma } else { 0.0 }, tau);
        let (bank, climb, faster, push, jitter) = match kind {
            // Bank 14 deg rms over 8 s, altitude 120 m over 40 s, speed 4 m/s over 30 s, throttle 0.1 over 15 s,
            // and 0.04 of stick travel over half a second. CHOSEN for variety inside the normal envelope.
            Kind::C172 => (wander(0.25, 8.0), wander(120.0, 40.0), wander(4.0, 30.0), wander(0.10, 15.0), wander(0.04, 0.5)),
            // Gentler at Mach 3, where the limit load factor is 1.5 g and an inlet unstart is one sideslip away.
            Kind::Sr71 => (wander(0.06, 20.0), wander(150.0, 60.0), wander(0.02, 60.0), wander(0.01, 20.0), wander(0.008, 1.0)),
        };
        Pilot {
            kind,
            policy,
            rng: Rng(seed),
            dt,
            altitude,
            speed,
            pitch: start.pitch.radians(),
            trim: quantise(start.trim, -1.0),
            power: if start.throttle > 0.0 { start.throttle } else { SR71_CRUISE_POWER },
            about: if c172_trimmed { [wire(0), wire(1), wire(2), wire(4)] } else { [0.1, 0.0, 0.0, 0.6] },
            level: if c172_trimmed { start.pitch.radians() } else { 0.02 },
            bank,
            climb,
            faster,
            push,
            stick: [jitter; 3],
        }
    }

    /// The controls on the wire for the next `dt` seconds.
    pub fn act(&mut self, s: &Snapshot) -> Vec<i32> {
        let (rng, dt) = (&mut self.rng, self.dt);
        // Every process draws at every decision, whatever the branch taken below: the stream never depends on
        // the flight.
        let bank = self.bank.step(rng, dt);
        let climb = self.climb.step(rng, dt);
        let faster = self.faster.step(rng, dt);
        let push = self.push.step(rng, dt);
        let stick = [self.stick[0].step(rng, dt), self.stick[1].step(rng, dt), self.stick[2].step(rng, dt)];
        match self.kind {
            Kind::C172 => self.c172(s, bank, climb, faster, push, stick).to_vec(),
            Kind::Sr71 => self.sr71(s, bank, climb, faster, push, stick).to_vec(),
        }
    }

    fn c172(&self, s: &Snapshot, bank: f64, climb: f64, faster: f64, push: f64, stick: [f64; 3]) -> [i32; controls::COUNT] {
        let (roll, pitch) = (s.roll.radians(), s.pitch.radians());
        let [p, q, r] = s.body_rate;
        let ias = s.indicated_airspeed;
        let mut wire = controls::Controls::NEUTRAL.wire();
        if s.contacts > 0 {
            // The take-off of the gate's smoke flight: full throttle, hold the heading rate with the pedals,
            // rotate at 55 kt.
            let rotate = if ias > 55.0 * KT { 0.35 } else { 0.0 };
            wire[0] = quantise(rotate, -1.0);
            wire[1] = quantise(-roll * 2.0, -1.0);
            wire[2] = quantise(-r * 12.0, -1.0);
            wire[4] = SCALE;
            return wire;
        }
        // Protections: near the ground, wings level and climb; slow, no more nose-up and full throttle.
        let low = s.agl < C172_LOW;
        let slow = ias < C172_SLOW;
        let target_speed = (self.speed + faster).clamp(C172_SPEED.0, C172_SPEED.1);
        let target_bank = if low { 0.0 } else { bank.clamp(-C172_BANK, C172_BANK) };
        let level = (self.level + (self.altitude + climb - s.altitude_msl) * 0.003 - s.vertical_speed * 0.02).clamp(-0.12, 0.17);
        let target_pitch = match (low, slow) {
            (_, true) => level.min(0.0),
            (true, false) => 0.10,
            (false, false) => level,
        };
        // Pitch: the gate circuit's attitude law. Roll and yaw: the tests' `level` (wings and ball), about a bank.
        let [stick0, aileron0, pedal0, throttle0] = self.about;
        let pitch_stick = ((target_pitch - pitch) * 4.0 - q * 0.8 + stick0).clamp(-1.0, 1.0) + stick[0];
        let roll_stick = ((target_bank - roll) * 2.0 - p * 0.5 + aileron0).clamp(-0.6, 0.6) + stick[1];
        let pedal = (s.beta.radians() * 4.0 - r * 1.0 + pedal0).clamp(-1.0, 1.0) + stick[2];
        let throttle = if low || slow { 1.0 } else { (throttle0 + (target_speed - ias) * 0.08 + push).clamp(0.15, 1.0) };
        wire[0] = quantise(pitch_stick, -1.0);
        wire[1] = quantise(roll_stick, -1.0);
        wire[2] = quantise(pedal, -1.0);
        wire[3] = self.trim;
        wire[4] = quantise(throttle, 0.0);
        wire
    }

    fn sr71(&self, s: &Snapshot, bank: f64, climb: f64, faster: f64, push: f64, stick: [f64; 3]) -> [i32; sr71::controls::COUNT] {
        let (roll, pitch) = (s.roll.radians(), s.pitch.radians());
        let [p, q, r] = s.body_rate;
        // The gate's cruise law: pitch attitude for altitude, wings to a (small) bank, pedals against yaw rate and
        // lateral acceleration; power for Mach. The session's trim carries the stick bias.
        let target_pitch = self.pitch + ((self.altitude + climb - s.altitude_msl) * 0.0001 - s.vertical_speed * 0.002).clamp(-0.03, 0.03);
        let pitch_stick = ((target_pitch - pitch) * 3.0 - q * 2.0).clamp(-1.0, 1.0) + stick[0];
        let roll_stick = ((bank.clamp(-SR71_BANK, SR71_BANK) - roll) * 1.0 - p * 0.5).clamp(-0.5, 0.5) + stick[1];
        let pedal = (-r * 3.0 + s.specific_force[1] * 0.05).clamp(-0.4, 0.4) + stick[2];
        let power = (self.power + (self.speed + faster - s.mach) * 1.0 + push).clamp(0.55, 0.95);
        let gear = if s.contacts > 0 { 1 } else { 0 };
        let lever = quantise(power, 0.0);
        [quantise(pitch_stick, -1.0), quantise(roll_stick, -1.0), quantise(pedal, -1.0), self.trim, lever, lever, 0, gear, 0, 0, 0, 0]
    }
}

/// The C172 pilot's envelope: indicated speed targets (m/s; 64 to 113 kt), the bank limit (rad), the height above
/// the ground below which it levels and climbs (m), and the speed below which it lowers the nose (m/s; 54 kt).
pub const C172_SPEED: (f64, f64) = (33.0, 58.0);
pub const C172_BANK: f64 = 0.6;
pub const C172_LOW: f64 = 120.0;
pub const C172_SLOW: f64 = 28.0;
pub const SR71_BANK: f64 = 0.2;

// ---------------------------------------------------------------------------------------------------------------
// Seeded starts and scenarios.

/// Speed of sound at a height above the ellipsoid in the 1976 atmosphere (the SR-71's world), m/s.
pub fn sound(height: f64) -> f64 {
    crate::air::standard(height).map_or(295.0, |a| a.speed_of_sound())
}

fn proportional(total_kg: f64) -> [f64; sr71::fuel::TANKS] {
    FuelLoad::proportional(total_kg).map_or([0.0; sr71::fuel::TANKS], |f| f.tanks())
}

/// The seed of episode `index` of a batch: the `index + 1`th output of SplitMix64 seeded with the base seed.
pub fn episode_seed(base: u64, index: u64) -> u64 {
    Rng(base.wrapping_add(index.wrapping_mul(0x9E37_79B9_7F4A_7C15))).draw()
}

/// Independent streams from one episode seed: the start and scenario, and the pilot.
pub fn streams(seed: u64) -> (u64, u64) {
    let mut r = Rng(seed);
    (r.draw(), r.draw())
}

/// The declared ranges a randomized C172 episode is drawn from: `(low, high, step)`, both ends included.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct C172Ranges {
    pub height_m: (f64, f64, f64),
    pub speed_kt: (f64, f64, f64),
    pub heading_deg: (f64, f64, f64),
    pub front_lb: (f64, f64, f64),
    pub rear_lb: (f64, f64, f64),
    pub baggage1_lb: (f64, f64, f64),
    pub baggage2_lb: (f64, f64, f64),
    pub fuel_gal: (f64, f64, f64),
    pub wind_kt: (f64, f64, f64),
    pub wind_from_deg: (f64, f64, f64),
    /// Wind at 3,000 ft above the ground: the surface wind plus this much, veered by this much.
    pub aloft_extra_kt: (f64, f64, f64),
    pub aloft_veer_deg: (f64, f64, f64),
    /// Gust peak above the surface wind, when gusts are drawn (only with a surface wind of 5 kt or more).
    pub gust_extra_kt: (f64, f64, f64),
    pub qnh_hpa: (f64, f64, f64),
    pub isa_offset_c: (f64, f64, f64),
    /// Chances in 100 of gusts, and of turbulence at each intensity (the rest is smooth air).
    pub gusts_percent: u64,
    pub turbulence_percent: [u64; 3],
}

impl C172Ranges {
    pub const DEFAULT: C172Ranges = C172Ranges {
        height_m: (300.0, 2500.0, 1.0),
        speed_kt: (65.0, 110.0, 1.0),
        heading_deg: (0.0, 359.0, 1.0),
        front_lb: (120.0, 420.0, 1.0),
        rear_lb: (0.0, 340.0, 1.0),
        baggage1_lb: (0.0, 120.0, 1.0),
        baggage2_lb: (0.0, 50.0, 1.0),
        fuel_gal: (8.0, 21.5, 0.5),
        wind_kt: (0.0, 20.0, 1.0),
        wind_from_deg: (0.0, 359.0, 1.0),
        aloft_extra_kt: (0.0, 20.0, 1.0),
        aloft_veer_deg: (-20.0, 40.0, 1.0),
        gust_extra_kt: (5.0, 12.0, 1.0),
        qnh_hpa: (990.0, 1035.0, 1.0),
        isa_offset_c: (-15.0, 20.0, 1.0),
        gusts_percent: 30,
        turbulence_percent: [30, 25, 5],
    };

    pub fn json(&self) -> String {
        let r = |name: &str, (lo, hi, step): (f64, f64, f64)| format!("\"{name}\":[{lo},{hi},{step}]");
        [
            r("height_m", self.height_m),
            r("speed_kt", self.speed_kt),
            r("heading_deg", self.heading_deg),
            r("front_lb", self.front_lb),
            r("rear_lb", self.rear_lb),
            r("baggage1_lb", self.baggage1_lb),
            r("baggage2_lb", self.baggage2_lb),
            r("fuel_gal_per_tank", self.fuel_gal),
            r("wind_kt", self.wind_kt),
            r("wind_from_deg", self.wind_from_deg),
            r("aloft_extra_kt", self.aloft_extra_kt),
            r("aloft_veer_deg", self.aloft_veer_deg),
            r("gust_extra_kt", self.gust_extra_kt),
            r("qnh_hpa", self.qnh_hpa),
            r("isa_offset_c", self.isa_offset_c),
            format!("\"gusts_percent\":{}", self.gusts_percent),
            format!("\"turbulence_percent_light_moderate_severe\":[{}]", self.turbulence_percent.map(|x| x.to_string()).join(",")),
            "\"loading\":\"redrawn until the weight and centre of gravity are inside the normal or utility category\"".to_string(),
        ]
        .join(",")
    }
}

/// The ranges a randomized SR-71 episode is drawn from: a band about the gate's Mach 3.2 cruise.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Sr71Ranges {
    pub height_m: (f64, f64, f64),
    pub mach: (f64, f64, f64),
    pub heading_deg: (f64, f64, f64),
    pub fuel_kg: (f64, f64, f64),
}

impl Sr71Ranges {
    pub const DEFAULT: Sr71Ranges = Sr71Ranges {
        height_m: (22_800.0, 24_200.0, 100.0),
        mach: (3.0, 3.2, 0.05),
        heading_deg: (0.0, 359.0, 1.0),
        fuel_kg: (14_000.0, 20_000.0, 500.0),
    };
    pub fn json(&self) -> String {
        let r = |name: &str, (lo, hi, step): (f64, f64, f64)| format!("\"{name}\":[{lo},{hi},{step}]");
        [r("height_m", self.height_m), r("mach", self.mach), r("heading_deg", self.heading_deg), r("fuel_kg", self.fuel_kg)].join(",")
    }
}

/// A value on the range's grid: an integer draw times the step, so the text of a scenario carries it exactly.
fn pick(rng: &mut Rng, (lo, hi, step): (f64, f64, f64)) -> f64 {
    let n = ((hi - lo) / step).round() as u64;
    lo + step * (rng.draw() % (n + 1)) as f64
}

/// Draw a start and a scenario for `base` (its vehicle, terrain and place are kept) from the declared ranges.
pub fn randomize(base: &Setup, seed: u64) -> Setup {
    let mut rng = Rng(seed);
    match base.kind {
        Kind::C172 => {
            let r = C172Ranges::DEFAULT;
            let height = pick(&mut rng, r.height_m);
            let speed = pick(&mut rng, r.speed_kt) * KT;
            let heading = pick(&mut rng, r.heading_deg);
            // Loading: redraw until the type certificate's envelope holds it (`observe::category`).
            let mut load = None;
            for _ in 0..64 {
                let lb =
                    [pick(&mut rng, r.front_lb), pick(&mut rng, r.rear_lb), pick(&mut rng, r.baggage1_lb), pick(&mut rng, r.baggage2_lb)];
                let gal = [pick(&mut rng, r.fuel_gal), pick(&mut rng, r.fuel_gal)];
                let loading = mass::Loading {
                    front: lb[0] * mass::LB,
                    rear: lb[1] * mass::LB,
                    baggage1: lb[2] * mass::LB,
                    baggage2: lb[3] * mass::LB,
                };
                let (kg, station, _) = mass::balance(&loading, [gal[0] * mass::GALLON_KG, gal[1] * mass::GALLON_KG]);
                if load.is_none() && category(kg / mass::LB, station) != Category::Outside {
                    load = Some((lb, gal));
                }
            }
            let (lb, gal) = load.unwrap_or(([340.0, 300.0, 28.0, 0.0], [21.5, 21.5]));
            let wind = pick(&mut rng, r.wind_kt);
            let from = pick(&mut rng, r.wind_from_deg);
            let aloft = wind + pick(&mut rng, r.aloft_extra_kt);
            let veer = pick(&mut rng, r.aloft_veer_deg);
            let gust = wind + pick(&mut rng, r.gust_extra_kt);
            let (gusty, gust_seed) = (rng.draw() % 100 < r.gusts_percent, rng.draw() >> 32);
            let (rough, turbulence_seed) = (rng.draw() % 100, rng.draw() >> 32);
            let qnh = pick(&mut rng, r.qnh_hpa);
            let offset = pick(&mut rng, r.isa_offset_c);
            let mut scenario = vec![format!("day {qnh} {offset}")];
            if wind > 0.0 || aloft > 0.0 {
                scenario.push(format!("wind surface {from} {wind}"));
                scenario.push(format!("wind 3000 {} {aloft}", (from + veer).rem_euclid(360.0)));
            }
            if gusty && wind >= 5.0 {
                scenario.push(format!("gusts {gust} {gust_seed}"));
            }
            let [light, moderate, severe] = r.turbulence_percent;
            let level = if rough < light {
                Some("light")
            } else if rough < light + moderate {
                Some("moderate")
            } else if rough < light + moderate + severe {
                Some("severe")
            } else {
                None
            };
            if let Some(level) = level {
                scenario.push(format!("turbulence {turbulence_seed} {level}"));
            }
            scenario.push(format!("load {} {} {} {}", lb[0], lb[1], lb[2], lb[3]));
            scenario.push(format!("fuel {} {}", gal[0], gal[1]));
            // The episode starts in steady level flight at the drawn speed (no opening transient).
            scenario.push("trim level".to_string());
            Setup { heading, spawn: Spawn::Airborne { height, speed }, scenario, ..base.clone() }
        }
        Kind::Sr71 => {
            let r = Sr71Ranges::DEFAULT;
            let height = pick(&mut rng, r.height_m);
            let mach = pick(&mut rng, r.mach);
            let heading = pick(&mut rng, r.heading_deg);
            let fuel = proportional(pick(&mut rng, r.fuel_kg));
            Setup {
                heading,
                spawn: Spawn::Airborne { height, speed: mach * sound(height) },
                fuel,
                power: SR71_CRUISE_POWER,
                scenario: Vec::new(),
                ..base.clone()
            }
        }
    }
}

// ---------------------------------------------------------------------------------------------------------------
// The manifest.

/// A JSON string literal.
pub fn json_string(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out += "\\\"",
            '\\' => out += "\\\\",
            '\n' => out += "\\n",
            '\t' => out += "\\t",
            c if (c as u32) < 0x20 => out += &format!("\\u{:04x}", c as u32),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

/// What the manifest records of one episode.
#[derive(Clone, Debug, PartialEq)]
pub struct EpisodeRecord {
    pub index: u64,
    /// The episode's seed (`episode_seed`); `None` for an episode exported from a log.
    pub seed: Option<u64>,
    pub row_start: u64,
    pub rows: u64,
    pub end_tick: u64,
    pub fingerprint: u64,
    pub status: Status,
    pub ended: Ended,
    pub setup: Setup,
    /// The episode's log beside the trajectory file, when one was written.
    pub log: Option<String>,
    pub trim: Option<Result<Trimmed, TrimError>>,
}

impl EpisodeRecord {
    pub fn of(index: u64, seed: Option<u64>, row_start: u64, setup: &Setup, e: &Episode, log: Option<String>) -> EpisodeRecord {
        EpisodeRecord {
            index,
            seed,
            row_start,
            rows: e.rows() as u64,
            end_tick: e.end_tick,
            fingerprint: e.fingerprint,
            status: e.status,
            ended: e.ended,
            setup: setup.clone(),
            log,
            trim: e.trim,
        }
    }

    fn json(&self) -> String {
        let s = &self.setup;
        let spawn = match s.spawn {
            Spawn::Parked => "\"kind\":\"parked\"".to_string(),
            Spawn::Airborne { height, speed } => format!("\"kind\":\"airborne\",\"height_m\":{height},\"speed_mps\":{speed}"),
        };
        let vehicle = match s.kind {
            Kind::C172 => format!("\"scenario\":[{}]", s.scenario.iter().map(|l| json_string(l)).collect::<Vec<_>>().join(",")),
            Kind::Sr71 => format!("\"fuel_kg\":[{}],\"power\":{}", s.fuel.map(|x| x.to_string()).join(","), s.power),
        };
        // The trim label: the condition, what was solved, and how steady it is with the wire's controls.
        let trim = match &self.trim {
            None => "null".to_string(),
            Some(Err(e)) => format!("{{\"trimmed\":false,\"error\":{}}}", json_string(&format!("{e:?}"))),
            Some(Ok(t)) => format!(
                "{{\"trimmed\":true,\"condition\":{},\"true_airspeed_mps\":{},\"alpha_rad\":{},\"beta_rad\":{},\"roll_rad\":{},\"pitch_rad\":{},\"path_rad\":{},\"turn_rate_rad_s\":{},\"engine_speed_rad_s\":{},\"controls\":{{\"trim\":{},\"roll\":{},\"yaw\":{},\"throttle\":{}}},\"wire\":[{}],\"residual\":{{\"linear_mps2\":{:e},\"angular_rad_s2\":{:e}}},\"wire_residual\":{{\"linear_mps2\":{:e},\"angular_rad_s2\":{:e},\"engine_rad_s2\":{:e}}},\"newton_steps\":{}}}",
                json_string(&t.condition.label()),
                t.condition.speed,
                t.alpha,
                t.beta,
                t.roll,
                t.pitch,
                t.path,
                t.turn_rate,
                t.engine_speed,
                t.inputs.trim,
                t.inputs.roll,
                t.inputs.yaw,
                t.inputs.throttle,
                t.controls.wire().map(|x| x.to_string()).join(","),
                t.residual.linear,
                t.residual.angular,
                t.wire_residual.linear,
                t.wire_residual.angular,
                t.wire_residual.engine,
                t.iterations
            ),
        };
        format!(
            "{{\"index\":{},\"seed\":{},\"row_start\":{},\"rows\":{},\"end_tick\":{},\"fingerprint\":\"{:016x}\",\"status\":{},\"ended\":\"{}\",\"spawn\":{{{spawn},\"lat_deg\":{},\"lon_deg\":{},\"heading_deg\":{}}},{vehicle},\"trim\":{trim},\"log\":{}}}",
            self.index,
            self.seed.map_or("null".to_string(), |x| x.to_string()),
            self.row_start,
            self.rows,
            self.end_tick,
            self.fingerprint,
            json_string(snapshot::status_label(self.status)),
            self.ended.label(),
            s.lat,
            s.lon,
            s.heading,
            self.log.as_deref().map_or("null".to_string(), json_string),
        )
    }
}

/// Where a dataset's flights came from.
#[derive(Clone, Debug, PartialEq)]
pub enum Source {
    /// Flown by a seeded pilot.
    Policy { policy: Policy, seed: u64, ticks: u64, control_stride: u64, randomized: bool },
    /// Exported from a recorded log.
    Log { name: String, recorded_fingerprint: u64, verdict: Verdict },
}

/// A trajectory file's description: what the sidecar manifest says.
#[derive(Clone, Debug, PartialEq)]
pub struct Dataset<'a> {
    pub kind: Kind,
    pub terrain: TerrainRef,
    pub source: Source,
    pub stride: u64,
    pub hz: u32,
    /// Identifies the binary that flew the flights.
    pub build: &'a str,
    /// The trajectory file's name beside the manifest.
    pub file: &'a str,
    pub episodes: &'a [EpisodeRecord],
    /// The linear model every row carries, if any.
    pub linearization: Option<Linearization>,
}

/// The sidecar manifest of a trajectory file, as JSON. Deterministic: no clock, no host name, no timing.
pub fn manifest(d: &Dataset) -> String {
    let Dataset { kind, stride, hz, build, file, episodes, .. } = *d;
    let (terrain, source) = (&d.terrain, &d.source);
    let cols = columns_with(kind, d.linearization);
    let names =
        |xs: &[(&str, &str)]| xs.iter().map(|(n, u)| format!("{{\"name\":\"{n}\",\"unit\":\"{u}\"}}")).collect::<Vec<_>>().join(",");
    let linearization = match d.linearization.filter(|_| kind == Kind::C172) {
        None => "null".to_string(),
        Some(l) => {
            let (what, f, a, b) = match l {
                Linearization::Rates => (
                    "The continuous derivative of the flight coordinates z about the row's state x and action u, by central differences (c172::linear::linearize): dz/dt = f + A (z - lin.z) + B (u - action), to first order.",
                    "dz/dt at the row: each state's unit per second",
                    "d(dz_i/dt)/dz_j: unit of state i per second, per unit of state j",
                    "d(dz_i/dt)/du_k: unit of state i per second, per unit of control travel",
                ),
                Linearization::Step => (
                    "One pure step (one tick) in the flight coordinates z about the row's state and action, by central differences (c172::linear::linearize_step): z[next tick] = f + A (z - lin.z) + B (u - action), to first order, north and east measured from the row's position.",
                    "z after one tick",
                    "dz_i[next]/dz_j: unit of state i per unit of state j",
                    "dz_i[next]/du_k: unit of state i per unit of control travel",
                ),
            };
            format!(
                "{{\"kind\":\"{}\",\"what\":{},\"state\":[{}],\"controls\":[{}],\"control_unit\":\"fraction of travel (the wire's thousandths / 1000): pitch is the stick, to which the trim wheel adds\",\"f\":{},\"A\":{},\"B\":{},\"layout\":\"lin.z (13), lin.f (13), lin.A (13 x 13, row-major: lin.A.<out>.<in>), lin.B (13 x 4, row-major)\",\"difference_steps\":{{\"state\":[{}],\"control\":{}}},\"held\":\"fuel, flaps, the engine's slow states, failures and the turbulence filters are held; a crashed row is NaN\"}}",
                l.name(),
                json_string(what),
                names(&linear::NAMES),
                linear::CONTROL_NAMES.map(|n| format!("\"{n}\"")).join(","),
                json_string(f),
                json_string(a),
                json_string(b),
                linear::STEPS.map(|x| x.to_string()).join(","),
                linear::CONTROL_STEP
            )
        }
    };
    let rows: u64 = episodes.iter().map(|e| e.rows).sum();
    let ticks: u64 = episodes.iter().map(|e| e.end_tick).sum();
    let hex = |f: &u64| format!("\"{f:016x}\"");
    let terrain = match terrain {
        TerrainRef::Level { elevation } => format!("{{\"kind\":\"level\",\"elevation_m\":{elevation},\"tiles\":[]}}"),
        TerrainRef::Tile { fingerprint } => format!("{{\"kind\":\"tile\",\"tiles\":[{}]}}", hex(fingerprint)),
        TerrainRef::Layered { tiles, outside } => {
            format!("{{\"kind\":\"layered\",\"tiles\":[{}],\"outside_m\":{outside}}}", tiles.iter().map(hex).collect::<Vec<_>>().join(","))
        }
        TerrainRef::Country { root, coarse } => {
            let names: Vec<_> = [Some(root), coarse.as_ref()].into_iter().flatten().map(hex).collect();
            format!("{{\"kind\":\"country\",\"tiles\":[{}]}}", names.join(","))
        }
    };
    let source = match source {
        Source::Policy { policy, seed, ticks, control_stride, randomized } => {
            let ranges = match (randomized, kind) {
                (false, _) => "null".to_string(),
                (true, Kind::C172) => format!("{{{}}}", C172Ranges::DEFAULT.json()),
                (true, Kind::Sr71) => format!("{{{}}}", Sr71Ranges::DEFAULT.json()),
            };
            format!(
                "{{\"kind\":\"policy\",\"policy\":\"{}\",\"seed\":{seed},\"ticks\":{ticks},\"control_stride\":{control_stride},\"randomized\":{randomized},\"ranges\":{ranges},\"prng\":\"SplitMix64; episode seed = output index+1 of the stream seeded with seed; its first two outputs seed the start/scenario draw and the pilot\"}}",
                policy.name()
            )
        }
        Source::Log { name, recorded_fingerprint, verdict } => format!(
            "{{\"kind\":\"log\",\"name\":{},\"recorded_fingerprint\":\"{recorded_fingerprint:016x}\",\"replay\":\"{}\"}}",
            json_string(name),
            if *verdict == Verdict::Match { "match" } else { "diverged" }
        ),
    };
    let columns = cols
        .iter()
        .enumerate()
        .map(|(i, c)| {
            format!(
                "{{\"index\":{i},\"name\":{},\"group\":\"{}\",\"unit\":{},\"frame\":{}}}",
                json_string(&c.name),
                c.group,
                json_string(c.unit),
                json_string(c.frame)
            )
        })
        .collect::<Vec<_>>()
        .join(",\n");
    let episodes_json = episodes.iter().map(|e| e.json()).collect::<Vec<_>>().join(",\n");
    format!(
        "{{\"format\":\"{FORMAT}\",\n\"data\":{{\"file\":{},\"dtype\":\"<f8\",\"order\":\"row-major\",\"rows\":{rows},\"cols\":{}}},\n\"core\":{{\"version\":\"{}\",\"build\":{},\"snapshot_schema\":{},\"log_format\":{},\"tick_hz\":{hz}}},\n\"vehicle\":\"{}\",\n\"terrain\":{terrain},\n\"source\":{source},\n\"stride\":{stride},\n\"ticks\":{ticks},\n\"row\":\"One row every stride ticks from tick 0. state.* is the integrated rigid-body state and stores at the row's tick; obs.* is the core's snapshot at that tick as the pilot saw it (specific_force_*, trim and throttle reflect the controls held coming into the tick); action.* is the controls on the wire applied from that tick on. Angles are radians, everything else SI unless the unit says otherwise. Each episode's fingerprint is the sealed fingerprint of its state at end_tick: its log replays to it.\",\n\"columns\":[\n{columns}\n],\n\"linearization\":{linearization},\n\"schema\":{},\n\"episodes\":[\n{episodes_json}\n]}}\n",
        json_string(file),
        cols.len(),
        snapshot::CORE_VERSION,
        json_string(build),
        snapshot::SCHEMA_VERSION,
        crate::log::FORMAT,
        kind.name(),
        snapshot::schema_json(hz, &[]),
    )
}
