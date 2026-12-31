//! The flight log: a self-describing, line-oriented text record of everything needed to
//! re-fly a flight exactly. Parsed into a typed value once; replay never re-validates.
//!
//! ```text
//! simlog 4
//! core 0.4.0 9f1c2ab4
//! hz 120
//! vehicle sr71
//! terrain layered 3fa9c1d200b7e655,77aa01c3e0b7e601 0
//! spawn airborne 41.07555311 -73.71330558 150 21000 900
//! fuel 0 2700 5883 7330 4332 5239 3452 3184
//! power 0.75
//! epoch 2026-11-25T17:00:00Z
//! row 0 0 0 0 0 750 750 0 0 0 0 0 1
//! end 7200 192d035fc0249837
//! ```
//! `vehicle` is `c172` or `sr71`; rows carry that vehicle's controls in the schema's order (thirteen for the C172,
//! twelve for the SR-71). Format 2 and 3 C172 rows carry the six legacy controls (pitch, roll, yaw, trim, throttle,
//! one brake for both wheels); they read with every other control at its neutral position. `fuel` (kg per tank, 1A 1 2 3 4 5 6A 6B) is required for an SR-71 and `power`
//! (the engines' initial power state, 0..1) optional; neither is allowed for a C172.
//! `terrain` is `tile <fingerprint>`, `level <metres above the ellipsoid>`, or `layered <fingerprints, finest
//! first, comma-separated> <metres above the ellipsoid outside every tile>`, or `country <root> [<coarse tile>]` (`country`: the ground
//! of the whole country, named by the fingerprint of its index).
//! `spawn` is `parked <lat> <lon> <heading>` or `airborne <lat> <lon> <heading> <height m> <speed m/s>`.
//! `epoch` is optional: the UTC instant of tick zero. Physics ignores it today; the sky does not.
//! `scenario <directive>` (format 4, C172 only, any number): the flight's scenario, line by line in the grammar of
//! `c172::scenario` (weather, loading, surface, failures). Without any, the scenario is calm and standard.
//! A `row` is the tick at which the controls changed, then the controls in their wire units.
//! `set <tick> <item> <value>` (format 5, C172 only, any number, ticks not decreasing): the pilot or an instructor set
//! a panel item or a failure (`c172::settable`: `master_battery`, `com1_standby`, `fail.vacuum`, ...) before that
//! tick's step, in the order the lines are written.
//!
//! Version 2 logs (C172 only, no fuel, no layered terrain) are still read.
use crate::c172::scenario::Scenario;
use crate::controls::{ControlError, Controls};
use crate::country::{Cell, Country};
use crate::env::{GeoError, Geodetic};
use crate::num::Angle;
use crate::session::{Kind, Session, SessionError, Sr71Start};
use crate::sim::SimError;
use crate::snapshot::Provenance;
use crate::sr71::{self, FuelLoad};
use crate::terrain::{Terrain, Tile};
use crate::time::TimeError;
use crate::world::Spawn;

pub const FORMAT: u32 = 5;
/// Older formats this reader still accepts.
pub const READS: [u32; 4] = [2, 3, 4, 5];

#[derive(Clone, Debug, PartialEq)]
pub enum LogError {
    Empty,
    NotALog,
    UnsupportedFormat(u32),
    Malformed {
        line: usize,
        expected: &'static str,
    },
    UnknownKeyword {
        line: usize,
    },
    Duplicate {
        line: usize,
        keyword: &'static str,
    },
    Missing(&'static str),
    UnknownVehicle(String),
    /// A keyword that this vehicle or format version does not take.
    NotForThisVehicle {
        line: usize,
        keyword: &'static str,
    },
    Place {
        line: usize,
        error: GeoError,
    },
    Controls {
        line: usize,
        error: ControlError,
    },
    Fuel {
        line: usize,
    },
    /// A scenario directive the scenario grammar rejects (`c172::scenario`); `line` is the log's line.
    Scenario {
        line: usize,
        expected: &'static str,
    },
    FirstRowNotAtTickZero,
    RowsNotAscending {
        line: usize,
    },
    /// A `set` line naming no item, with a value the item cannot take, or out of tick order.
    Set {
        line: usize,
    },
    EndBeforeLastRow,
    Timestep(TimeError),
}

/// Which ground a flight was flown over. A tile is named by fingerprint, not carried in the log.
#[derive(Clone, Debug, PartialEq)]
pub enum TerrainRef {
    Level { elevation: f64 },
    Tile { fingerprint: u64 },
    Layered { tiles: Vec<u64>, outside: f64 },
    Country { root: u64, coarse: Option<u64> },
}

/// The vehicle and how it started, with its control rows.
#[derive(Clone, Debug, PartialEq)]
#[allow(clippy::large_enum_variant)] // one per log read
pub enum Flight {
    C172 { scenario: Scenario, rows: Vec<(u64, Controls)>, sets: Vec<(u64, usize, i32)> },
    Sr71 { start: Sr71Start, rows: Vec<(u64, sr71::controls::Controls)> },
}

impl Flight {
    pub fn kind(&self) -> Kind {
        match self {
            Flight::C172 { .. } => Kind::C172,
            Flight::Sr71 { .. } => Kind::Sr71,
        }
    }
    pub fn row_count(&self) -> usize {
        match self {
            Flight::C172 { rows, .. } => rows.len(),
            Flight::Sr71 { rows, .. } => rows.len(),
        }
    }
    fn ticks(&self) -> Vec<u64> {
        match self {
            Flight::C172 { rows, .. } => rows.iter().map(|r| r.0).collect(),
            Flight::Sr71 { rows, .. } => rows.iter().map(|r| r.0).collect(),
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Log {
    pub format: u32,
    pub core_version: String,
    /// Identifier of the exact build that flew the flight; `-` when unknown.
    pub build: String,
    pub hz: u32,
    pub terrain: TerrainRef,
    pub at: Geodetic,
    pub heading: Angle,
    pub spawn: Spawn,
    /// UTC instant of tick zero, as written (`YYYY-MM-DDTHH:MM:SSZ`), when the host recorded one.
    pub epoch: Option<String>,
    /// Control changes in ascending tick order, starting at tick zero.
    pub flight: Flight,
    pub end_tick: u64,
    pub end_fingerprint: u64,
}

fn number<T: core::str::FromStr>(word: Option<&str>, line: usize, expected: &'static str) -> Result<T, LogError> {
    word.and_then(|w| w.parse().ok()).ok_or(LogError::Malformed { line, expected })
}

fn finite(word: Option<&str>, line: usize, expected: &'static str) -> Result<f64, LogError> {
    number::<f64>(word, line, expected).and_then(|x| if x.is_finite() { Ok(x) } else { Err(LogError::Malformed { line, expected }) })
}

fn hex(word: Option<&str>, line: usize, expected: &'static str) -> Result<u64, LogError> {
    word.and_then(|h| u64::from_str_radix(h, 16).ok()).ok_or(LogError::Malformed { line, expected })
}

/// `YYYY-MM-DDTHH:MM:SSZ`, digits where digits belong.
fn is_utc_stamp(s: &str) -> bool {
    let shape = b"dddd-dd-ddTdd:dd:ddZ";
    s.len() == shape.len() && s.bytes().zip(shape).all(|(c, want)| if *want == b'd' { c.is_ascii_digit() } else { c == *want })
}

fn once<T>(slot: &mut Option<T>, value: T, line: usize, keyword: &'static str) -> Result<(), LogError> {
    match slot.replace(value) {
        None => Ok(()),
        Some(_) => Err(LogError::Duplicate { line, keyword }),
    }
}

impl Log {
    pub fn parse(text: &str) -> Result<Log, LogError> {
        let mut lines = text.lines().enumerate().map(|(i, l)| (i + 1, l.trim())).filter(|(_, l)| !l.is_empty());
        let (_, head) = lines.next().ok_or(LogError::Empty)?;
        let mut words = head.split_whitespace();
        if words.next() != Some("simlog") {
            return Err(LogError::NotALog);
        }
        let format = number::<u32>(words.next(), 1, "format number")?;
        if !READS.contains(&format) {
            return Err(LogError::UnsupportedFormat(format));
        }

        let (mut core, mut hz, mut vehicle, mut terrain, mut place, mut end, mut epoch) = (None, None, None, None, None, None, None);
        type Seen<T> = Option<(usize, T)>;
        let (mut fuel, mut power): (Seen<FuelLoad>, Seen<f64>) = (None, None);
        let mut raw_rows: Vec<(usize, u64, Vec<i32>)> = Vec::new();
        let mut scenario_lines: Vec<(usize, String)> = Vec::new();
        let mut sets: Vec<(usize, u64, usize, i32)> = Vec::new();
        for (line, text) in lines {
            let mut w = text.split_whitespace();
            match w.next() {
                Some("core") => {
                    let version = w.next().ok_or(LogError::Malformed { line, expected: "core version" })?;
                    once(&mut core, (version.to_string(), w.next().unwrap_or("-").to_string()), line, "core")?;
                }
                Some("hz") => once(&mut hz, number::<u32>(w.next(), line, "tick rate")?, line, "hz")?,
                Some("vehicle") => {
                    let name = w.next().ok_or(LogError::Malformed { line, expected: "vehicle name" })?;
                    once(&mut vehicle, name.to_string(), line, "vehicle")?;
                }
                Some("terrain") => {
                    let what = match w.next() {
                        Some("level") => TerrainRef::Level { elevation: finite(w.next(), line, "elevation")? },
                        Some("tile") => TerrainRef::Tile { fingerprint: hex(w.next(), line, "hex tile fingerprint")? },
                        Some("layered") if format >= 3 => {
                            let list = w.next().ok_or(LogError::Malformed { line, expected: "tile fingerprints" })?;
                            let tiles =
                                list.split(',').map(|h| hex(Some(h), line, "hex tile fingerprint")).collect::<Result<Vec<_>, _>>()?;
                            TerrainRef::Layered { tiles, outside: finite(w.next(), line, "height outside the tiles")? }
                        }
                        Some("country") if format >= 4 => {
                            let root = hex(w.next(), line, "hex root of the country's index")?;
                            let coarse = match w.next() {
                                Some(f) => Some(hex(Some(f), line, "hex fingerprint of the coarse tile")?),
                                None => None,
                            };
                            TerrainRef::Country { root, coarse }
                        }
                        _ => return Err(LogError::Malformed { line, expected: "level, tile, layered or country" }),
                    };
                    once(&mut terrain, what, line, "terrain")?;
                }
                Some("spawn") => {
                    let kind = w.next();
                    let lat = finite(w.next(), line, "latitude")?;
                    let lon = finite(w.next(), line, "longitude")?;
                    let heading = finite(w.next(), line, "heading")?;
                    let how = match kind {
                        Some("parked") => Spawn::Parked,
                        Some("airborne") => {
                            let (height, speed) = (finite(w.next(), line, "height")?, finite(w.next(), line, "speed")?);
                            Spawn::airborne(height, speed)
                                .map_err(|_| LogError::Malformed { line, expected: "positive height and speed" })?
                        }
                        _ => return Err(LogError::Malformed { line, expected: "parked or airborne" }),
                    };
                    let at = Geodetic::parse(lat, lon).map_err(|error| LogError::Place { line, error })?;
                    once(&mut place, (at, Angle::from_degrees(heading), how), line, "spawn")?;
                }
                Some("fuel") if format >= 3 => {
                    let mut kg = [0.0; sr71::fuel::TANKS];
                    for slot in &mut kg {
                        *slot = finite(w.next(), line, "fuel in each tank, kg")?;
                    }
                    let load = FuelLoad::parse(kg).map_err(|_| LogError::Fuel { line })?;
                    once(&mut fuel, (line, load), line, "fuel")?;
                }
                Some("power") if format >= 3 => {
                    let p = finite(w.next(), line, "power state 0..1")?;
                    if !(0.0..=1.0).contains(&p) {
                        return Err(LogError::Malformed { line, expected: "power state 0..1" });
                    }
                    once(&mut power, (line, p), line, "power")?;
                }
                Some("scenario") if format >= 4 => {
                    let rest = text.trim_start_matches("scenario").trim();
                    scenario_lines.push((line, rest.to_string()));
                }
                Some("epoch") => {
                    let stamp = w
                        .next()
                        .filter(|s| is_utc_stamp(s))
                        .ok_or(LogError::Malformed { line, expected: "UTC time like 2026-11-25T17:00:00Z" })?;
                    once(&mut epoch, stamp.to_string(), line, "epoch")?;
                }
                Some("row") => {
                    let tick: u64 = number(w.next(), line, "tick")?;
                    let values = w.map(|x| number::<i32>(Some(x), line, "integer controls")).collect::<Result<Vec<_>, _>>()?;
                    match raw_rows.last() {
                        None if tick != 0 => return Err(LogError::FirstRowNotAtTickZero),
                        Some((_, prev, _)) if tick <= *prev => return Err(LogError::RowsNotAscending { line }),
                        _ => raw_rows.push((line, tick, values)),
                    }
                }
                Some("set") if format >= 5 => {
                    let tick: u64 = number(w.next(), line, "tick")?;
                    let item = w.next().and_then(crate::c172::settable).ok_or(LogError::Set { line })?;
                    let value: i32 = number(w.next(), line, "integer value")?;
                    if item < crate::c172::panel::COUNT && crate::c172::panel::Panel::valid(item, value).is_err() {
                        return Err(LogError::Set { line });
                    }
                    if sets.last().is_some_and(|(_, t, _, _)| tick < *t) {
                        return Err(LogError::Set { line });
                    }
                    sets.push((line, tick, item, value));
                }
                Some("end") => {
                    let tick: u64 = number(w.next(), line, "end tick")?;
                    once(&mut end, (tick, hex(w.next(), line, "hex fingerprint")?), line, "end")?;
                }
                _ => return Err(LogError::UnknownKeyword { line }),
            }
        }

        let (core_version, build) = core.ok_or(LogError::Missing("core"))?;
        let hz = hz.ok_or(LogError::Missing("hz"))?;
        let vehicle = vehicle.ok_or(LogError::Missing("vehicle"))?;
        let terrain = terrain.ok_or(LogError::Missing("terrain"))?;
        let (at, heading, spawn) = place.ok_or(LogError::Missing("spawn"))?;
        let (end_tick, end_fingerprint) = end.ok_or(LogError::Missing("end"))?;
        let kind = match Kind::parse(&vehicle) {
            Some(Kind::C172) => Kind::C172,
            Some(Kind::Sr71) if format >= 3 => Kind::Sr71,
            Some(Kind::Sr71) | None => return Err(LogError::UnknownVehicle(vehicle)),
        };
        if hz == 0 {
            return Err(LogError::Timestep(TimeError::BadTimestep));
        }
        let flight = match kind {
            Kind::C172 => {
                if let Some((line, _)) = fuel {
                    return Err(LogError::NotForThisVehicle { line, keyword: "fuel" });
                }
                if let Some((line, _)) = power {
                    return Err(LogError::NotForThisVehicle { line, keyword: "power" });
                }
                let text = scenario_lines.iter().map(|(_, l)| l.as_str()).collect::<Vec<_>>().join("\n");
                let scenario = crate::atmos::parse_scenario(&text).map_err(|e| LogError::Scenario {
                    line: scenario_lines.get(e.line.saturating_sub(1)).map_or(0, |(l, _)| *l),
                    expected: e.expected,
                })?;
                let rows = raw_rows
                    .into_iter()
                    .map(|(line, tick, values)| {
                        let parsed = if format >= 4 {
                            let raw: [i32; crate::controls::COUNT] =
                                values.try_into().map_err(|_| LogError::Malformed { line, expected: "thirteen control values" })?;
                            Controls::parse(raw)
                        } else {
                            let raw: [i32; 6] =
                                values.try_into().map_err(|_| LogError::Malformed { line, expected: "six control values" })?;
                            Controls::parse_legacy(raw)
                        };
                        Ok((tick, parsed.map_err(|error| LogError::Controls { line, error })?))
                    })
                    .collect::<Result<Vec<_>, LogError>>()?;
                Flight::C172 { scenario, rows, sets: sets.iter().map(|(_, t, i, v)| (*t, *i, *v)).collect() }
            }
            Kind::Sr71 => {
                if let Some((line, _)) = scenario_lines.first() {
                    return Err(LogError::NotForThisVehicle { line: *line, keyword: "scenario" });
                }
                if let Some((line, ..)) = sets.first() {
                    return Err(LogError::NotForThisVehicle { line: *line, keyword: "set" });
                }
                let (_, fuel) = fuel.ok_or(LogError::Missing("fuel"))?;
                let power = power.map_or(0.0, |(_, p)| p);
                let rows = raw_rows
                    .into_iter()
                    .map(|(line, tick, values)| {
                        let raw: [i32; sr71::controls::COUNT] =
                            values.try_into().map_err(|_| LogError::Malformed { line, expected: "twelve control values" })?;
                        Ok((tick, sr71::controls::Controls::parse(raw).map_err(|error| LogError::Controls { line, error })?))
                    })
                    .collect::<Result<Vec<_>, LogError>>()?;
                Flight::Sr71 { start: Sr71Start { fuel, power }, rows }
            }
        };
        match flight.ticks().last() {
            None => return Err(LogError::Missing("row")),
            Some(last) if end_tick < *last => return Err(LogError::EndBeforeLastRow),
            Some(_) => {}
        }
        Ok(Log { format, core_version, build, hz, terrain, at, heading, spawn, epoch, flight, end_tick, end_fingerprint })
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Verdict {
    /// The replay ended in exactly the recorded state.
    Match,
    Diverged {
        recorded: u64,
        replayed: u64,
    },
}

#[derive(Clone, Debug, PartialEq)]
pub enum ReplayError {
    /// The log was flown over a terrain tile, and none was supplied.
    TerrainNeeded {
        fingerprint: u64,
    },
    /// The supplied tile is not the one the flight was flown over.
    WrongTerrain {
        wanted: u64,
        given: u64,
    },
    Timestep(TimeError),
    Session(SessionError),
    Sim(SimError),
    /// A logged `set` the session refused.
    Set {
        tick: u64,
    },
}

/// Where a replay ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Ended {
    pub tick: u64,
    pub fingerprint: u64,
}

/// Re-fly a log from its spawn to its end tick. `tiles` must hold every tile the log names, in any order.
/// A flight over the country needs `replay_over`.
pub fn replay(log: &Log, tiles: &[Tile]) -> Result<(Ended, Verdict), ReplayError> {
    replay_over(log, tiles, None, &mut |_, _| false)
}

/// `replay`, with the country a log may name. Its tiles may be loaded before, or when the flight comes to them: `load`
/// is asked for a cell the flight has reached and has not got, and says whether it loaded it.
pub fn replay_over(
    log: &Log,
    tiles: &[Tile],
    country: Option<&Country>,
    load: &mut dyn FnMut(&Country, Cell) -> bool,
) -> Result<(Ended, Verdict), ReplayError> {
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
        TerrainRef::Country { root, coarse } => match country {
            Some(c) if c.root() == *root => Terrain::Country(match coarse {
                Some(f) => c.clone().with_coarse(find(*f)?),
                None => c.clone(),
            }),
            Some(c) => return Err(ReplayError::WrongTerrain { wanted: *root, given: c.root() }),
            None => return Err(ReplayError::TerrainNeeded { fingerprint: *root }),
        },
    };
    let ends = |ticks: Vec<u64>| ticks.into_iter().skip(1).chain([log.end_tick]).collect::<Vec<_>>();
    let mut supply = |cell: Cell| country.is_some_and(|c| load(c, cell));
    let mut session = loop {
        let ground = terrain.clone();
        let started = match &log.flight {
            Flight::C172 { scenario, .. } => Session::c172(ground, log.at, log.heading, log.spawn, scenario, log.hz, Provenance::Replayed),
            Flight::Sr71 { start, .. } => Session::sr71(ground, log.at, log.heading, log.spawn, *start, log.hz, Provenance::Replayed),
        };
        match started {
            Err(SessionError::GroundWanted(cell)) if supply(cell) => {}
            other => break other.map_err(ReplayError::Session)?,
        }
    };
    // A step over ground that is not loaded was not flown: load it, and go on from that step.
    let mut fly = |session: &mut Session, until: u64, step: &dyn Fn(&mut Session, u64) -> Result<(), SimError>| loop {
        match step(session, until - session.tick().0) {
            Err(SimError::GroundWanted { cell, .. }) if supply(cell) => {}
            other => return other.map_err(ReplayError::Sim),
        }
    };
    let until = ends(log.flight.ticks());
    match &log.flight {
        Flight::C172 { rows, sets, .. } => {
            // Advance row by row, stopping at each `set` to apply it before its tick's step.
            let mut next_set = sets.iter().peekable();
            for ((from, controls), until) in rows.iter().zip(until) {
                let mut at = *from;
                loop {
                    while let Some((_, item, value)) = next_set.next_if(|(t, _, _)| *t <= at) {
                        session.set(*item, *value).map_err(|_| ReplayError::Set { tick: at })?;
                    }
                    let stop = next_set.peek().map_or(until, |(t, _, _)| (*t).min(until));
                    fly(&mut session, stop, &|s, n| s.advance(controls, n))?;
                    at = stop;
                    if at >= until {
                        break;
                    }
                }
            }
            for (t, item, value) in next_set {
                if *t <= log.end_tick {
                    session.set(*item, *value).map_err(|_| ReplayError::Set { tick: *t })?;
                }
            }
        }
        Flight::Sr71 { rows, .. } => {
            for ((_, controls), until) in rows.iter().zip(until) {
                fly(&mut session, until, &|s, n| s.advance_sr71(controls, n))?;
            }
        }
    }
    let replayed = session.fingerprint();
    let verdict =
        if replayed == log.end_fingerprint { Verdict::Match } else { Verdict::Diverged { recorded: log.end_fingerprint, replayed } };
    Ok((Ended { tick: session.tick().0, fingerprint: replayed }, verdict))
}
