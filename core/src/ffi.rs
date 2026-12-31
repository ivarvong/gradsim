//! The WebAssembly boundary: numbers in, numbers out, one session behind it.
//! Hosts learn the snapshot layout, control order and return codes from `sim_schema`.
#![allow(unsafe_code)] // `#[no_mangle]` exports only; there is no unsafe block in this crate.
use crate::c172::scenario::Scenario;
use crate::controls::Controls;
use crate::country::Country;
use crate::env::Geodetic;
use crate::nav;
use crate::num::Angle;
use crate::orbit::{self, OrbitError};
use crate::session::{AdvanceError, Kind, Session, SessionError, Sr71Start, TICK_HZ};
use crate::sim::SimError;
use crate::snapshot::{schema_json, to_wire, Provenance};
use crate::sr71::FuelLoad;
use crate::terrain::{Terrain, Tile};
use crate::world::Spawn;
use core::cell::RefCell;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Code {
    Ok,
    NotInitialised,
    BadPlace,
    BadProvenance,
    BadControls,
    Diverged,
    BadTerrain,
    BadTicks,
    BadSpawn,
    BadVehicle,
    BadFuel,
    BadScenario,
    BadState,
    BadSet,
    GroundWanted,
}

const CODES: [(Code, &str); 15] = [
    (Code::Ok, "ok"),
    (Code::NotInitialised, "sim_init has not been called"),
    (Code::BadPlace, "spawn coordinates rejected"),
    (Code::BadProvenance, "unknown provenance code"),
    (Code::BadControls, "control value out of range"),
    (Code::Diverged, "integration diverged"),
    (Code::BadTerrain, "terrain data rejected"),
    (Code::BadTicks, "tick count is negative"),
    (Code::BadSpawn, "airborne spawn height or speed rejected"),
    (Code::BadVehicle, "unknown vehicle, or controls for another vehicle"),
    (Code::BadFuel, "fuel load or power rejected"),
    (Code::BadScenario, "scenario rejected"),
    (Code::BadState, "saved state rejected (another vehicle, core build, terrain, scenario, anchor or tick rate, or not a saved state)"),
    (Code::BadSet, "panel item or failure unknown, its value out of range, or the vehicle has no such panel"),
    (Code::GroundWanted, "the ground here is not loaded: load what sim_terrain_wanted lists and step again"),
];

fn code(c: Code) -> u32 {
    CODES.iter().position(|(x, _)| *x == c).map_or(u32::MAX, |i| i as u32)
}

thread_local! {
    static SESSION: RefCell<Option<Session>> = const { RefCell::new(None) };
    static TERRAIN: RefCell<Terrain> = const { RefCell::new(Terrain::Level { elevation: 0.0 }) };
    static INBOX: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    /// Coarser tiles and the level height outside every tile: when set, sessions use the layered chain.
    static COARSE: RefCell<Vec<Tile>> = const { RefCell::new(Vec::new()) };
    static OUTSIDE: RefCell<Option<f64>> = const { RefCell::new(None) };
    static VEHICLE: RefCell<Kind> = const { RefCell::new(Kind::C172) };
    static START: RefCell<Option<Sr71Start>> = const { RefCell::new(None) };
    static SCENARIO: RefCell<Option<Scenario>> = const { RefCell::new(None) };
    static CONTROLS: RefCell<[i32; CONTROL_CAPACITY]> = const { RefCell::new([0; CONTROL_CAPACITY]) };
    static WIRE: RefCell<Vec<f64>> = const { RefCell::new(Vec::new()) };
    static OUTBOX: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    /// The build the host named (`sim_build`): the hash of this binary, which only the host can take.
    static BUILD: RefCell<Option<u64>> = const { RefCell::new(None) };
    static SCHEMA: String = schema_json(TICK_HZ, &CODES.map(|(_, label)| label));
}

fn publish(session: &Session) {
    let wire = to_wire(&session.snapshot());
    WIRE.with(|w| {
        let mut buf = w.borrow_mut();
        buf.clear();
        buf.extend_from_slice(&wire);
    });
    PANEL.with(|p| {
        let mut buf = p.borrow_mut();
        buf.clear();
        if let Some(panel) = session.panel() {
            buf.extend_from_slice(&panel.values);
        }
    });
}

thread_local! {
    /// The C172's panel items' positions after the last call that changed the session (schema `panel` order).
    static PANEL: RefCell<Vec<i32>> = const { RefCell::new(Vec::new()) };
}

/// Set a panel item or failure (index in the schema's `settable` list) to `value`, now, between ticks. The host
/// records it in its log as `set <tick> <name> <value>`.
#[no_mangle]
pub extern "C" fn sim_set(index: u32, value: i32) -> u32 {
    SESSION.with(|cell| {
        let mut guard = cell.borrow_mut();
        let Some(session) = guard.as_mut() else {
            return code(Code::NotInitialised);
        };
        let outcome = session.set(index as usize, value);
        publish(session);
        match outcome {
            Ok(()) => code(Code::Ok),
            Err(_) => code(Code::BadSet),
        }
    })
}

/// The panel's positions (i32 each, the schema's `panel` order; empty for a vehicle without one).
#[no_mangle]
pub extern "C" fn sim_panel_ptr() -> *const i32 {
    PANEL.with(|p| p.borrow().as_ptr())
}

#[no_mangle]
pub extern "C" fn sim_panel_len() -> u32 {
    PANEL.with(|p| p.borrow().len() as u32)
}

/// Reserve `len` bytes for the host to write a file into, and return where to write them.
#[no_mangle]
pub extern "C" fn sim_inbox(len: u32) -> *mut u8 {
    INBOX.with(|b| {
        let mut buf = b.borrow_mut();
        buf.clear();
        buf.resize(len as usize, 0);
        buf.as_mut_ptr()
    })
}

/// Use the terrain tile the host wrote into the inbox for every later `sim_init`.
#[no_mangle]
pub extern "C" fn sim_terrain_tile() -> u32 {
    let parsed = INBOX.with(|b| Tile::parse(&b.borrow()));
    INBOX.with(|b| *b.borrow_mut() = Vec::new());
    match parsed {
        Ok(tile) => {
            TERRAIN.with(|t| *t.borrow_mut() = Terrain::Tile(tile));
            code(Code::Ok)
        }
        Err(_) => code(Code::BadTerrain),
    }
}

/// Use level ground at `elevation_m` above the ellipsoid for every later `sim_init`.
#[no_mangle]
pub extern "C" fn sim_terrain_level(elevation_m: f64) -> u32 {
    if !elevation_m.is_finite() {
        return code(Code::BadTerrain);
    }
    TERRAIN.with(|t| *t.borrow_mut() = Terrain::Level { elevation: elevation_m });
    code(Code::Ok)
}

/// Use the whole country's ground, by the index the host wrote into the inbox (`country`), for every later `sim_init`.
/// Its tiles come one at a time through `sim_terrain_country_tile`, before a flight or during it; a tile given to
/// `sim_terrain_coarse_tile` is the ground of the cells that have not been made.
#[no_mangle]
pub extern "C" fn sim_terrain_country() -> u32 {
    let parsed = INBOX.with(|b| Country::parse(&core::mem::take(&mut *b.borrow_mut())));
    match parsed {
        Ok(country) => {
            TERRAIN.with(|t| *t.borrow_mut() = Terrain::Country(country));
            code(Code::Ok)
        }
        Err(_) => code(Code::BadTerrain),
    }
}

/// Take in the country's tile the host wrote into the inbox, for the flight under way and for later ones. Refused unless
/// the index names it, at its place and with its contents.
#[no_mangle]
pub extern "C" fn sim_terrain_country_tile() -> u32 {
    let bytes = INBOX.with(|b| core::mem::take(&mut *b.borrow_mut()));
    TERRAIN.with(|t| match &*t.borrow() {
        Terrain::Country(c) if c.load(&bytes).is_ok() => code(Code::Ok),
        _ => code(Code::BadTerrain),
    })
}

/// The cells of the country the flight has asked for and has not got, into the outbox: `[[row,column],...]`.
#[no_mangle]
pub extern "C" fn sim_terrain_wanted() -> u32 {
    let list = TERRAIN.with(|t| match &*t.borrow() {
        Terrain::Country(c) => c.wanted(),
        _ => Vec::new(),
    });
    let text = list.iter().map(|c| format!("[{},{}]", c.row, c.column)).collect::<Vec<_>>().join(",");
    OUTBOX.with(|o| *o.borrow_mut() = format!("[{text}]").into_bytes());
    code(Code::Ok)
}

/// Let go of the country's tiles more than `cells` cells from a point. It frees memory and changes no flight.
#[no_mangle]
pub extern "C" fn sim_terrain_keep(lat_deg: f64, lon_deg: f64, cells: u32) -> u32 {
    TERRAIN.with(|t| {
        if let Terrain::Country(c) = &*t.borrow() {
            c.keep_near(lat_deg, lon_deg, cells.min(i16::MAX as u32) as i16);
        }
    });
    code(Code::Ok)
}

fn init(lat_deg: f64, lon_deg: f64, heading_deg: f64, how: Spawn, provenance: u32) -> u32 {
    let Ok(at) = Geodetic::parse(lat_deg, lon_deg) else {
        return code(Code::BadPlace);
    };
    if !heading_deg.is_finite() {
        return code(Code::BadPlace);
    }
    let Some(provenance) = Provenance::parse(provenance) else {
        return code(Code::BadProvenance);
    };
    let base = TERRAIN.with(|t| t.borrow().clone());
    let terrain = match (OUTSIDE.with(|o| *o.borrow()), base) {
        (_, Terrain::Country(country)) => match COARSE.with(|c| c.borrow().first().cloned()) {
            Some(tile) => Terrain::Country(country.with_coarse(tile)),
            None => Terrain::Country(country),
        },
        (None, base) => base,
        (Some(outside), Terrain::Tile(tile)) => {
            Terrain::Layered { tiles: [tile].into_iter().chain(COARSE.with(|c| c.borrow().clone())).collect(), outside }
        }
        (Some(outside), Terrain::Level { .. } | Terrain::Layered { .. }) => {
            Terrain::Layered { tiles: COARSE.with(|c| c.borrow().clone()), outside }
        }
    };
    let heading = Angle::from_degrees(heading_deg);
    let session = match VEHICLE.with(|v| *v.borrow()) {
        Kind::C172 => {
            let scenario = SCENARIO.with(|s| s.borrow().clone()).unwrap_or_default();
            Session::c172(terrain, at, heading, how, &scenario, TICK_HZ, provenance).map_err(|e| match e {
                SessionError::GroundWanted(_) => Code::GroundWanted,
                _ => Code::Diverged,
            })
        }
        Kind::Sr71 => {
            let start = START.with(|s| *s.borrow()).unwrap_or(Sr71Start { fuel: FuelLoad::full(), power: 0.0 });
            Session::sr71(terrain, at, heading, how, start, TICK_HZ, provenance).map_err(|e| match e {
                SessionError::GroundWanted(_) => Code::GroundWanted,
                _ => Code::BadVehicle,
            })
        }
    };
    let mut session = match session {
        Ok(s) => s,
        Err(c) => return code(c),
    };
    if let Some(build) = BUILD.with(|b| *b.borrow()) {
        session.set_build(build);
    }
    publish(&session);
    SESSION.with(|s| *s.borrow_mut() = Some(session));
    code(Code::Ok)
}

/// Also use a coarser tile the host wrote into the inbox, where the finer tiles do not reach. Coarse tiles
/// are consulted in the order given, after the main tile; they take effect once `sim_terrain_outside` is set.
#[no_mangle]
pub extern "C" fn sim_terrain_coarse_tile() -> u32 {
    let parsed = INBOX.with(|b| Tile::parse(&b.borrow()));
    INBOX.with(|b| *b.borrow_mut() = Vec::new());
    match parsed {
        Ok(tile) => {
            COARSE.with(|c| c.borrow_mut().push(tile));
            code(Code::Ok)
        }
        Err(_) => code(Code::BadTerrain),
    }
}

/// Outside every tile, level ground `elevation_m` above the ellipsoid. Setting this switches later sessions to
/// the layered chain: tile, else coarse tiles, else this level.
#[no_mangle]
pub extern "C" fn sim_terrain_outside(elevation_m: f64) -> u32 {
    if !elevation_m.is_finite() {
        return code(Code::BadTerrain);
    }
    OUTSIDE.with(|o| *o.borrow_mut() = Some(elevation_m));
    code(Code::Ok)
}

/// Choose the vehicle for later `sim_init` calls: an index into the schema's `vehicles`.
#[no_mangle]
pub extern "C" fn sim_vehicle(index: u32) -> u32 {
    match Kind::ALL.get(index as usize) {
        Some(k) => {
            VEHICLE.with(|v| *v.borrow_mut() = *k);
            code(Code::Ok)
        }
        None => code(Code::BadVehicle),
    }
}

/// The SR-71's fuel for later inits, kg per tank (1A 1 2 3 4 5 6A 6B), and its engines' power state (0..1)
/// when spawned airborne.
#[no_mangle]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn sim_sr71_start(t1a: f64, t1: f64, t2: f64, t3: f64, t4: f64, t5: f64, t6a: f64, t6b: f64, power: f64) -> u32 {
    let Ok(fuel) = FuelLoad::parse([t1a, t1, t2, t3, t4, t5, t6a, t6b]) else {
        return code(Code::BadFuel);
    };
    if !(0.0..=1.0).contains(&power) {
        return code(Code::BadFuel);
    }
    START.with(|s| *s.borrow_mut() = Some(Sr71Start { fuel, power }));
    code(Code::Ok)
}

/// Use the scenario the host wrote into the inbox (UTF-8 directives, one per line; empty for calm and standard)
/// for every later C172 `sim_init`. On error the previous scenario stays.
#[no_mangle]
pub extern "C" fn sim_scenario() -> u32 {
    let parsed = INBOX.with(|b| core::str::from_utf8(&b.borrow()).ok().map(crate::atmos::parse_scenario));
    INBOX.with(|b| *b.borrow_mut() = Vec::new());
    match parsed {
        Some(Ok(scenario)) => {
            SCENARIO.with(|s| *s.borrow_mut() = Some(scenario));
            code(Code::Ok)
        }
        Some(Err(_)) | None => code(Code::BadScenario),
    }
}

/// The session's convective weather for the renderer (web/wx/thermals.js), as UTF-8 JSON in the outbox:
/// `{"seed":"<u64>","wstar":m/s,"zi":m,"drift":[north,east m/s],"origin":[lat,lon deg],"elevation":m MSL,
/// "cloud_base":m MSL}`, or `null` when the air has no thermals (calm standard air, no `wx thermals`, or the sun too
/// weak). `cloud_base` is the surface parcel's lifting condensation level (Lawrence 2005 eq. 22); cumulus form where
/// the mixed layer reaches it (`elevation + zi >= cloud_base`), else the thermals are blue.
#[no_mangle]
pub extern "C" fn sim_wx_convection() -> u32 {
    SESSION.with(|cell| {
        let guard = cell.borrow();
        let Some(session) = guard.as_ref() else {
            return code(Code::NotInitialised);
        };
        let text = session.c172_parts().and_then(|(_, earth, _, _)| earth.weather()).and_then(|w| w.thermals.map(|t| (w, t))).map_or_else(
            || "null".to_string(),
            |(w, t)| {
                let c = &w.column;
                let ground = c.sample(c.elevation);
                let base = c.elevation + crate::atmos::moist::lcl_height(ground.temperature, ground.dew_point);
                let (lat, lon) = w.origin();
                let deg = 180.0 / core::f64::consts::PI;
                format!(
                    "{{\"seed\":\"{}\",\"wstar\":{},\"zi\":{},\"drift\":[{},{}],\"origin\":[{},{}],\"elevation\":{},\"cloud_base\":{}}}",
                    t.seed,
                    t.wstar,
                    t.zi,
                    t.drift[0],
                    t.drift[1],
                    lat * deg,
                    lon * deg,
                    c.elevation,
                    base
                )
            },
        );
        OUTBOX.with(|o| *o.borrow_mut() = text.into_bytes());
        code(Code::Ok)
    })
}

/// Where the host writes a vehicle's controls (integer channels in the schema's `vehicle_controls` order)
/// before `sim_step_controls`.
#[no_mangle]
pub extern "C" fn sim_controls_ptr() -> *mut i32 {
    CONTROLS.with(|c| c.borrow_mut().as_mut_ptr())
}

/// Advance `ticks` steps holding the controls in the controls buffer, read as the current vehicle's.
#[no_mangle]
pub extern "C" fn sim_step_controls(ticks: i32) -> u32 {
    if ticks < 0 {
        return code(Code::BadTicks);
    }
    let buffer = CONTROLS.with(|c| *c.borrow());
    SESSION.with(|cell| {
        let mut guard = cell.borrow_mut();
        let Some(session) = guard.as_mut() else {
            return code(Code::NotInitialised);
        };
        let n = session.kind().controls().len();
        let outcome = session.advance_wire(&buffer[..n], ticks as u64);
        publish(session);
        match outcome {
            Ok(()) => code(Code::Ok),
            Err(AdvanceError::Controls(_) | AdvanceError::WrongCount { .. }) => code(Code::BadControls),
            Err(AdvanceError::Sim(SimError::GroundWanted { .. })) => code(Code::GroundWanted),
            Err(AdvanceError::Sim(SimError::Diverged { .. })) => code(Code::Diverged),
        }
    })
}

/// Place the aircraft at rest on the ground. `provenance` is an index into the schema's list.
#[no_mangle]
pub extern "C" fn sim_init(lat_deg: f64, lon_deg: f64, heading_deg: f64, provenance: u32) -> u32 {
    init(lat_deg, lon_deg, heading_deg, Spawn::Parked, provenance)
}

/// Place the aircraft in flight, wings level along `heading_deg`, `height_m` above the ground at the
/// given point and moving at `speed_mps` over it. The anchor of every later snapshot is the ground below.
#[no_mangle]
pub extern "C" fn sim_init_airborne(lat_deg: f64, lon_deg: f64, heading_deg: f64, height_m: f64, speed_mps: f64, provenance: u32) -> u32 {
    match Spawn::airborne(height_m, speed_mps) {
        Ok(how) => init(lat_deg, lon_deg, heading_deg, how, provenance),
        Err(_) => code(Code::BadSpawn),
    }
}

/// Advance a C172 `ticks` fixed steps holding the six legacy controls, in thousandths (the brake on both wheels,
/// every other cockpit control at its neutral position). New hosts use `sim_step_controls`.
/// `ticks` is signed so that a negative count from the host is an error, not four billion steps.
#[no_mangle]
pub extern "C" fn sim_step(ticks: i32, pitch: i32, roll: i32, yaw: i32, trim: i32, throttle: i32, brake: i32) -> u32 {
    let Ok(controls) = Controls::parse_legacy([pitch, roll, yaw, trim, throttle, brake]) else {
        return code(Code::BadControls);
    };
    SESSION.with(|cell| {
        let mut guard = cell.borrow_mut();
        let Some(session) = guard.as_mut() else {
            return code(Code::NotInitialised);
        };
        match session.kind() {
            Kind::C172 => {}
            Kind::Sr71 => return code(Code::BadVehicle),
        }
        let outcome = session.advance(&controls, ticks as u64);
        publish(session);
        match outcome {
            Ok(()) => code(Code::Ok),
            Err(SimError::GroundWanted { .. }) => code(Code::GroundWanted),
            Err(SimError::Diverged { .. }) => code(Code::Diverged),
        }
    })
}

/// Name this build of the core: the host's hash of the binary (FNV-1a, 32 bits, as in a flight log's `core` line).
/// Every saved state carries it, and `sim_state_load` refuses a state saved by another build. It applies to the
/// current session and to later ones.
#[no_mangle]
pub extern "C" fn sim_build(id: u32) -> u32 {
    BUILD.with(|b| *b.borrow_mut() = Some(id as u64));
    SESSION.with(|cell| {
        if let Some(session) = cell.borrow_mut().as_mut() {
            session.set_build(id as u64);
        }
    });
    code(Code::Ok)
}

/// Save the session's whole state into the outbox (`sim_outbox_ptr`, `sim_outbox_len`): a blob to start another
/// session from with `sim_state_load` (README, "Saved states and forks"). Either vehicle.
#[no_mangle]
pub extern "C" fn sim_state_save() -> u32 {
    SESSION.with(|cell| {
        let guard = cell.borrow();
        let Some(session) = guard.as_ref() else {
            return code(Code::NotInitialised);
        };
        OUTBOX.with(|o| *o.borrow_mut() = session.save());
        code(Code::Ok)
    })
}

/// Start the current session from the motion of the saved state the host wrote into the inbox (`Session::adopt_motion`):
/// a state from another build or terrain cannot be continued, but its position, velocity, attitude and rates can be
/// taken over. On error the session is unchanged.
#[no_mangle]
pub extern "C" fn sim_state_adopt() -> u32 {
    let blob = INBOX.with(|b| core::mem::take(&mut *b.borrow_mut()));
    SESSION.with(|cell| {
        let mut guard = cell.borrow_mut();
        let Some(session) = guard.as_mut() else {
            return code(Code::NotInitialised);
        };
        let outcome = session.adopt_motion(&blob);
        publish(session);
        match outcome {
            Ok(()) => code(Code::Ok),
            Err(_) => code(Code::BadState),
        }
    })
}

/// Continue the current session from the saved state the host wrote into the inbox. The session must have been
/// initialised the same way (vehicle, scenario, place, tick rate) on the same build (`sim_build`) over the same
/// terrain. On error it is unchanged.
#[no_mangle]
pub extern "C" fn sim_state_load() -> u32 {
    let blob = INBOX.with(|b| core::mem::take(&mut *b.borrow_mut()));
    SESSION.with(|cell| {
        let mut guard = cell.borrow_mut();
        let Some(session) = guard.as_mut() else {
            return code(Code::NotInitialised);
        };
        let outcome = session.restore(&blob);
        publish(session);
        match outcome {
            Ok(()) => code(Code::Ok),
            Err(_) => code(Code::BadState),
        }
    })
}

#[no_mangle]
pub extern "C" fn sim_outbox_ptr() -> *const u8 {
    OUTBOX.with(|o| o.borrow().as_ptr())
}

#[no_mangle]
pub extern "C" fn sim_outbox_len() -> u32 {
    OUTBOX.with(|o| o.borrow().len() as u32)
}

#[no_mangle]
pub extern "C" fn sim_snapshot_ptr() -> *const f64 {
    WIRE.with(|w| w.borrow().as_ptr())
}

#[no_mangle]
pub extern "C" fn sim_snapshot_len() -> u32 {
    WIRE.with(|w| w.borrow().len() as u32)
}

/// The schema text the host reads through `sim_schema_ptr`, for native callers.
pub fn schema() -> String {
    SCHEMA.with(|s| s.clone())
}

#[no_mangle]
pub extern "C" fn sim_schema_ptr() -> *const u8 {
    SCHEMA.with(|s| s.as_ptr())
}

// ---- Orbit sandbox (core/src/orbit.rs). Its own session: the flight's thread-locals are not touched. ----
// Codes: 0 ok, 1 not spawned, 2 spawn rejected, 3 burn rejected, 4 tick count rejected, 5 diverged.
// `orbit_state` is 12 f64: tick, position xyz (m), velocity xyz (m/s), mass (kg), propellant (kg),
// radius (m), speed (m/s), specific energy (J/kg). The fingerprint is two u32, low then high.

const ORBIT_OK: u32 = 0;
const ORBIT_NOT_INIT: u32 = 1;
const ORBIT_BAD_SPAWN: u32 = 2;
const ORBIT_BAD_BURN: u32 = 3;
const ORBIT_BAD_TICKS: u32 = 4;
const ORBIT_DIVERGED: u32 = 5;

thread_local! {
    static ORBIT: RefCell<Option<orbit::Sandbox>> = const { RefCell::new(None) };
    static ORBIT_STATE: RefCell<[f64; 12]> = const { RefCell::new([0.0; 12]) };
    static ORBIT_FP: RefCell<u64> = const { RefCell::new(0) };
}

fn orbit_fail(err: OrbitError) -> u32 {
    match err {
        OrbitError::Ticks => ORBIT_BAD_TICKS,
        OrbitError::Thrust | OrbitError::Axis => ORBIT_BAD_BURN,
        OrbitError::Diverged { .. } => ORBIT_DIVERGED,
        OrbitError::NotFinite | OrbitError::Altitude | OrbitError::Speed | OrbitError::FlightPath | OrbitError::Propellant => {
            ORBIT_BAD_SPAWN
        }
    }
}

fn orbit_publish(sandbox: &orbit::Sandbox) {
    let r = orbit::readout(sandbox);
    ORBIT_STATE.with(|s| {
        *s.borrow_mut() =
            [r.tick as f64, r.pos[0], r.pos[1], r.pos[2], r.vel[0], r.vel[1], r.vel[2], r.mass, r.propellant, r.radius, r.speed, r.energy];
    });
    ORBIT_FP.with(|f| *f.borrow_mut() = orbit::fingerprint_of(sandbox));
}

#[no_mangle]
pub extern "C" fn orbit_spawn(alt_m: f64, speed: f64, fpa_deg: f64, propellant: f64) -> u32 {
    match orbit::spawn(alt_m, speed, fpa_deg, propellant) {
        Ok(sandbox) => {
            orbit_publish(&sandbox);
            ORBIT.with(|s| *s.borrow_mut() = Some(sandbox));
            ORBIT_OK
        }
        Err(err) => orbit_fail(err),
    }
}

#[no_mangle]
pub extern "C" fn orbit_step(ticks: i32, thrust_n: f64, axis: u32) -> u32 {
    if ticks < 0 {
        return ORBIT_BAD_TICKS;
    }
    let burn = match orbit::parse_burn(thrust_n, axis) {
        Ok(burn) => burn,
        Err(err) => return orbit_fail(err),
    };
    ORBIT.with(|cell| {
        let mut guard = cell.borrow_mut();
        let Some(sandbox) = guard.as_mut() else {
            return ORBIT_NOT_INIT;
        };
        match orbit::step_n(sandbox, burn, ticks as u64) {
            Ok(next) => {
                *sandbox = next;
                orbit_publish(sandbox);
                ORBIT_OK
            }
            Err(err) => orbit_fail(err),
        }
    })
}

#[no_mangle]
pub extern "C" fn orbit_state_ptr() -> *const f64 {
    ORBIT_STATE.with(|s| s.borrow().as_ptr())
}

#[no_mangle]
pub extern "C" fn orbit_state_len() -> u32 {
    12
}

#[no_mangle]
pub extern "C" fn orbit_fingerprint_lo() -> u32 {
    ORBIT_FP.with(|f| *f.borrow() as u32)
}

#[no_mangle]
pub extern "C" fn orbit_fingerprint_hi() -> u32 {
    ORBIT_FP.with(|f| (*f.borrow() >> 32) as u32)
}

#[no_mangle]
pub extern "C" fn sim_schema_len() -> u32 {
    SCHEMA.with(|s| s.len() as u32)
}

// ---- The nav radio (core/src/nav.rs). A pure function of position and the tuned frequency, so it is not part of
// the flight state and does not move a replay fingerprint. `sim_nav` writes nine f64: valid, needle (-1..1),
// flag, glideslope needle, glideslope valid, false lobe, distance (m), course (degrees), station index.
// Mode: 0 VOR, 1 ILS, 2 GPS.

thread_local! {
    static NAV: RefCell<[f64; 9]> = const { RefCell::new([0.0; 9]) };
}

#[no_mangle]
pub extern "C" fn sim_nav(
    mode: u32,
    freq: f64,
    obs: f64,
    lat: f64,
    lon: f64,
    alt: f64,
    from_lat: f64,
    from_lon: f64,
    wp_lat: f64,
    wp_lon: f64,
) -> u32 {
    let mode = match mode {
        0 => nav::Mode::Vor,
        1 => nav::Mode::Ils,
        2 => nav::Mode::Gps,
        _ => return 1,
    };
    let direct = nav::DirectTo { from_lat, from_lon, wp_lat, wp_lon };
    NAV.with(|n| *n.borrow_mut() = nav::radio(mode, freq, obs, lat, lon, alt, direct));
    0
}

#[no_mangle]
pub extern "C" fn sim_nav_ptr() -> *const f64 {
    NAV.with(|n| n.borrow().as_ptr())
}

#[no_mangle]
pub extern "C" fn sim_nav_len() -> u32 {
    9
}

// ---- The checkride's coach (core/src/c172/coach.rs). Reads the flight's session, changes nothing in it. ----
// The host writes into the inbox, little-endian: `shapes` quadruples of f64 (control index into
// `Inputs::CONTINUOUS`, centre tick, half width in ticks, kind: 0 hat, 1 hold, 2 lead), `shapes` f64 coefficients
// (SI), then `ticks` rows of the C172's wire controls (i32, the schema's order). The rollout starts from the
// session's current state. The outbox then holds, for each tick, `coach::OUT` values, `coach::OUT` times `coach::K`
// derivatives (output-major; zero when `derivatives` is 0, which flies the values alone), whether a wheel touched,
// whether the aircraft had crashed (1 or 0), and the nine continuous controls as applied: `11 + OUT * (K + 1)` f64.
// Codes as `sim_step_controls`.

#[no_mangle]
pub extern "C" fn sim_coach(ticks: u32, shapes: u32, derivatives: u32) -> u32 {
    use crate::c172::coach;
    let (ticks, shapes) = (ticks as usize, shapes as usize);
    let blob = INBOX.with(|b| core::mem::take(&mut *b.borrow_mut()));
    let n = crate::controls::COUNT;
    if shapes > coach::K || blob.len() != 8 * 5 * shapes + 4 * n * ticks {
        return code(Code::BadControls);
    }
    let f = |i: usize| f64::from_le_bytes(blob[8 * i..8 * i + 8].try_into().unwrap());
    let mut sh = Vec::with_capacity(shapes);
    for i in 0..shapes {
        let (control, centre, half, kind) = (f(4 * i), f(4 * i + 1), f(4 * i + 2), f(4 * i + 3));
        if !((0.0..9.0).contains(&control) && control.fract() == 0.0 && centre.is_finite() && half > 0.0 && half.is_finite()) {
            return code(Code::BadControls);
        }
        let kind = match kind as i32 {
            0 => coach::Kind::Hat,
            1 => coach::Kind::Hold,
            2 => coach::Kind::Lead,
            _ => return code(Code::BadControls),
        };
        if kind != coach::Kind::Hat && !coach::HOLD.iter().any(|h| h.0 == control as usize) {
            return code(Code::BadControls);
        }
        sh.push(coach::Shape { control: control as usize, centre, half, kind });
    }
    let coeffs: Vec<f64> = (0..shapes).map(|i| f(4 * shapes + i)).collect();
    if coeffs.iter().any(|c| !c.is_finite()) {
        return code(Code::BadControls);
    }
    let base = 8 * 5 * shapes;
    let mut controls = Vec::with_capacity(ticks);
    for k in 0..ticks {
        let raw: [i32; crate::controls::COUNT] =
            core::array::from_fn(|j| i32::from_le_bytes(blob[base + 4 * (k * n + j)..base + 4 * (k * n + j) + 4].try_into().unwrap()));
        match Controls::parse(raw) {
            Ok(u) => controls.push(u),
            Err(_) => return code(Code::BadControls),
        }
    }
    SESSION.with(|cell| {
        let guard = cell.borrow();
        let Some(session) = guard.as_ref() else {
            return code(Code::NotInitialised);
        };
        let Some((veh, env, state, _)) = session.c172_parts() else {
            return code(Code::BadControls);
        };
        let flown = if derivatives == 0 {
            coach::values(veh, env, session.anchor(), state, &controls, &sh, &coeffs, session.dt())
        } else {
            coach::rollout(veh, env, session.anchor(), state, &controls, &sh, &coeffs, session.dt())
        };
        if env.terrain.missing().is_some() {
            return code(Code::GroundWanted);
        }
        match flown {
            Ok(track) => {
                let mut out = Vec::with_capacity(ticks * (11 + coach::OUT * (coach::K + 1)) * 8);
                for k in 0..ticks {
                    let row = track.values[k]
                        .iter()
                        .copied()
                        .chain(track.grads[k].iter().flat_map(|g| g.iter().copied()))
                        .chain([track.contact[k] as u8 as f64, track.crashed[k] as u8 as f64])
                        .chain(track.applied[k].iter().copied());
                    for x in row {
                        out.extend_from_slice(&x.to_le_bytes());
                    }
                }
                OUTBOX.with(|o| *o.borrow_mut() = out);
                code(Code::Ok)
            }
            Err(_) => code(Code::Diverged),
        }
    })
}

// Preserve the original host allocation as a floor. New aircraft automatically
// get space for their complete wire layout, with no per-tick heap allocation.
const CONTROL_CAPACITY: usize = {
    let mut capacity = 16;
    let mut i = 0;
    while i < Kind::ALL.len() {
        let width = Kind::ALL[i].controls().len();
        if width > capacity {
            capacity = width;
        }
        i += 1;
    }
    capacity
};
