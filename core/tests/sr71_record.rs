//! SR-71 invariants: mass conservation with variable mass, determinism, logs and replay, the terrain chain, and
//! the SAS law agreeing with the Tape program bit for bit.
#![allow(clippy::disallowed_methods)] // tests compare, they do not need bit-portability
mod sr71;
use simcore::env::Geodetic;
use simcore::log::{replay, Log, Verdict};
use simcore::num::Angle;
use simcore::session::{Session, Sr71Start};
use simcore::snapshot::Provenance;
use simcore::sr71::controls::{Controls, UnstartTest};
use simcore::sr71::fuel;
use simcore::terrain::{Source, Terrain, Tile};
use simcore::world::Spawn;
use sr71::*;

#[test]
fn fuel_burned_is_the_integrated_fuel_flow() {
    // Mass conservation through the variable-mass integration: what left the tanks equals what the engines burned.
    let veh = vehicle();
    let (env, _) = edwards();
    let s0 = cruising(75_000.0 * 0.3048, 3.0, 100_000.0, 0.9);
    let (mut s, u, _) = sr71::trim(&veh, &env, &s0, simcore::sr71::controls::GearLever::Up).unwrap();
    let start = fuel::total(&simcore::sr71::Sr71::tanks(&s.body.stores));
    let mut burned = 0.0;
    for _ in 0..(60 * HZ) {
        // Trapezoid on the flow at the step's ends: RK4 integrates the same rate to higher order.
        let a = evaluate(&veh, &env, &s, &u);
        s = simcore::sr71::step(&veh, &env, &s, &u, dt()).unwrap();
        let b = evaluate(&veh, &env, &s, &u);
        burned += 0.5 * (a.sides[0].fuel + a.sides[1].fuel + b.sides[0].fuel + b.sides[1].fuel) / HZ as f64;
    }
    let used = start - fuel::total(&simcore::sr71::Sr71::tanks(&s.body.stores));
    println!("60 s at Mach 3: {used:.3} kg left the tanks, {burned:.3} kg burned (difference {:.1e})", (used - burned).abs() / burned);
    assert!((used - burned).abs() / burned < 1e-4);
    // And the mass the kernel integrates is the zero-fuel mass plus the fuel.
    assert!((s.body.mass.mass - (fuel::ZERO_FUEL_LB * fuel::LB + fuel::total(&simcore::sr71::Sr71::tanks(&s.body.stores)))).abs() < 1e-6);
}

fn session(how: Spawn, power: f64) -> Session {
    let (_, anchor) = edwards();
    let start = Sr71Start { fuel: fuel_for_weight(100_000.0), power };
    Session::sr71(Terrain::Level { elevation: 0.0 }, anchor.at, anchor.heading, how, start, HZ, Provenance::Integrated).unwrap()
}

/// Fly an SR-71 through a Session from a list of (tick, wire controls) and write the log text.
fn recorded(how: Spawn, power: f64, rows: &[(u64, [i32; 12])], end: u64) -> String {
    let mut s = session(how, power);
    let (_, anchor) = edwards();
    let spawn = match how {
        Spawn::Parked => format!("spawn parked {} {} 0", anchor.at.lat().degrees(), anchor.at.lon().degrees()),
        Spawn::Airborne { height, speed } => {
            format!("spawn airborne {} {} 0 {height} {speed}", anchor.at.lat().degrees(), anchor.at.lon().degrees())
        }
    };
    let fuel = fuel_for_weight(100_000.0).tanks().map(|x| x.to_string()).join(" ");
    let mut text = format!("simlog 3\ncore test -\nhz {HZ}\nvehicle sr71\nterrain level 0\n{spawn}\nfuel {fuel}\npower {power}\n");
    for (i, (tick, raw)) in rows.iter().enumerate() {
        let until = rows.get(i + 1).map_or(end, |r| r.0);
        s.advance_sr71(&Controls::parse(*raw).unwrap(), until - tick).unwrap();
        text += &format!("row {tick} {}\n", raw.map(|x| x.to_string()).join(" "));
    }
    text + &format!("end {end} {:016x}\n", s.fingerprint())
}

#[test]
fn an_sr71_flight_replays_to_the_same_bits_and_tampering_is_caught() {
    let how = Spawn::airborne(23_000.0, 3.0 * 300.0).unwrap();
    let rows = [
        (0, [80, 0, 0, 0, 720, 720, 0, 0, 0, 0, 0, 1]),
        (1200, [90, 50, -20, 0, 760, 740, 0, 0, 0, 0, 0, 1]),
        (2400, [80, 0, 0, 0, 760, 760, 0, 0, 0, 1, 0, 1]), // a commanded left unstart
        (2500, [80, 0, 0, 0, 760, 760, 0, 0, 0, 0, 0, 1]),
    ];
    let text = recorded(how, 0.72, &rows, 3600);
    let log = Log::parse(&text).unwrap();
    let (ended, verdict) = replay(&log, &[]).unwrap();
    println!("SR-71 replay of {} rows to tick {}: {verdict:?}", log.flight.row_count(), ended.tick);
    assert_eq!(verdict, Verdict::Match);
    let tampered = text.replace("row 1200 90 50", "row 1200 90 51");
    assert!(matches!(replay(&Log::parse(&tampered).unwrap(), &[]).unwrap().1, Verdict::Diverged { .. }));
    // Out of range or missing pieces are refused when parsing, not discovered in flight.
    assert!(Log::parse(&text.replace("vehicle sr71", "vehicle sr72")).is_err());
    assert!(Log::parse(&text.replace("row 0 80 0 0 0 720 720 0 0 0 0 0 1", "row 0 80 0 0 0 720 720 0 0 0 3 0 1")).is_err());
    assert!(Log::parse(&text.replace("simlog 3", "simlog 2")).is_err(), "an SR-71 needs format 3");
    let no_fuel: String = text.lines().filter(|l| !l.starts_with("fuel")).map(|l| l.to_string() + "\n").collect();
    assert!(Log::parse(&no_fuel).is_err());
}

#[test]
fn the_same_inputs_give_the_same_fingerprint_and_the_unstart_is_in_it() {
    let run = |unstart: UnstartTest| {
        let mut s = session(Spawn::airborne(23_000.0, 900.0).unwrap(), 0.72);
        let mut u = Controls::PARKED;
        u.gear = simcore::sr71::controls::GearLever::Up;
        u.power = [lever(0.72), lever(0.72)];
        s.advance_sr71(&u, 120).unwrap();
        u.unstart = unstart;
        s.advance_sr71(&u, 30).unwrap();
        (s.fingerprint(), s.sr71_state().unwrap().discrete.inlets[0])
    };
    let (a, inlet) = run(UnstartTest::Left);
    assert_eq!(a, run(UnstartTest::Left).0);
    assert_ne!(a, run(UnstartTest::None).0);
    assert!(matches!(inlet, simcore::sr71::InletState::Unstarted { .. }));
}

/// A small SIMTILE1 tile: `rows` x `cols` nodes of constant height, `step` degrees apart from (south, west).
fn tile_bytes(south: f64, west: f64, step: f64, height: f64) -> Vec<u8> {
    let (rows, cols, grows, gcols) = (3u32, 3u32, 2u32, 2u32);
    let mut b = Vec::new();
    b.extend_from_slice(b"SIMTILE1");
    b.extend_from_slice(&rows.to_le_bytes());
    b.extend_from_slice(&cols.to_le_bytes());
    for x in [south, west, step, 1.0, height] {
        b.extend_from_slice(&x.to_le_bytes());
    }
    b.extend_from_slice(&grows.to_le_bytes());
    b.extend_from_slice(&gcols.to_le_bytes());
    for _ in 0..grows * gcols {
        b.extend_from_slice(&(-30.0f32).to_le_bytes());
    }
    for _ in 0..rows * cols {
        b.extend_from_slice(&0u16.to_le_bytes());
    }
    let fp = b.iter().fold(0xcbf2_9ce4_8422_2325_u64, |h, x| (h ^ *x as u64).wrapping_mul(0x0000_0100_0000_01b3));
    b.extend_from_slice(&fp.to_le_bytes());
    b
}

#[test]
fn terrain_falls_back_from_tile_to_coarse_tile_to_level() {
    let fine = Tile::parse(&tile_bytes(41.0, -74.0, 0.05, 100.0)).unwrap();
    let coarse = Tile::parse(&tile_bytes(40.0, -75.0, 1.0, 50.0)).unwrap();
    let chain = Terrain::Layered { tiles: vec![fine, coarse], outside: -10.0 };
    let (g, src) = chain.ground_from(41.05, -73.95);
    assert_eq!((g.height, src), (100.0, Source::Tile(0)));
    let (g, src) = chain.ground_from(40.5, -74.5);
    assert_eq!((g.height, src), (50.0, Source::Tile(1)));
    let (g, src) = chain.ground_from(30.0, -100.0);
    assert_eq!((g.height, g.geoid, src), (-10.0, 0.0, Source::Outside));
    // And a session flies over it: a parked aircraft far outside every tile sits on the level ground.
    let at = Geodetic::parse(30.0, -100.0).unwrap();
    let s = Session::sr71(
        chain,
        at,
        Angle::ZERO,
        Spawn::Parked,
        Sr71Start { fuel: fuel_for_weight(80_000.0), power: 0.0 },
        HZ,
        Provenance::Integrated,
    )
    .unwrap();
    let snap = s.snapshot();
    assert!((snap.altitude - (-10.0 + simcore::sr71::REST_HEIGHT)).abs() < 0.01, "c.g. at {}", snap.altitude);
}

// ---- The law against the Tape program's recorded answers ------------------------------------------------------

#[derive(Debug, Clone)]
enum Json {
    Num(f64),
    Bool(bool),
    Str(String),
    Arr(Vec<Json>),
    Obj(Vec<(String, Json)>),
}

impl Json {
    fn get(&self, key: &str) -> &Json {
        match self {
            Json::Obj(fields) => &fields.iter().find(|(k, _)| k == key).unwrap_or_else(|| panic!("no {key}")).1,
            _ => panic!("not an object"),
        }
    }
    fn num(&self) -> f64 {
        match self {
            Json::Num(x) => *x,
            other => panic!("not a number: {other:?}"),
        }
    }
    fn boolean(&self) -> bool {
        matches!(self, Json::Bool(true))
    }
}

fn parse_json(s: &[u8], i: &mut usize) -> Json {
    while s[*i].is_ascii_whitespace() {
        *i += 1;
    }
    match s[*i] {
        b'{' => {
            *i += 1;
            let mut fields = Vec::new();
            loop {
                while s[*i].is_ascii_whitespace() || s[*i] == b',' {
                    *i += 1;
                }
                if s[*i] == b'}' {
                    *i += 1;
                    return Json::Obj(fields);
                }
                let Json::Str(k) = parse_json(s, i) else { panic!("key") };
                while s[*i] != b':' {
                    *i += 1;
                }
                *i += 1;
                fields.push((k, parse_json(s, i)));
            }
        }
        b'[' => {
            *i += 1;
            let mut items = Vec::new();
            loop {
                while s[*i].is_ascii_whitespace() || s[*i] == b',' {
                    *i += 1;
                }
                if s[*i] == b']' {
                    *i += 1;
                    return Json::Arr(items);
                }
                items.push(parse_json(s, i));
            }
        }
        b'"' => {
            let start = *i + 1;
            *i = start;
            while s[*i] != b'"' {
                *i += 1;
            }
            *i += 1;
            Json::Str(String::from_utf8(s[start..*i - 1].to_vec()).unwrap())
        }
        b't' => {
            *i += 4;
            Json::Bool(true)
        }
        b'f' => {
            *i += 5;
            Json::Bool(false)
        }
        _ => {
            let start = *i;
            while *i < s.len() && (s[*i].is_ascii_digit() || b"+-.eE".contains(&s[*i])) {
                *i += 1;
            }
            Json::Num(std::str::from_utf8(&s[start..*i]).unwrap().parse().unwrap())
        }
    }
}

#[test]
fn law_vectors_match_the_tape_program() {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../tape/sr71-law.json");
    let text = std::fs::read(path).expect("tape/sr71-law.json is committed");
    let Json::Arr(items) = parse_json(&text, &mut 0) else { panic!("an array") };
    assert!(items.len() >= 100);
    let memory = |j: &Json| law::Memory {
        q_in: j.get("q_in").num(),
        q_washed: j.get("q_washed").num(),
        q_lagged: j.get("q_lagged").num(),
        pitch_integral: j.get("pitch_integral").num(),
        pitch_ref: j.get("pitch_ref").num(),
        holding: j.get("holding").boolean(),
    };
    let mut same = 0;
    for item in &items {
        let m = item.get("message");
        let mode = match m.get("mode") {
            Json::Str(s) if s == "off" => law::Mode::Off,
            Json::Str(s) if s == "attitude" => law::Mode::Attitude,
            Json::Str(s) if s == "mach_hold" => law::Mode::MachHold,
            Json::Str(s) if s == "climb" => law::Mode::Climb,
            other => panic!("mode {other:?}"),
        };
        let f = law::Flying {
            p: m.get("p").num(),
            q: m.get("q").num(),
            r: m.get("r").num(),
            ay: m.get("ay").num(),
            roll: m.get("roll").num(),
            pitch: m.get("pitch").num(),
            heading: m.get("heading").num(),
            tas: m.get("tas").num(),
            mach: m.get("mach").num(),
            keas: m.get("keas").num(),
            stick_pitch: m.get("stick_pitch").num(),
            stick_roll: m.get("stick_roll").num(),
            pedal: m.get("pedal").num(),
            sas: m.get("sas").boolean(),
            mode,
            heading_hold: m.get("heading_hold").boolean(),
            target_heading: m.get("target_heading").num(),
            target_pitch: m.get("target_pitch").num(),
            target_mach: m.get("target_mach").num(),
            memory: memory(m.get("memory")),
        };
        let a = law::fly(&f);
        let want = item.get("answer");
        let wm = memory(want.get("memory"));
        let ok = a.pitch as f64 == want.get("pitch").num()
            && a.roll as f64 == want.get("roll").num()
            && a.yaw as f64 == want.get("yaw").num()
            && a.memory.q_washed.to_bits() == wm.q_washed.to_bits()
            && a.memory.q_lagged.to_bits() == wm.q_lagged.to_bits()
            && a.memory.pitch_integral.to_bits() == wm.pitch_integral.to_bits()
            && a.memory.pitch_ref.to_bits() == wm.pitch_ref.to_bits();
        same += ok as usize;
    }
    println!("Rust twin of the SAS law against the Tape program: {same} of {} recorded calls identical to the bit", items.len());
    assert_eq!(same, items.len());
}

#[test]
fn an_airborne_start_is_trimmed_and_flies_hands_off_near_one_g() {
    // Mach 3 at 75 000 ft, 100 000 lb, power where the engines are spooled: the start carries the trim it was solved with.
    let speed = 3.0 * sound(75_000.0 * 0.3048);
    let mut s = session(Spawn::airborne(75_000.0 * 0.3048, speed).unwrap(), 0.71);
    let start = s.snapshot();
    let mut u = Controls::PARKED;
    u.gear = simcore::sr71::controls::GearLever::Up;
    u.power = [lever(0.71), lever(0.71)];
    u.trim = axis(start.trim);
    let (mut low, mut high) = (f64::INFINITY, f64::NEG_INFINITY);
    for _ in 0..(10 * HZ / 4) {
        s.advance_sr71(&u, 4).unwrap();
        let n = s.snapshot().sr71.unwrap().load_factor;
        (low, high) = (low.min(n), high.max(n));
    }
    let end = s.snapshot();
    println!(
        "airborne start at Mach 3: trim {:.3}, pitch {:.2} deg; hands off for 10 s the load factor stays {low:.3}..{high:.3} g, pitch then {:.2} deg",
        start.trim,
        start.pitch.degrees(),
        end.pitch.degrees()
    );
    assert!(low > 0.9 && high < 1.1);
}
