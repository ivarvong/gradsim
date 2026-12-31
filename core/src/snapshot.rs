//! The one description of a vehicle's observable state. Everything outside the core
//! (renderer, recorder, traffic) consumes this, whatever produced the motion.
//! The wire layout and its schema are generated from a single table below.
use crate::air;
use crate::c172::{self, C172};
use crate::controls::{self, Controls};
use crate::env::{Atmosphere, Env, Geodetic, SEA_LEVEL_DENSITY};
use crate::frames::{Body, Ned, Rot};
use crate::num::{self, Angle};
use crate::session::Kind;
use crate::sim::{CrashCause, Status};
use crate::sr71::observe::{readout, Limit, Readout};
use crate::sr71::{self, ChuteState, GearState, InletState, Sr71};
use crate::time::{Dt, Time};
use crate::vehicle::{Air, Part};
use crate::world::Anchor;
use simkernel::body::Motion;
use simkernel::frames::V as Vec3;

pub const SCHEMA_VERSION: u32 = 9;
pub const CORE_VERSION: &str = env!("CARGO_PKG_VERSION");
/// Ratio of specific heats of air, as the Earth's standard atmosphere uses it for the speed of sound.
const GAMMA: f64 = 1.4;

/// What produced the motion being described.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Provenance {
    /// Integrated live by the physics core.
    Integrated,
    /// Integrated by the physics core from a recorded input log.
    Replayed,
    /// Estimated from external observations such as ADS-B. Reserved; nothing produces it yet.
    Observed,
}

impl Provenance {
    pub const ALL: [Provenance; 3] = [Provenance::Integrated, Provenance::Replayed, Provenance::Observed];
    pub fn label(self) -> &'static str {
        match self {
            Provenance::Integrated => "integrated",
            Provenance::Replayed => "replayed",
            Provenance::Observed => "observed",
        }
    }
    pub fn code(self) -> u32 {
        Self::ALL.iter().position(|p| *p == self).map_or(0, |i| i as u32)
    }
    pub fn parse(code: u32) -> Option<Provenance> {
        Self::ALL.get(code as usize).copied()
    }
}

const STATUSES: [Status; 9] = [
    Status::Flying,
    Status::Crashed(CrashCause::GearCollapse),
    Status::Crashed(CrashCause::Struck(Part::Nose)),
    Status::Crashed(CrashCause::Struck(Part::LeftWingtip)),
    Status::Crashed(CrashCause::Struck(Part::RightWingtip)),
    Status::Crashed(CrashCause::Struck(Part::Roof)),
    Status::Crashed(CrashCause::Struck(Part::Tail)),
    Status::Crashed(CrashCause::Struck(Part::Belly)),
    Status::Crashed(CrashCause::Overstress),
];

pub fn status_label(s: Status) -> &'static str {
    match s {
        Status::Flying => "Flying",
        Status::Crashed(CrashCause::GearCollapse) => "Landing gear collapsed",
        Status::Crashed(CrashCause::Struck(Part::Nose)) => "Nose struck the ground",
        Status::Crashed(CrashCause::Struck(Part::LeftWingtip)) => "Left wingtip struck the ground",
        Status::Crashed(CrashCause::Struck(Part::RightWingtip)) => "Right wingtip struck the ground",
        Status::Crashed(CrashCause::Struck(Part::Roof)) => "Inverted on the ground",
        Status::Crashed(CrashCause::Struck(Part::Tail)) => "Tail struck the ground",
        Status::Crashed(CrashCause::Struck(Part::Belly)) => "Belly struck the ground",
        Status::Crashed(CrashCause::Overstress) => "Structure failed: ultimate load exceeded",
    }
}

fn status_code(s: Status) -> u32 {
    STATUSES.iter().position(|x| *x == s).map_or(0, |i| i as u32)
}

/// SI units and typed angles. `north`, `east` and the eye position are in the anchor's
/// north-east-down frame: one fixed local frame a renderer can build its whole scene in.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Snapshot {
    pub tick: u64,
    pub provenance: Provenance,
    pub status: Status,
    /// Number of gear contact points touching the ground.
    pub contacts: u32,
    pub at: Geodetic,
    /// Height above the ellipsoid.
    pub altitude: f64,
    /// Height above mean sea level, as an altimeter and a chart mean it.
    pub altitude_msl: f64,
    /// Height of the centre of mass above the ground.
    pub agl: f64,
    pub north: f64,
    pub east: f64,
    pub roll: Angle,
    pub pitch: Angle,
    pub heading: Angle,
    pub indicated_airspeed: f64,
    pub true_airspeed: f64,
    pub ground_speed: f64,
    pub vertical_speed: f64,
    pub alpha: Angle,
    pub beta: Angle,
    /// Static pressure of the air at the centre of mass, Pa: what an altimeter and a VSI are connected to.
    pub static_pressure: f64,
    /// Pitot (total) pressure minus static pressure, Pa, compressible and isentropic: what an airspeed indicator reads.
    pub impact_pressure: f64,
    /// Angular velocity relative to inertial space in body axes (roll, pitch, yaw), rad/s: what a rate gyro senses.
    pub body_rate: [f64; 3],
    /// Specific force (non-gravitational force over mass) in body axes, m/s^2: what an accelerometer
    /// or the inclinometer ball at the centre of mass senses.
    pub specific_force: [f64; 3],
    /// The trim and throttle positions being held, as the controls carry them (-1..1 and 0..1).
    pub trim: f64,
    pub throttle: f64,
    /// Pilot's eye in the anchor frame, m.
    pub eye_north: f64,
    pub eye_east: f64,
    pub eye_down: f64,
    /// Body axes in the anchor frame, for drawing the view.
    pub view: Rot<Body, Ned>,
    pub fingerprint: u64,
    pub vehicle: Kind,
    pub mach: f64,
    /// Total (stagnation) temperature of the free stream at the aircraft, K.
    pub total_temperature: f64,
    /// Static (outside air) temperature, K.
    pub outside_air_temperature: f64,
    /// Pressure altitude of the static pressure, m (what an altimeter set to 29.92 reads, before instrument errors).
    pub pressure_altitude: f64,
    /// Density altitude, m: the standard-atmosphere height with the air's density.
    pub density_altitude: f64,
    /// The altimeter setting being held, Pa.
    pub altimeter_setting: f64,
    /// Vehicle-specific indications; `None` for a vehicle without them (all such wire fields read zero).
    pub sr71: Option<Readout>,
    pub c172: Option<c172::observe::Readout>,
    /// Track over the ground, rad true (0 when not moving).
    pub ground_track: f64,
    /// Height of the centre of mass above the anchor's level (the runway threshold), m, and the position along and
    /// across the anchor's heading (the runway centreline), m, right positive.
    pub height_above_runway: f64,
    pub runway_along: f64,
    pub runway_across: f64,
    /// The last touchdown, in runway terms (C172 only).
    pub touchdown: Option<TouchdownTerms>,
}

/// A touchdown in runway terms against the session's anchor (threshold and runway heading).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TouchdownTerms {
    pub time: f64,
    /// Rate of descent, m/s (positive down); ground speed, m/s.
    pub sink_rate: f64,
    pub ground_speed: f64,
    /// Velocity across the runway, m/s (right positive): the drift.
    pub drift: f64,
    /// Heading minus track, rad: the crab left in at touchdown.
    pub crab: f64,
    /// Distance past the threshold along the runway heading, and off the centreline (right positive), m.
    pub along: f64,
    pub across: f64,
    pub pitch: f64,
    pub roll: f64,
    pub first: c172::systems::Wheel,
}

/// Runway terms of a touchdown record.
fn touchdown_terms<E: Env>(env: &E, anchor: &Anchor, dt: Dt, td: &c172::systems::Touchdown) -> Option<TouchdownTerms> {
    // The anchor where it was at that instant (the inertial frame does not turn with the Earth).
    let t = Time::at(crate::time::Tick((td.time / dt.seconds()).round() as u64), dt, 0.0);
    let anchor_pos = env.place(t, anchor.at, anchor.elevation);
    let to_anchor = env.axes(t, anchor_pos).0.inverse(); // wherever the flight has got to, the start's own ground is not needed
    let pos = crate::frames::v(td.pos[0], td.pos[1], td.pos[2]);
    let vel = crate::frames::v(td.vel[0], td.vel[1], td.vel[2]);
    // Nor is the ground of the last touchdown, a hundred miles back.
    let (ned, frame_velocity) = env.axes(t, pos);
    let over_ground = ned.inverse().apply(vel - frame_velocity);
    let at = to_anchor.apply(pos - anchor_pos);
    let att: Rot<Body, crate::frames::Inertial> = Rot::from_wxyz(td.att)?;
    let (roll, pitch, yaw) = att.then(ned.inverse()).euler();
    let h = anchor.heading.radians();
    let (c, sn) = (num::cos(h), num::sin(h));
    let track = num::atan2(over_ground.y, over_ground.x);
    let wrap = |a: f64| num::atan2(num::sin(a), num::cos(a));
    Some(TouchdownTerms {
        time: td.time,
        sink_rate: over_ground.z,
        ground_speed: num::sqrt(over_ground.x * over_ground.x + over_ground.y * over_ground.y),
        drift: -over_ground.x * sn + over_ground.y * c,
        crab: wrap(yaw - track),
        along: at.x * c + at.y * sn,
        across: -at.x * sn + at.y * c,
        pitch,
        roll,
        first: td.first,
    })
}

/// `controls` are the ones being held: the specific force depends on them (control surfaces, throttle, brakes).
/// Observing reads the state and never changes it.
pub fn observe<E: Env>(
    veh: &C172,
    env: &E,
    anchor: &Anchor,
    dt: Dt,
    s: &c172::State,
    controls: &Controls,
    provenance: Provenance,
) -> Snapshot {
    let t = Time::at(s.tick(), dt, 0.0);
    let m = &s.body.motion;
    let e = veh.evaluate(t, m, &s.body.stores, &c172::Command { inputs: controls.into(), discrete: s.discrete }, env);
    let force = e.wrench.force * (1.0 / e.mass.mass);
    let contacts = e.contacts;
    let held =
        Held { trim: controls.trim.get(), throttle: controls.throttle.get(), altimeter: controls.altimeter.inches() * air::PA_PER_INHG };
    let eye = veh.eye - e.cg;
    let mut snap =
        frame(env, anchor, dt, s.tick().0, m, eye, force, contacts, s.status, held, c172::fingerprint(s), provenance, Kind::C172);
    let outside = match env.atmosphere(t, m.pos) {
        Atmosphere::Gas { temperature, .. } => temperature,
        Atmosphere::Vacuum => 216.65,
    };
    let inlet = outside + controls.carb_heat.get() * c172::engine::CARB_HEAT_RISE;
    let d = &s.discrete;
    let sensed = veh.sensed(&d.systems, &s.body.stores, &d.panel, &d.electrical, d.engine.plant.moisture, env, t, m, m, 0.0);
    let gauges = c172::instruments::readout(&d.systems.instruments, &sensed, &veh.magnetic);
    let truth = c172::instruments::true_attitude(&sensed);
    let mut r = c172::observe::readout(veh, &e, s, c172::observe::pressures(env, t, m), controls.magnetos, inlet, &gauges, truth);
    r.nav = veh.receivers(&d.systems, &d.panel, &d.electrical, env, t, m, gauges.variation);
    (r.dme, r.adf, r.transponder, r.audio) = veh.radios(&d.systems, &d.panel, &d.electrical, env, t, m);
    snap.indicated_airspeed = r.indicated_airspeed;
    snap.c172 = Some(r);
    snap.touchdown = s.discrete.systems.touchdown.and_then(|td| touchdown_terms(env, anchor, dt, &td));
    snap
}

/// The same for an SR-71, with its own indications. `throttle` reports the left power lever.
pub fn observe_sr71<E: Env>(
    veh: &Sr71,
    env: &E,
    anchor: &Anchor,
    dt: Dt,
    s: &sr71::State,
    controls: &sr71::controls::Controls,
    provenance: Provenance,
) -> Snapshot {
    let t = Time::at(s.body.tick, dt, 0.0);
    let m = &s.body.motion;
    let local = env.locate(t, m.pos);
    let r = readout(veh, env, dt, s, controls, local.altitude - local.geoid);
    let e = veh.evaluate(t, m, &s.body.stores, &sr71::Command { controls: *controls, discrete: s.discrete }, env, dt.seconds());
    let force = e.wrench.force * (1.0 / e.mass.mass);
    let eye = sr71::fuel::at_station(e.cg_station, sr71::EYE.0, 0.0, sr71::EYE.1);
    let held = Held { trim: controls.trim.get(), throttle: controls.power[0].get(), altimeter: air::P0 };
    let mut snap =
        frame(env, anchor, dt, s.body.tick.0, m, eye, force, e.contacts, s.status, held, sr71::fingerprint(s), provenance, Kind::Sr71);
    snap.sr71 = Some(r);
    snap
}

struct Held {
    trim: f64,
    throttle: f64,
    /// The altimeter setting, Pa.
    altimeter: f64,
}

#[allow(clippy::too_many_arguments)]
fn frame<E: Env>(
    env: &E,
    anchor: &Anchor,
    dt: Dt,
    tick: u64,
    m: &Motion,
    eye_body: Vec3<Body>,
    force: Vec3<Body>,
    contacts: u32,
    status: Status,
    held: Held,
    fingerprint: u64,
    provenance: Provenance,
    vehicle: Kind,
) -> Snapshot {
    let t = Time::at(crate::time::Tick(tick), dt, 0.0);
    let local = env.locate(t, m.pos);
    let attitude = m.att.then(local.ned.inverse());
    let (roll, pitch, yaw) = attitude.euler();
    let over_ground = local.ned.inverse().apply(m.vel - local.frame_velocity);

    let air = match env.atmosphere(t, m.pos) {
        Atmosphere::Vacuum => None,
        Atmosphere::Gas { density, speed_of_sound, velocity, temperature } => {
            Some((Air { density, velocity: m.att.inverse().apply(m.vel - velocity) }, speed_of_sound, temperature))
        }
    };
    let (tas, ias, alpha, beta) = match air {
        None => (0.0, 0.0, 0.0, 0.0),
        Some((a, _, _)) => (a.speed(), a.speed() * num::sqrt(a.density / SEA_LEVEL_DENSITY), a.alpha(), a.beta()),
    };
    // Ideal gas: p = rho R T and a^2 = gamma R T, so p = rho a^2 / gamma, with the atmosphere's own gamma.
    // Impact pressure from the isentropic (Saint-Venant) relation, subsonic; behind a normal shock
    // (Rayleigh's pitot formula) when supersonic.
    let (static_pressure, impact_pressure, mach) = match air {
        None => (0.0, 0.0, 0.0),
        Some((a, sound, _)) => {
            let p = a.density * sound * sound / GAMMA;
            let mach = a.speed() / sound;
            let ratio = if mach > 1.0 {
                crate::air::pitot_pressure_ratio(mach)
            } else {
                num::pow(1.0 + 0.5 * (GAMMA - 1.0) * mach * mach, GAMMA / (GAMMA - 1.0))
            };
            (p, p * (ratio - 1.0), mach)
        }
    };
    // What a thermometer reads (the dry-bulb temperature, not the virtual one the speed of sound carries).
    let static_temperature = match air {
        None => 0.0,
        Some((_, _, temperature)) => temperature,
    };
    let total_temperature = static_temperature * crate::air::total_temperature_ratio(mach);
    let standard = air::Standard::new();
    let (pressure_altitude, density_altitude) = match air {
        None => (0.0, 0.0),
        Some((a, _, _)) => (standard.pressure_altitude(static_pressure), standard.density_altitude(a.density)),
    };

    let anchor_pos = env.place(t, anchor.at, anchor.elevation);
    let to_anchor = env.axes(t, anchor_pos).0.inverse(); // wherever the flight has got to, the start's own ground is not needed
    let from_anchor = to_anchor.apply(m.pos - anchor_pos);
    let eye = to_anchor.apply(m.pos + m.att.apply(eye_body) - anchor_pos);
    Snapshot {
        tick,
        provenance,
        status,
        contacts,
        at: local.at,
        altitude: local.altitude,
        altitude_msl: local.altitude - local.geoid,
        agl: -env.surface(t, m.pos).depth,
        north: from_anchor.x,
        east: from_anchor.y,
        roll: Angle::from_radians(roll),
        pitch: Angle::from_radians(pitch),
        heading: Angle::from_radians(yaw.rem_euclid(core::f64::consts::TAU)),
        indicated_airspeed: ias,
        true_airspeed: tas,
        ground_speed: num::sqrt(over_ground.x * over_ground.x + over_ground.y * over_ground.y),
        vertical_speed: -over_ground.z,
        alpha: Angle::from_radians(alpha),
        beta: Angle::from_radians(beta),
        static_pressure,
        impact_pressure,
        body_rate: [m.omega.x, m.omega.y, m.omega.z],
        specific_force: [force.x, force.y, force.z],
        trim: held.trim,
        throttle: held.throttle,
        eye_north: eye.x,
        eye_east: eye.y,
        eye_down: eye.z,
        view: m.att.then(to_anchor),
        fingerprint,
        vehicle,
        mach,
        total_temperature,
        outside_air_temperature: static_temperature,
        pressure_altitude,
        density_altitude,
        altimeter_setting: held.altimeter,
        sr71: None,
        c172: None,
        ground_track: if over_ground.x.abs() + over_ground.y.abs() > 0.0 {
            num::atan2(over_ground.y, over_ground.x).rem_euclid(core::f64::consts::TAU)
        } else {
            0.0
        },
        height_above_runway: -from_anchor.z,
        runway_along: from_anchor.x * num::cos(anchor.heading.radians()) + from_anchor.y * num::sin(anchor.heading.radians()),
        runway_across: -from_anchor.x * num::sin(anchor.heading.radians()) + from_anchor.y * num::cos(anchor.heading.radians()),
        touchdown: None,
    }
}

type Field = (&'static str, fn(&Snapshot) -> f64);

/// The wire layout: one f64 per row, in this order. Hosts read the names from the schema
/// and never hard-code an index. Angles are radians, everything else SI.
pub const WIRE: &[Field] = &[
    ("tick", |s| s.tick as f64),
    ("provenance", |s| s.provenance.code() as f64),
    ("status", |s| status_code(s.status) as f64),
    ("contacts", |s| s.contacts as f64),
    ("lat", |s| s.at.lat().radians()),
    ("lon", |s| s.at.lon().radians()),
    ("altitude", |s| s.altitude),
    ("altitude_msl", |s| s.altitude_msl),
    ("agl", |s| s.agl),
    ("north", |s| s.north),
    ("east", |s| s.east),
    ("roll", |s| s.roll.radians()),
    ("pitch", |s| s.pitch.radians()),
    ("heading", |s| s.heading.radians()),
    ("indicated_airspeed", |s| s.indicated_airspeed),
    ("true_airspeed", |s| s.true_airspeed),
    ("ground_speed", |s| s.ground_speed),
    ("vertical_speed", |s| s.vertical_speed),
    ("alpha", |s| s.alpha.radians()),
    ("beta", |s| s.beta.radians()),
    ("static_pressure", |s| s.static_pressure),
    ("impact_pressure", |s| s.impact_pressure),
    ("roll_rate", |s| s.body_rate[0]),
    ("pitch_rate", |s| s.body_rate[1]),
    ("yaw_rate", |s| s.body_rate[2]),
    ("specific_force_x", |s| s.specific_force[0]),
    ("specific_force_y", |s| s.specific_force[1]),
    ("specific_force_z", |s| s.specific_force[2]),
    ("trim", |s| s.trim),
    ("throttle", |s| s.throttle),
    ("eye_north", |s| s.eye_north),
    ("eye_east", |s| s.eye_east),
    ("eye_down", |s| s.eye_down),
    ("view_w", |s| s.view.wxyz()[0]),
    ("view_x", |s| s.view.wxyz()[1]),
    ("view_y", |s| s.view.wxyz()[2]),
    ("view_z", |s| s.view.wxyz()[3]),
    ("fingerprint_hi", |s| (s.fingerprint >> 32) as f64),
    ("fingerprint_lo", |s| (s.fingerprint & 0xffff_ffff) as f64),
    // Schema 5: the vehicle, high-speed air data, and the SR-71's indications (zero for a vehicle without them).
    ("vehicle", |s| s.vehicle.code() as f64),
    ("mach", |s| s.mach),
    ("total_temperature", |s| s.total_temperature),
    ("equivalent_airspeed", |s| s.sr71.map_or(s.indicated_airspeed, |r| r.keas)),
    ("calibrated_airspeed", |s| s.sr71.map(|r| r.kias).or(s.c172.map(|r| r.calibrated_airspeed)).unwrap_or(0.0)),
    ("load_factor", |s| s.sr71.map(|r| r.load_factor).or(s.c172.map(|r| r.load_factor)).unwrap_or(0.0)),
    ("cit_left", |s| s.sr71.map_or(0.0, |r| r.cit[0])),
    ("cit_right", |s| s.sr71.map_or(0.0, |r| r.cit[1])),
    ("cip_left", |s| s.sr71.map_or(0.0, |r| r.cip[0])),
    ("cip_right", |s| s.sr71.map_or(0.0, |r| r.cip[1])),
    ("fuel_total", |s| s.sr71.map(|r| r.fuel_total).or(s.c172.map(|r| r.fuel[0] + r.fuel[1])).unwrap_or(0.0)),
    ("fuel_flow", |s| s.sr71.map(|r| r.fuel_flow).or(s.c172.map(|r| r.fuel_flow)).unwrap_or(0.0)),
    ("fuel_1a", |s| s.sr71.map_or(0.0, |r| r.fuel[0])),
    ("fuel_1", |s| s.sr71.map_or(0.0, |r| r.fuel[1])),
    ("fuel_2", |s| s.sr71.map_or(0.0, |r| r.fuel[2])),
    ("fuel_3", |s| s.sr71.map_or(0.0, |r| r.fuel[3])),
    ("fuel_4", |s| s.sr71.map_or(0.0, |r| r.fuel[4])),
    ("fuel_5", |s| s.sr71.map_or(0.0, |r| r.fuel[5])),
    ("fuel_6a", |s| s.sr71.map_or(0.0, |r| r.fuel[6])),
    ("fuel_6b", |s| s.sr71.map_or(0.0, |r| r.fuel[7])),
    ("cg_mac", |s| s.sr71.map_or(0.0, |r| r.cg_percent / 100.0)),
    ("mass", |s| s.sr71.map(|r| r.mass).or(s.c172.map(|r| r.mass)).unwrap_or(0.0)),
    ("power_left", |s| s.sr71.map_or(0.0, |r| r.power[0])),
    ("power_right", |s| s.sr71.map_or(0.0, |r| r.power[1])),
    ("afterburner_left", |s| s.sr71.map_or(0.0, |r| r.afterburner[0] as u32 as f64)),
    ("afterburner_right", |s| s.sr71.map_or(0.0, |r| r.afterburner[1] as u32 as f64)),
    ("thrust_left", |s| s.sr71.map_or(0.0, |r| r.thrust[0])),
    ("thrust_right", |s| s.sr71.map_or(0.0, |r| r.thrust[1])),
    ("inlet_left", |s| s.sr71.map_or(0.0, |r| r.inlet[0].code() as f64)),
    ("inlet_right", |s| s.sr71.map_or(0.0, |r| r.inlet[1].code() as f64)),
    ("spike_left", |s| s.sr71.map_or(0.0, |r| r.spike_aft[0])),
    ("spike_right", |s| s.sr71.map_or(0.0, |r| r.spike_aft[1])),
    ("bypass_left", |s| s.sr71.map_or(0.0, |r| r.bypass[0])),
    ("bypass_right", |s| s.sr71.map_or(0.0, |r| r.bypass[1])),
    ("share_inlet", |s| s.sr71.map_or(0.0, |r| r.share[0])),
    ("share_engine", |s| s.sr71.map_or(0.0, |r| r.share[1])),
    ("share_nozzle", |s| s.sr71.map_or(0.0, |r| r.share[2])),
    ("gear", |s| s.sr71.map_or(0.0, |r| gear_code(r.gear) as f64)),
    ("chute", |s| s.sr71.map_or(0.0, |r| chute_code(r.chute) as f64)),
    ("limits", |s| s.sr71.map_or(0.0, |r| r.limits as f64)),
    // Schema 6: altimetry on the day (the C172 flies in an atmosphere referenced to mean sea level).
    ("outside_air_temperature", |s| s.outside_air_temperature),
    ("pressure_altitude", |s| s.pressure_altitude),
    ("density_altitude", |s| s.density_altitude),
    ("altimeter_setting", |s| s.altimeter_setting),
    // What the altimeter reads: from the static pressure its port sees (a blocked port holds it), Kollsman-set.
    ("altimeter_altitude", |s| {
        let st = air::Standard::new();
        let seen = s.c172.map_or(s.pressure_altitude, |r| st.pressure_altitude(r.static_indicated.max(1.0)));
        seen - st.pressure_altitude(s.altimeter_setting)
    }),
    // Schema 6: the Cessna 172P's systems and the observer's measures (zero for another vehicle).
    ("stall_warning", |s| s.c172.map_or(0.0, |r| r.stall_warning as u32 as f64)),
    ("buffet", |s| s.c172.map_or(0.0, |r| r.buffet)),
    ("flap_left", |s| s.c172.map_or(0.0, |r| r.flaps[0])),
    ("flap_right", |s| s.c172.map_or(0.0, |r| r.flaps[1])),
    ("engine_rpm", |s| s.c172.map_or(0.0, |r| r.rpm)),
    ("manifold_pressure", |s| s.c172.map_or(0.0, |r| r.manifold_pressure)),
    ("fuel_left", |s| s.c172.map_or(0.0, |r| r.fuel[0])),
    ("fuel_right", |s| s.c172.map_or(0.0, |r| r.fuel[1])),
    ("egt", |s| s.c172.map_or(0.0, |r| r.egt)),
    ("oil_temperature", |s| s.c172.map_or(0.0, |r| r.oil_temperature)),
    ("oil_pressure", |s| s.c172.map_or(0.0, |r| r.oil_pressure)),
    ("engine_running", |s| s.c172.map_or(0.0, |r| r.running as u32 as f64)),
    ("carb_ice", |s| s.c172.map_or(0.0, |r| r.carb_ice)),
    ("cg_station", |s| s.c172.map_or(0.0, |r| r.cg_station)),
    ("cg_lateral", |s| s.c172.map_or(0.0, |r| r.cg_lateral)),
    ("category", |s| s.c172.map_or(0.0, |r| r.category as u32 as f64)),
    ("c172_limits", |s| s.c172.map_or(0.0, |r| r.limits as f64)),
    ("torque_reaction", |s| s.c172.map_or(0.0, |r| r.torque_reaction.x)),
    ("p_factor_pitch", |s| s.c172.map_or(0.0, |r| r.p_factor.y)),
    ("p_factor_yaw", |s| s.c172.map_or(0.0, |r| r.p_factor.z)),
    ("gyroscopic_pitch", |s| s.c172.map_or(0.0, |r| r.gyroscopic.y)),
    ("gyroscopic_yaw", |s| s.c172.map_or(0.0, |r| r.gyroscopic.z)),
    // Schema 7: the instruments as they read (failures included), electrics, strikes, runway terms, touchdown.
    ("static_indicated", |s| s.c172.map_or(s.static_pressure, |r| r.static_indicated)),
    ("vsi", |s| s.c172.map_or(s.vertical_speed, |r| r.vsi)),
    ("attitude_pitch", |s| s.pitch.radians() + s.c172.map_or(0.0, |r| r.ai_error[0])),
    ("attitude_roll", |s| s.roll.radians() + s.c172.map_or(0.0, |r| r.ai_error[1])),
    ("heading_indicator", |s| (s.heading.radians() + s.c172.map_or(0.0, |r| r.dg_error)).rem_euclid(core::f64::consts::TAU)),
    ("gyro_spin", |s| s.c172.map_or(1.0, |r| r.gyro_spin)),
    ("bus_voltage", |s| s.c172.map_or(0.0, |r| r.bus_voltage)),
    ("ammeter", |s| s.c172.map_or(0.0, |r| r.ammeter)),
    ("low_voltage", |s| s.c172.map_or(0.0, |r| r.low_voltage as u32 as f64)),
    ("fuel_gauge_left", |s| s.c172.map_or(0.0, |r| r.fuel_gauges[0])),
    ("fuel_gauge_right", |s| s.c172.map_or(0.0, |r| r.fuel_gauges[1])),
    ("failed_systems", |s| s.c172.map_or(0.0, |r| r.failed as f64)),
    ("strikes", |s| s.c172.map_or(0.0, |r| r.strikes as f64)),
    ("strike_time", |s| s.c172.map_or(-1.0, |r| r.strike_time)),
    ("strike_parts", |s| s.c172.map_or(0.0, |r| r.strike_parts as f64)),
    ("ground_track", |s| s.ground_track),
    ("height_above_runway", |s| s.height_above_runway),
    ("runway_along", |s| s.runway_along),
    ("runway_across", |s| s.runway_across),
    ("touchdown", |s| s.touchdown.is_some() as u32 as f64),
    ("touchdown_time", |s| s.touchdown.map_or(0.0, |t| t.time)),
    ("touchdown_sink_rate", |s| s.touchdown.map_or(0.0, |t| t.sink_rate)),
    ("touchdown_ground_speed", |s| s.touchdown.map_or(0.0, |t| t.ground_speed)),
    ("touchdown_drift", |s| s.touchdown.map_or(0.0, |t| t.drift)),
    ("touchdown_crab", |s| s.touchdown.map_or(0.0, |t| t.crab)),
    ("touchdown_along", |s| s.touchdown.map_or(0.0, |t| t.along)),
    ("touchdown_across", |s| s.touchdown.map_or(0.0, |t| t.across)),
    ("touchdown_pitch", |s| s.touchdown.map_or(0.0, |t| t.pitch)),
    ("touchdown_roll", |s| s.touchdown.map_or(0.0, |t| t.roll)),
    ("touchdown_wheel", |s| s.touchdown.map_or(0.0, |t| t.first.code() as f64)),
    // Schema 8: the systems (docs/systems-state.md): the engine's slow state, the fuel and the electrical system.
    ("cht", |s| s.c172.map_or(0.0, |r| r.engine.cht)),
    ("oil_quantity", |s| s.c172.map_or(0.0, |r| r.engine.oil_quantity)),
    ("intake_fuel", |s| s.c172.map_or(0.0, |r| r.engine.film)),
    ("primer_fuel", |s| s.c172.map_or(0.0, |r| r.engine.primer)),
    ("engine_roughness", |s| s.c172.map_or(0.0, |r| r.engine.roughness)),
    ("detonation", |s| s.c172.map_or(0.0, |r| r.engine.knock)),
    ("engine_damage", |s| s.c172.map_or(0.0, |r| r.engine.damage)),
    ("charge_phi", |s| s.c172.map_or(0.0, |r| r.engine.phi)),
    ("carburettor_temperature", |s| s.c172.map_or(0.0, |r| r.engine.carburettor_temperature)),
    ("air_moisture", |s| s.c172.map_or(0.0, |r| r.engine.moisture)),
    ("strainer_water", |s| s.c172.map_or(0.0, |r| r.engine.strainer_water)),
    ("water_slug", |s| s.c172.map_or(0.0, |r| r.engine.water_slug)),
    ("tank_left_feeds", |s| s.c172.map_or(0.0, |r| r.engine.tank_open[0] as u32 as f64)),
    ("tank_right_feeds", |s| s.c172.map_or(0.0, |r| r.engine.tank_open[1] as u32 as f64)),
    ("avionics_bus", |s| s.c172.map_or(0.0, |r| r.electric.avionics_bus)),
    ("alternator_current", |s| s.c172.map_or(0.0, |r| r.electric.alternator_current)),
    ("starter_current", |s| s.c172.map_or(0.0, |r| r.electric.starter_current)),
    ("battery_charge", |s| s.c172.map_or(0.0, |r| r.electric.battery_charge)),
    ("over_voltage", |s| s.c172.map_or(0.0, |r| r.electric.over_voltage as u32 as f64)),
    // The flight instruments as instruments (c172::instruments): the vacuum, the turn coordinator and its ball, the
    // magnetic compass and the field it reads, pitot ice.
    ("suction", |s| s.c172.map_or(0.0, |r| r.gauges.suction)),
    ("turn_needle", |s| s.c172.map_or(0.0, |r| r.gauges.turn)),
    ("turn_flag", |s| s.c172.map_or(0.0, |r| r.gauges.turn_flag as u32 as f64)),
    ("ball", |s| s.c172.map_or(0.0, |r| r.gauges.ball)),
    ("compass", |s| s.c172.map_or(0.0, |r| r.gauges.compass)),
    ("magnetic_variation", |s| s.c172.map_or(0.0, |r| r.gauges.variation)),
    ("magnetic_dip", |s| s.c172.map_or(0.0, |r| r.gauges.dip)),
    ("pitot_ice", |s| s.c172.map_or(0.0, |r| r.pitot_ice)),
    // The nav receivers and the autopilot (c172::avionics).
    ("nav1_needle", |s| s.c172.map_or(0.0, |r| r.nav[0].needle)),
    ("nav1_flag", |s| s.c172.map_or(2.0, |r| r.nav[0].flag as f64)),
    ("nav1_glideslope", |s| s.c172.map_or(0.0, |r| r.nav[0].glideslope)),
    ("nav1_glideslope_valid", |s| s.c172.map_or(0.0, |r| r.nav[0].glideslope_valid as u32 as f64)),
    ("nav2_needle", |s| s.c172.map_or(0.0, |r| r.nav[1].needle)),
    ("nav2_flag", |s| s.c172.map_or(2.0, |r| r.nav[1].flag as f64)),
    ("nav2_glideslope", |s| s.c172.map_or(0.0, |r| r.nav[1].glideslope)),
    ("nav2_glideslope_valid", |s| s.c172.map_or(0.0, |r| r.nav[1].glideslope_valid as u32 as f64)),
    ("autopilot_engaged", |s| s.c172.map_or(0.0, |r| r.autopilot.engaged)),
    ("autopilot_trim", |s| s.c172.map_or(0.0, |r| r.autopilot.trim)),
    ("autopilot_glideslope", |s| s.c172.map_or(0.0, |r| r.autopilot.glideslope)),
    ("autopilot_roll_servo", |s| s.c172.map_or(0.0, |r| r.autopilot.servo[0])),
    ("autopilot_pitch_servo", |s| s.c172.map_or(0.0, |r| r.autopilot.servo[1])),
    ("dme_valid", |s| s.c172.map_or(0.0, |r| r.dme.valid as u32 as f64)),
    ("dme_range", |s| s.c172.map_or(0.0, |r| r.dme.range_nm)),
    ("dme_ground_speed", |s| s.c172.map_or(0.0, |r| r.dme.speed_kt)),
    ("dme_minutes", |s| s.c172.map_or(0.0, |r| r.dme.minutes)),
    ("adf_needle", |s| s.c172.map_or(0.0, |r| r.adf.needle)),
    ("adf_bearing", |s| s.c172.map_or(0.0, |r| r.adf.bearing)),
    ("adf_signal", |s| s.c172.map_or(0.0, |r| r.adf.signal as u32 as f64)),
    ("marker_outer", |s| s.c172.map_or(0.0, |r| r.adf.markers[0] as u32 as f64)),
    ("marker_middle", |s| s.c172.map_or(0.0, |r| r.adf.markers[1] as u32 as f64)),
    ("marker_inner", |s| s.c172.map_or(0.0, |r| r.adf.markers[2] as u32 as f64)),
    ("transponder_replying", |s| s.c172.map_or(0.0, |r| r.transponder.replying as u32 as f64)),
    ("transponder_reply_code", |s| s.c172.map_or(0.0, |r| r.transponder.code as f64)),
    ("transponder_ident_active", |s| s.c172.map_or(0.0, |r| r.transponder.ident as u32 as f64)),
    ("transponder_lamp", |s| s.c172.map_or(0.0, |r| r.transponder.lamp as u32 as f64)),
    ("transponder_altitude", |s| s.c172.map_or(0.0, |r| r.transponder.altitude_ft)),
    ("transponder_altitude_valid", |s| s.c172.map_or(0.0, |r| r.transponder.altitude_valid as u32 as f64)),
    ("audio_nav1", |s| s.c172.map_or(0.0, |r| r.audio.nav[0] as f64)),
    ("audio_nav2", |s| s.c172.map_or(0.0, |r| r.audio.nav[1] as f64)),
    ("audio_adf", |s| s.c172.map_or(0.0, |r| r.audio.adf as f64)),
    ("audio_dme", |s| s.c172.map_or(0.0, |r| r.audio.dme as f64)),
    ("audio_marker", |s| s.c172.map_or(0.0, |r| r.audio.marker as f64)),
];

const GEAR_STATES: [&str; 4] = ["down", "up", "moving up", "moving down"];
fn gear_code(g: GearState) -> u32 {
    match g {
        GearState::Down => 0,
        GearState::Up => 1,
        GearState::Moving { toward: sr71::controls::GearLever::Up, .. } => 2,
        GearState::Moving { toward: sr71::controls::GearLever::Down, .. } => 3,
    }
}
const CHUTE_STATES: [&str; 4] = ["stowed", "deployed", "jettisoned", "failed"];
fn chute_code(c: ChuteState) -> u32 {
    match c {
        ChuteState::Stowed => 0,
        ChuteState::Deployed => 1,
        ChuteState::Jettisoned => 2,
        ChuteState::Failed => 3,
    }
}

pub fn to_wire(s: &Snapshot) -> Vec<f64> {
    WIRE.iter().map(|(_, get)| get(s)).collect()
}

/// Self-description for hosts, as JSON. `errors` are the boundary's return codes in order.
pub fn schema_json(tick_hz: u32, errors: &[&str]) -> String {
    let list = |items: &mut dyn Iterator<Item = &str>| items.map(|s| format!("\"{s}\"")).collect::<Vec<_>>().join(",");
    format!(
        "{{\"schema\":{},\"core\":\"{}\",\"tick_hz\":{},\"control_scale\":{},\"controls\":[{}],\"fields\":[{}],\"status\":[{}],\"provenance\":[{}],\"errors\":[{}],\"vehicles\":[{}],\"vehicle_controls\":{{{}}},\"inlet_states\":[{}],\"gear_states\":[{}],\"chute_states\":[{}],\"limits\":[{}],\"sr71_tanks\":[{}],\"sr71_tank_capacity_kg\":[{}],\"flap_positions\":[{}],\"magneto_positions\":[{}],\"fuel_positions\":[{}],\"legacy_controls\":[{}],\"c172_neutral\":[{}],\"c172_limits\":[{}],\"c172_categories\":[\"utility\",\"normal\",\"outside\"],\"c172_systems\":[{}],\"c172_strikes\":[{}],\"c172_wheels\":[{}],\"c172_surfaces\":[{}],\"panel\":[{}],\"settable\":[{}],\"stations\":[{}]}}",
        SCHEMA_VERSION,
        CORE_VERSION,
        tick_hz,
        controls::SCALE,
        list(&mut controls::NAMES.iter().copied()),
        list(&mut WIRE.iter().map(|(name, _)| *name)),
        list(&mut STATUSES.iter().map(|s| status_label(*s))),
        list(&mut Provenance::ALL.iter().map(|p| p.label())),
        list(&mut errors.iter().copied()),
        list(&mut Kind::ALL.iter().map(|k| k.name())),
        Kind::ALL.iter().map(|k| format!("\"{}\":[{}]", k.name(), list(&mut k.controls().iter().copied()))).collect::<Vec<_>>().join(","),
        list(&mut InletState::ALL_CODES.iter().copied()),
        list(&mut GEAR_STATES.iter().copied()),
        list(&mut CHUTE_STATES.iter().copied()),
        list(&mut Limit::ALL.iter().map(|l| l.label())),
        list(&mut sr71::fuel::NAMES.iter().copied()),
        sr71::fuel::full().iter().map(|c| format!("{c}")).collect::<Vec<_>>().join(","),
        list(&mut controls::FLAP_POSITIONS.iter().copied()),
        list(&mut controls::MAGNETO_POSITIONS.iter().copied()),
        list(&mut controls::FUEL_POSITIONS.iter().copied()),
        list(&mut controls::LEGACY.iter().copied()),
        Controls::NEUTRAL.wire().iter().map(|x| x.to_string()).collect::<Vec<_>>().join(","),
        list(&mut c172::observe::Limit::ALL.iter().map(|l| l.label())),
        list(&mut c172::systems::System::ALL.iter().map(|x| x.name())),
        list(&mut c172::systems::Strike::ALL.iter().map(|x| x.name())),
        list(&mut c172::systems::Wheel::ALL.iter().map(|x| x.name())),
        list(&mut c172::systems::Surface::ALL.iter().map(|x| x.name())),
        c172::panel::ITEMS
            .iter()
            .map(|i| {
                let extra = match i.kind {
                    c172::panel::Kind::Breaker(a) => format!(",\"amps\":{a}"),
                    c172::panel::Kind::Frequency(k) => format!(",\"step\":{k}"),
                    _ => String::new(),
                };
                format!(
                    "{{\"name\":\"{}\",\"kind\":\"{}\",\"min\":{},\"max\":{},\"running\":{},\"cold\":{}{},\"tip\":\"{}\"}}",
                    i.name,
                    i.kind.name(),
                    i.min,
                    i.max,
                    i.running,
                    i.cold,
                    extra,
                    i.tip.replace('"', "'")
                )
            })
            .collect::<Vec<_>>()
            .join(","),
        list(&mut (0..c172::SETTABLE).filter_map(c172::settable_name).collect::<Vec<_>>().iter().map(|s| s.as_str())),
        crate::nav::stations().map(|(ident, kind)| format!("{{\"ident\":\"{ident}\",\"kind\":\"{kind}\"}}")).collect::<Vec<_>>().join(","),
    )
}
