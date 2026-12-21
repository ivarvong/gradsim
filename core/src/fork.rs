//! Saved states: a session's whole state as a blob a host can keep and start a new session from (a fork), for
//! both vehicles. It is what a state URL carries (`web/state-url.js`).
//!
//! The blob is little-endian 64-bit words. The head is eleven: `MAGIC`, `VERSION`, the vehicle, the tick rate, a hash
//! of the scenario text, the anchor (latitude, longitude, heading bits), the core build the host named
//! (`Session::set_build`), the terrain's identity (`Terrain::identity`) and the tick. Then every field of the state in
//! a fixed order, and the held controls. A blob restores only into a session of the same vehicle, on the same build
//! and terrain, built on the same scenario, anchor and tick rate: each is checked, and a mismatch is an error that
//! leaves the session as it was. Every float goes as its bits, so a restored session continues bit for bit: same
//! inputs, same fingerprint (`tests/fork.rs`; `tests/record.rs`, `a_forked_session_flies_the_same_bits`).
use crate::c172::electrical::Electrical;
use crate::c172::fuel::FuelSystem;
use crate::c172::panel::Panel;
use crate::c172::powerplant::Powerplant;
use crate::c172::systems::{Instruments, Scheduled, Strike, Surface, System, Systems, Touchdown, Trigger, Wheel, MAX_FAILURES};
use crate::c172::turbulence::{Gust, Gusts, Intensity, Rng, Turbulence};
use crate::c172::{self, mass, Discrete, EngineState};
use crate::controls::{Controls, COUNT};
use crate::frames::{v, Rot};
use crate::sim::{CrashCause, Status};
use crate::sr71::{self, Sr71};
use crate::time::Tick;
use crate::vehicle::Part;
use simkernel::body::Motion;
use simkernel::step::RigidBody;

pub const MAGIC: u64 = u64::from_le_bytes(*b"SIMSTATE");
/// 2: the head carries the core build and the terrain identity, and the SR-71 has a layout.
/// 3: each vehicle's stores end with its tyres' deflections (two a gear leg: `c172::STORES` 11, `sr71::STORES` 18).
/// 4: the C172 carries its systems: the engine's slow state (`powerplant`), the panel's items, the electrical system
/// and the fuel system; the failure set is 64 bits. A format 3 state opens on the core build that saved it
/// (`web/core-archive.js`), or on this one from its motion (`motion_of`).
/// 5: the C172's systems end with its radios (`c172::radios`: the DME, the ADF's needle, the transponder's IDENT), its
/// panel has the DME's two items and its electrical system a heat for every breaker (20). A format 4 state opens on
/// the core build that saved it, or on this one from its motion.
pub const VERSION: u64 = 5;
/// The oldest format whose head and motion are laid out as this one's (`motion_of` reads them).
pub const OLDEST_MOTION: u64 = 2;
/// Words in the head, the tick last.
pub const HEAD: usize = 11;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ForkError {
    /// Not a saved state, or one of another version.
    Magic,
    Version,
    /// This session flies another vehicle.
    Vehicle,
    /// The blob was saved by another build of the core: it would restore, and then fly on differently.
    Build,
    /// The blob was saved over other ground.
    Terrain,
    /// The blob was saved from a session with another scenario, anchor or tick rate.
    Context,
    /// The blob ends early or has bytes over.
    Length,
    /// A field out of its range (an enum code, a quaternion that is not a unit one, a control value).
    Value(&'static str),
}

/// What a saved state must match in the session it is restored into.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Context {
    pub vehicle: u64,
    pub hz: u64,
    pub scenario: u64,
    pub anchor: [u64; 3],
    /// The build of the core, as the host names it (`Session::set_build`).
    pub build: u64,
    /// `Terrain::identity` of the ground the session flies over.
    pub terrain: u64,
}

/// The build a session has until its host names one: FNV-1a of the crate version. A WebAssembly host names the
/// binary itself (`sim_build`), which no code inside it can do.
pub fn core_build() -> u64 {
    crate::snapshot::CORE_VERSION.bytes().fold(0xcbf2_9ce4_8422_2325_u64, |h, b| (h ^ b as u64).wrapping_mul(0x0000_0100_0000_01b3))
}

/// FNV-1a over the scenario's directives, one per line.
pub fn scenario_hash(lines: &[String]) -> u64 {
    lines
        .iter()
        .flat_map(|l| l.bytes().chain(*b"\n"))
        .fold(0xcbf2_9ce4_8422_2325_u64, |h, b| (h ^ b as u64).wrapping_mul(0x0000_0100_0000_01b3))
}

fn bits(x: f64) -> u64 {
    x.to_bits()
}

fn head(cx: &Context, tick: Tick) -> Vec<u64> {
    vec![MAGIC, VERSION, cx.vehicle, cx.hz, cx.scenario, cx.anchor[0], cx.anchor[1], cx.anchor[2], cx.build, cx.terrain, tick.0]
}

fn motion_words(m: &Motion) -> [u64; 13] {
    let [w, x, y, z] = m.att.wxyz();
    [m.pos.x, m.pos.y, m.pos.z, m.vel.x, m.vel.y, m.vel.z, w, x, y, z, m.omega.x, m.omega.y, m.omega.z].map(bits)
}

fn status_code(status: Status) -> u64 {
    match status {
        Status::Flying => 0,
        Status::Crashed(CrashCause::GearCollapse) => 1,
        Status::Crashed(CrashCause::Overstress) => 2,
        Status::Crashed(CrashCause::Struck(p)) => 3 + part_code(p),
    }
}

/// The words of a C172 state, its held controls and its context.
pub fn save_c172(cx: &Context, s: &c172::State, u: &Controls) -> Vec<u64> {
    let m = &s.body.motion;
    let d = &s.discrete;
    let mut w = head(cx, s.body.tick);
    w.extend(motion_words(m));
    w.extend(s.body.stores.map(bits));
    match &d.turbulence {
        None => w.push(0),
        Some(t) => {
            let (code, value) = match t.intensity {
                Intensity::Light => (0, 0.0),
                Intensity::Moderate => (1, 0.0),
                Intensity::Severe => (2, 0.0),
                Intensity::Wind(w20) => (3, w20),
            };
            w.extend([1, t.rng.0, code, bits(value)]);
            w.extend(t.state.map(bits));
            w.extend(t.gust.linear.map(bits));
            w.extend(t.gust.gradient.map(bits));
        }
    }
    match &d.gusts {
        None => w.push(0),
        Some(g) => w.extend([1, g.rng.0].into_iter().chain([g.amplitude, g.toward[0], g.toward[1], g.clock, g.length, g.peak].map(bits))),
    }
    w.extend(d.flaps.map(bits));
    let e = &d.engine;
    w.extend([e.fuel_in_lines, e.ice, e.oil, e.egt].map(bits));
    w.push(e.icing as u64);
    w.extend(e.plant.words());
    let l = &d.loading;
    w.extend([l.front, l.rear, l.baggage1, l.baggage2].map(bits));
    let y = &d.systems;
    w.extend([y.surface.code(), y.failed, y.strikes as u64, y.touching as u64, bits(y.strike_time), y.strike_parts as u64]);
    for f in &y.schedule {
        w.extend(match f {
            None => [0, 0, 0],
            Some(Scheduled { system, trigger: Trigger::At(t) }) => [1, system.code(), bits(*t)],
            Some(Scheduled { system, trigger: Trigger::Above(h) }) => [2, system.code(), bits(*h)],
        });
    }
    let i = &y.instruments;
    w.extend(
        [
            i.pitot_trapped,
            i.static_trapped,
            i.vsi,
            i.last_altitude,
            i.spin,
            i.ai_error[0],
            i.ai_error[1],
            i.dg_error,
            i.tc_spin,
            i.tc_rate,
            i.ball,
            i.compass[0],
            i.compass[1],
            i.pitot_ice,
        ]
        .map(bits),
    );
    match &y.touchdown {
        None => w.push(0),
        Some(t) => {
            w.push(1);
            w.extend([t.time].into_iter().chain(t.pos).chain(t.vel).chain(t.att).map(bits));
            w.push(t.first.code());
        }
    }
    w.push(bits(y.air_time));
    w.extend(y.brakes.map(bits));
    w.extend(y.autopilot.words());
    w.extend(y.radios.words());
    w.extend(d.panel.words());
    w.extend(d.electrical.words());
    w.extend(d.fuel.words());
    w.push(status_code(s.status));
    w.extend(u.wire().map(|x| x as i64 as u64));
    w
}

/// The words of an SR-71 state, its held controls and its context: the head, the motion, the stores (fuel by tank
/// and the two engines' spool states), the discrete state as the fingerprint reads it, the status and the controls.
pub fn save_sr71(cx: &Context, s: &sr71::State, u: &sr71::controls::Controls) -> Vec<u64> {
    let mut w = head(cx, s.body.tick);
    w.extend(motion_words(&s.body.motion));
    w.extend(s.body.stores.map(bits));
    w.extend_from_slice(&s.discrete.words()[..sr71::Discrete::STATE_WORDS]);
    w.push(status_code(s.status));
    w.extend(u.wire().map(|x| x as i64 as u64));
    w
}

const PARTS: [Part; 6] = [Part::Nose, Part::LeftWingtip, Part::RightWingtip, Part::Roof, Part::Tail, Part::Belly];
fn part_code(p: Part) -> u64 {
    PARTS.iter().position(|x| *x == p).map_or(0, |i| i as u64)
}

struct Reader<'a> {
    words: &'a [u64],
    at: usize,
}

impl Reader<'_> {
    fn u(&mut self) -> Result<u64, ForkError> {
        let w = self.words.get(self.at).copied().ok_or(ForkError::Length)?;
        self.at += 1;
        Ok(w)
    }
    fn f(&mut self) -> Result<f64, ForkError> {
        self.u().map(f64::from_bits)
    }
    fn fs<const N: usize>(&mut self) -> Result<[f64; N], ForkError> {
        let mut out = [0.0; N];
        for x in &mut out {
            *x = self.f()?;
        }
        Ok(out)
    }
    fn flag(&mut self, what: &'static str) -> Result<bool, ForkError> {
        match self.u()? {
            0 => Ok(false),
            1 => Ok(true),
            _ => Err(ForkError::Value(what)),
        }
    }
    fn pick<T: Copy>(&mut self, all: &[T], what: &'static str) -> Result<T, ForkError> {
        let k = self.u()?;
        all.get(k as usize).copied().ok_or(ForkError::Value(what))
    }
}

/// The head against the session's context, most telling mismatch first: not a state, another vehicle, another build,
/// other ground, then the rest of the start. Returns the tick.
fn read_head(cx: &Context, r: &mut Reader) -> Result<Tick, ForkError> {
    if r.u()? != MAGIC {
        return Err(ForkError::Magic);
    }
    if r.u()? != VERSION {
        return Err(ForkError::Version);
    }
    if r.u()? != cx.vehicle {
        return Err(ForkError::Vehicle);
    }
    let start = [r.u()?, r.u()?, r.u()?, r.u()?, r.u()?];
    let (build, terrain) = (r.u()?, r.u()?);
    if build != cx.build {
        return Err(ForkError::Build);
    }
    if terrain != cx.terrain {
        return Err(ForkError::Terrain);
    }
    if start != [cx.hz, cx.scenario, cx.anchor[0], cx.anchor[1], cx.anchor[2]] {
        return Err(ForkError::Context);
    }
    Ok(Tick(r.u()?))
}

fn read_motion(r: &mut Reader) -> Result<Motion, ForkError> {
    let [px, py, pz, vx, vy, vz] = r.fs::<6>()?;
    let att = Rot::from_wxyz(r.fs::<4>()?).ok_or(ForkError::Value("attitude"))?;
    let [ox, oy, oz] = r.fs::<3>()?;
    Ok(Motion { pos: v(px, py, pz), vel: v(vx, vy, vz), att, omega: v(ox, oy, oz) })
}

/// The motion (position, velocity, attitude, body rates) of a saved state of `vehicle`, whatever build, terrain,
/// scenario and start it was saved with. This is what survives a change of core: a session on another build cannot
/// continue the state, but it can start from where the aircraft was and how it was moving. Formats 2 and later keep
/// the motion in the thirteen words after the head. The tick comes with it: the position is inertial, so the same
/// words are another longitude at another time.
pub fn motion_of(vehicle: u64, words: &[u64]) -> Result<(Tick, Motion), ForkError> {
    let mut r = Reader { words, at: 0 };
    if r.u()? != MAGIC {
        return Err(ForkError::Magic);
    }
    if !(OLDEST_MOTION..=VERSION).contains(&r.u()?) {
        return Err(ForkError::Version);
    }
    if r.u()? != vehicle {
        return Err(ForkError::Vehicle);
    }
    r.at = HEAD - 1;
    let tick = Tick(r.u()?);
    let m = read_motion(&mut r)?;
    let finite = |a: [f64; 3]| a.iter().all(|x| x.is_finite());
    if !finite([m.pos.x, m.pos.y, m.pos.z]) || !finite([m.vel.x, m.vel.y, m.vel.z]) || !finite([m.omega.x, m.omega.y, m.omega.z]) {
        return Err(ForkError::Value("motion"));
    }
    Ok((tick, m))
}

fn read_status(r: &mut Reader) -> Result<Status, ForkError> {
    Ok(match r.u()? {
        0 => Status::Flying,
        1 => Status::Crashed(CrashCause::GearCollapse),
        2 => Status::Crashed(CrashCause::Overstress),
        k => Status::Crashed(CrashCause::Struck(*PARTS.get((k - 3) as usize).ok_or(ForkError::Value("status"))?)),
    })
}

/// Words to an SR-71 state and its held controls, for a session with context `cx`.
pub fn load_sr71(cx: &Context, words: &[u64]) -> Result<(sr71::State, sr71::controls::Controls), ForkError> {
    let mut r = Reader { words, at: 0 };
    let tick = read_head(cx, &mut r)?;
    let motion = read_motion(&mut r)?;
    let stores: sr71::Stores = r.fs::<{ sr71::STORES }>()?;
    if !stores.iter().all(|x| x.is_finite()) {
        return Err(ForkError::Value("stores"));
    }
    let mut discrete = [0_u64; sr71::Discrete::STATE_WORDS];
    for w in &mut discrete {
        *w = r.u()?;
    }
    let discrete = sr71::Discrete::from_words(discrete).ok_or(ForkError::Value("discrete state"))?;
    let status = read_status(&mut r)?;
    let mut wire = [0_i32; sr71::controls::COUNT];
    for x in &mut wire {
        *x = i32::try_from(r.u()? as i64).map_err(|_| ForkError::Value("control"))?;
    }
    let controls = sr71::controls::Controls::parse(wire).map_err(|_| ForkError::Value("control"))?;
    if r.at != words.len() {
        return Err(ForkError::Length);
    }
    let mass = sr71::fuel::mass(&Sr71::tanks(&stores)).1;
    Ok((sr71::State { body: RigidBody { tick, motion, stores, mass }, discrete, status }, controls))
}

/// Words to a C172 state and its held controls, for a session with context `cx`.
pub fn load_c172(cx: &Context, words: &[u64]) -> Result<(c172::State, Controls), ForkError> {
    let mut r = Reader { words, at: 0 };
    let tick = read_head(cx, &mut r)?;
    let motion = read_motion(&mut r)?;
    let stores: c172::Stores = r.fs::<{ c172::STORES }>()?;
    let turbulence = if r.flag("turbulence")? {
        let rng = Rng(r.u()?);
        let code = r.u()?;
        let value = r.f()?;
        let intensity = match code {
            0 => Intensity::Light,
            1 => Intensity::Moderate,
            2 => Intensity::Severe,
            3 => Intensity::Wind(value),
            _ => return Err(ForkError::Value("turbulence intensity")),
        };
        let state = r.fs::<8>()?;
        let gust = Gust { linear: r.fs::<3>()?, gradient: r.fs::<3>()? };
        Some(Turbulence { rng, intensity, state, gust })
    } else {
        None
    };
    let gusts = if r.flag("gusts")? {
        let rng = Rng(r.u()?);
        let [amplitude, t0, t1, clock, length, peak] = r.fs::<6>()?;
        Some(Gusts { rng, amplitude, toward: [t0, t1], clock, length, peak })
    } else {
        None
    };
    let flaps = r.fs::<2>()?;
    let [fuel_in_lines, ice, oil, egt] = r.fs::<4>()?;
    let icing = r.flag("icing")?;
    let mut plant = [0u64; Powerplant::WORDS];
    for x in &mut plant {
        *x = r.u()?;
    }
    let engine = EngineState { fuel_in_lines, ice, oil, egt, icing, plant: Powerplant::from_words(plant) };
    let [front, rear, baggage1, baggage2] = r.fs::<4>()?;
    let loading = mass::Loading { front, rear, baggage1, baggage2 };
    let surface = r.pick(&Surface::ALL, "surface")?;
    let failed = r.u()?;
    let strikes = u32::try_from(r.u()?).map_err(|_| ForkError::Value("strikes"))?;
    let touching = u32::try_from(r.u()?).map_err(|_| ForkError::Value("strikes"))?;
    let strike_time = r.f()?;
    let strike_parts = u32::try_from(r.u()?).map_err(|_| ForkError::Value("strikes"))?;
    if failed >> System::ALL.len() != 0 || (strikes | touching | strike_parts) >> Strike::ALL.len() != 0 {
        return Err(ForkError::Value("failure or strike bits"));
    }
    let mut schedule = [None; MAX_FAILURES];
    for slot in &mut schedule {
        let tag = r.u()?;
        let system = r.pick(&System::ALL, "failure")?;
        let value = r.f()?;
        *slot = match tag {
            0 => None,
            1 => Some(Scheduled { system, trigger: Trigger::At(value) }),
            2 => Some(Scheduled { system, trigger: Trigger::Above(value) }),
            _ => return Err(ForkError::Value("failure trigger")),
        };
    }
    let [pitot_trapped, static_trapped, vsi, last_altitude, spin, ai0, ai1, dg_error, tc_spin, tc_rate, ball, card, card_rate, pitot_ice] =
        r.fs::<14>()?;
    let instruments = Instruments {
        pitot_trapped,
        static_trapped,
        vsi,
        last_altitude,
        spin,
        ai_error: [ai0, ai1],
        dg_error,
        tc_spin,
        tc_rate,
        ball,
        compass: [card, card_rate],
        pitot_ice,
    };
    let touchdown = if r.flag("touchdown")? {
        let time = r.f()?;
        let pos = r.fs::<3>()?;
        let vel = r.fs::<3>()?;
        let att = r.fs::<4>()?;
        let first = r.pick(&Wheel::ALL, "first wheel")?;
        Some(Touchdown { time, pos, vel, att, first })
    } else {
        None
    };
    let air_time = r.f()?;
    let brakes = r.fs::<2>()?;
    let mut aw = [0u64; crate::c172::avionics::Autopilot::WORDS];
    for x in &mut aw {
        *x = r.u()?;
    }
    let autopilot = crate::c172::avionics::Autopilot::from_words(&aw);
    let mut rw = [0u64; crate::c172::radios::Radios::WORDS];
    for x in &mut rw {
        *x = r.u()?;
    }
    let radios = crate::c172::radios::Radios::from_words(&rw);
    let systems = Systems {
        surface,
        schedule,
        failed,
        instruments,
        strikes,
        touching,
        strike_time,
        strike_parts,
        touchdown,
        air_time,
        brakes,
        autopilot,
        radios,
    };
    let mut pw = [0u64; Panel::WORDS];
    for x in &mut pw {
        *x = r.u()?;
    }
    let panel = Panel::from_words(&pw).ok_or(ForkError::Value("panel item"))?;
    let mut ew = [0u64; Electrical::WORDS];
    for x in &mut ew {
        *x = r.u()?;
    }
    let electrical = Electrical::from_words(&ew).ok_or(ForkError::Value("electrical system"))?;
    let mut fw = [0u64; FuelSystem::WORDS];
    for x in &mut fw {
        *x = r.u()?;
    }
    let fuel = FuelSystem::from_words(&fw).ok_or(ForkError::Value("fuel system"))?;
    let status = read_status(&mut r)?;
    let mut wire = [0_i32; COUNT];
    for x in &mut wire {
        *x = i32::try_from(r.u()? as i64).map_err(|_| ForkError::Value("control"))?;
    }
    let controls = Controls::parse(wire).map_err(|_| ForkError::Value("control"))?;
    if r.at != words.len() {
        return Err(ForkError::Length);
    }
    let discrete = Discrete { turbulence, gusts, flaps, engine, loading, systems, panel, electrical, fuel };
    let mass = mass::mass_props(&loading, [stores[c172::FUEL_LEFT], stores[c172::FUEL_RIGHT]]).0;
    Ok((c172::State { body: RigidBody { tick, motion, stores, mass }, discrete, status }, controls))
}

/// Words to bytes and back, little-endian.
pub fn to_bytes(words: &[u64]) -> Vec<u8> {
    words.iter().flat_map(|w| w.to_le_bytes()).collect()
}

pub fn from_bytes(bytes: &[u8]) -> Result<Vec<u64>, ForkError> {
    if !bytes.len().is_multiple_of(8) {
        return Err(ForkError::Length);
    }
    Ok(bytes.chunks_exact(8).map(|c| u64::from_le_bytes([c[0], c[1], c[2], c[3], c[4], c[5], c[6], c[7]])).collect())
}
