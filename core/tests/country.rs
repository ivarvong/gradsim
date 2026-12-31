//! The country's ground in tiles that arrive as they are needed (`simcore::country`): the flight must be the same flight
//! whatever arrives when, and must never be flown over ground that is not there.
#![allow(clippy::disallowed_methods)] // tests compare, they do not need bit-portability
use simcore::controls::Controls;
use simcore::country::{Cell, Country, CountryError};
use simcore::env::Geodetic;
use simcore::log::{replay_over, Log, ReplayError, Verdict};
use simcore::num::Angle;
use simcore::session::{Session, SessionError};
use simcore::sim::{SimError, Status};
use simcore::snapshot::Provenance;
use simcore::terrain::{Terrain, Tile};
use simcore::world::Spawn;

const HZ: u32 = 120;
/// Cells a quarter of a degree wide, their posts 30 seconds apart: 31 a side.
const PER_DEGREE: i32 = 4;
const POSTS: usize = 31;
const GEOID: f32 = -30.0;

fn fnv(bytes: &[u8]) -> u64 {
    bytes.iter().fold(0xcbf2_9ce4_8422_2325, |h, b| (h ^ *b as u64).wrapping_mul(0x0000_0100_0000_01b3))
}
fn sealed(mut body: Vec<u8>) -> Vec<u8> {
    let h = fnv(&body);
    body.extend(h.to_le_bytes());
    body
}
/// Rolling hills, metres above the sea: one function over the whole country, so that neighbours agree on their edge.
fn hills(lat: f64, lon: f64) -> f64 {
    150.0 + 60.0 * (lat * 40.0).sin() + 50.0 * (lon * 35.0).cos()
}
fn tile(cell: Cell, lift: f64) -> Vec<u8> {
    let (south, west) = (cell.row as f64 / PER_DEGREE as f64, cell.column as f64 / PER_DEGREE as f64);
    let step = 1.0 / PER_DEGREE as f64 / (POSTS - 1) as f64;
    let mut b = b"SIMTILE1".to_vec();
    for n in [POSTS as u32, POSTS as u32] {
        b.extend(n.to_le_bytes());
    }
    for x in [south, west, step, 0.1, -500.0] {
        b.extend(x.to_le_bytes());
    }
    for n in [2u32, 2] {
        b.extend(n.to_le_bytes());
    }
    for _ in 0..4 {
        b.extend(GEOID.to_le_bytes());
    }
    for i in 0..POSTS {
        for j in 0..POSTS {
            // The posts' places from whole numbers, so that an edge is the same numbers from either side.
            let at = |c: i16, k: usize| (c as f64 * (POSTS - 1) as f64 + k as f64) / (PER_DEGREE as f64 * (POSTS - 1) as f64);
            let h = hills(at(cell.row, i), at(cell.column, j)) + lift + GEOID as f64;
            b.extend((((h + 500.0) / 0.1).round() as u16).to_le_bytes());
        }
    }
    sealed(b)
}
fn index(tiles: &[(Cell, Vec<u8>)]) -> Vec<u8> {
    let mut b = b"SIMLAND1".to_vec();
    b.extend((PER_DEGREE as u32).to_le_bytes());
    b.extend((tiles.len() as u32).to_le_bytes());
    for x in [20.0f64, -130.0, 10.0] {
        b.extend(x.to_le_bytes());
    }
    for n in [5u32, 8] {
        b.extend(n.to_le_bytes());
    }
    for _ in 0..40 {
        b.extend(GEOID.to_le_bytes());
    }
    for (c, t) in tiles {
        b.extend(c.row.to_le_bytes());
        b.extend(c.column.to_le_bytes());
        b.extend(&t[t.len() - 8..]);
    }
    sealed(b)
}
/// Three rows by four columns of land, with the sea around it.
fn land() -> Vec<(Cell, Vec<u8>)> {
    (163..166).flat_map(|row| (-296..-292).map(move |column| Cell { row, column })).map(|c| (c, tile(c, 0.0))).collect()
}
fn country(all: &[(Cell, Vec<u8>)]) -> Country {
    Country::parse(&index(all)).unwrap()
}

/// Low over the hills eastwards across a cell's edge 170 m ahead, rolling and pitching a little.
const ROWS: [(u64, [i32; 6]); 4] =
    [(0, [0, 12, 0, 0, 700, 0]), (240, [20, 25, 0, 0, 800, 0]), (600, [-20, -8, 0, 0, 700, 0]), (960, [10, 12, 0, 0, 650, 0])];
const END: u64 = 2400;
const AT: (f64, f64, f64) = (41.12, -73.502, 85.0);
fn start(ground: Terrain) -> Result<Session, SessionError> {
    let at = Geodetic::parse(AT.0, AT.1).unwrap();
    Session::new(ground, at, Angle::from_degrees(AT.2), Spawn::airborne(300.0, 52.0).unwrap(), HZ, Provenance::Integrated)
}

/// Fly the rows `chunk` ticks at a time; `arrive` is asked for each cell the flight wants and has not got.
fn fly(s: &mut Session, chunk: u64, mut arrive: impl FnMut(Cell)) -> (u64, u32) {
    let mut waits = 0;
    while s.tick().0 < END {
        let now = s.tick().0;
        let k = ROWS.iter().rposition(|r| r.0 <= now).unwrap();
        let until = ROWS.get(k + 1).map_or(END, |r| r.0).min(now + chunk);
        match s.advance(&Controls::parse_legacy(ROWS[k].1).unwrap(), until - now) {
            Ok(()) => {}
            Err(SimError::GroundWanted { tick, cell }) => {
                assert_eq!(tick, s.tick(), "a refused step leaves the flight where it was");
                waits += 1;
                arrive(cell);
            }
            Err(e) => panic!("{e:?}"),
        }
    }
    let x = s.snapshot();
    println!("ends at {:.4} {:.4}, {:.0} m up, {:?}", x.at.lat().degrees(), x.at.lon().degrees(), x.agl, x.status);
    (s.fingerprint(), waits)
}

#[test]
fn a_flight_is_the_same_flight_whenever_its_ground_arrives() {
    let all = land();
    let load = |c: &Country, cell: Cell| c.load(&all.iter().find(|t| t.0 == cell).unwrap().1).unwrap();
    // Everything there from the start.
    let whole = country(&all);
    for t in &all {
        whole.load(&t.1).unwrap();
    }
    let (want, waits) = fly(&mut start(Terrain::Country(whole)).unwrap(), 4, |_| unreachable!());
    assert_eq!(waits, 0);
    // Only what is asked for, when it is asked for, in steps of one tick and of many.
    for chunk in [1, 7, 400] {
        let c = country(&all);
        let mut s = loop {
            match start(Terrain::Country(c.clone())) {
                Ok(s) => break s,
                Err(SessionError::GroundWanted(cell)) => load(&c, cell),
                Err(e) => panic!("{e:?}"),
            };
        };
        let (got, waits) = fly(&mut s, chunk, |cell| {
            load(&c, cell);
        });
        assert!(
            waits >= 1 && c.loaded() < all.len(),
            "the flight crossed into ground that was not there ({waits} waits, {} tiles)",
            c.loaded()
        );
        assert_eq!(got, want, "{chunk} ticks at a time");
        assert!(s.c172_state().is_some_and(|x| x.status == Status::Flying));
    }
    // And with everything thrown away again and again, as on a phone short of memory.
    let c = country(&all);
    load(&c, c.cell_at(AT.0, AT.1));
    let mut s = start(Terrain::Country(c.clone())).unwrap();
    let mut thrown = 0;
    while s.tick().0 < END {
        let now = s.tick().0;
        let k = ROWS.iter().rposition(|r| r.0 <= now).unwrap();
        let until = ROWS.get(k + 1).map_or(END, |r| r.0).min(now + 60);
        if s.advance(&Controls::parse_legacy(ROWS[k].1).unwrap(), until - now).is_err() {
            for cell in c.wanted() {
                load(&c, cell);
            }
        } else if now.is_multiple_of(600) {
            c.keep_near(0.0, 0.0, 0);
            thrown += 1;
            assert_eq!(c.loaded(), 0);
        }
    }
    assert!(thrown > 3);
    assert_eq!(s.fingerprint(), want);
}

#[test]
fn nothing_is_flown_over_ground_that_is_not_there() {
    let all = land();
    let c = country(&all);
    let here = c.cell_at(AT.0, AT.1);
    assert_eq!(start(Terrain::Country(c.clone())).err(), Some(SessionError::GroundWanted(here)));
    c.load(&all.iter().find(|t| t.0 == here).unwrap().1).unwrap();
    let mut s = start(Terrain::Country(c.clone())).unwrap();
    let u = Controls::parse_legacy(ROWS[0].1).unwrap();
    let next = loop {
        match s.advance(&u, 1) {
            Ok(()) => assert!(s.tick().0 < END, "never reached the edge"),
            Err(SimError::GroundWanted { cell, .. }) => break cell,
            Err(e) => panic!("{e:?}"),
        }
    };
    assert_eq!(next, Cell { row: here.row, column: here.column + 1 });
    // However often it is asked, the flight waits where it is, the same to the bit.
    let (tick, print) = (s.tick(), s.fingerprint());
    for _ in 0..5 {
        assert!(s.advance(&u, 50).is_err());
    }
    assert_eq!((s.tick(), s.fingerprint()), (tick, print));
    assert_eq!(c.wanted(), [next]);
}

#[test]
fn neighbouring_tiles_meet_and_the_sea_lies_at_its_level() {
    let all = land();
    let c = country(&all);
    for t in &all {
        c.load(&t.1).unwrap();
    }
    for k in 0..200 {
        let lat = 40.75 + 0.75 * (k as f64 + 0.5) / 200.0;
        let (w, e) = (c.ground(lat, -73.5 - 1e-10), c.ground(lat, -73.5 + 1e-10));
        assert!((w.height - e.height).abs() < 1e-5, "{lat}: {} against {}", w.height, e.height);
    }
    let sea = c.ground(41.0, -70.0);
    assert_eq!((sea.height, sea.geoid), (GEOID as f64, GEOID as f64));
    assert!(c.wanted().is_empty(), "the sea is not waited for");
}

#[test]
fn only_the_named_tiles_are_taken() {
    let all = land();
    let c = country(&all);
    let (cell, good) = &all[5];
    let mut torn = good.clone();
    torn[2000] ^= 1;
    assert!(matches!(c.load(&torn), Err(CountryError::Tile(_))));
    assert_eq!(c.load(&tile(*cell, 10.0)), Err(CountryError::Unlisted), "a sound tile with other heights");
    assert_eq!(c.load(&tile(Cell { row: 10, column: 10 }, 0.0)), Err(CountryError::Unlisted));
    assert_eq!(c.load(good), Ok(*cell));
    let mut bad = index(&all);
    bad[40] ^= 1;
    assert_eq!(Country::parse(&bad).err(), Some(CountryError::Index));
    // Another country, another root; and a state is refused over other ground (`Terrain::identity`).
    let other = country(&all[1..]);
    assert_ne!(other.root(), c.root());
    assert_ne!(Terrain::Country(other).identity(), Terrain::Country(c).identity());
}

#[test]
fn a_log_names_the_country_and_replays_over_it() {
    let all = land();
    let c = country(&all);
    for t in &all {
        c.load(&t.1).unwrap();
    }
    let mut s = start(Terrain::Country(c.clone())).unwrap();
    let (print, _) = fly(&mut s, 13, |_| unreachable!());
    let mut text = format!(
        "simlog 4\ncore 0.4.0 test\nhz {HZ}\nvehicle c172\nterrain country {:016x}\nspawn airborne {} {} {} 300 52\n",
        c.root(),
        AT.0,
        AT.1,
        AT.2
    );
    for (tick, r) in ROWS {
        let wire = Controls::parse_legacy(r).unwrap().wire().map(|v| v.to_string()).join(" ");
        text += &format!("row {tick} {wire}\n");
    }
    text += &format!("end {END} {print:016x}\n");
    let log = Log::parse(&text).unwrap();
    assert_eq!(replay_over(&log, &[], Some(&c), &mut |_, _| false).unwrap().1, Verdict::Match);
    assert_eq!(replay_over(&log, &[], None, &mut |_, _| false).err(), Some(ReplayError::TerrainNeeded { fingerprint: c.root() }));
    let other = country(&all[1..]);
    assert!(matches!(replay_over(&log, &[], Some(&other), &mut |_, _| false), Err(ReplayError::WrongTerrain { .. })));
    let empty = country(&all);
    let never = replay_over(&log, &[], Some(&empty), &mut |_, _| false);
    assert!(matches!(never, Err(ReplayError::Session(SessionError::GroundWanted(_)))));
    // Read as the flight comes to them, and let go of behind it, the tiles give the same verdict.
    let mut read = Vec::new();
    let lazy = replay_over(&log, &[], Some(&empty), &mut |ground, cell| {
        ground.keep_around(cell, 0);
        read.push(cell);
        all.iter().find(|t| t.0 == cell).is_some_and(|t| ground.load(&t.1).is_ok())
    });
    assert_eq!(lazy.unwrap().1, Verdict::Match);
    assert!(read.len() >= 2 && read.len() <= all.len(), "{read:?}");
}

#[test]
fn land_that_has_not_been_made_is_the_coarse_tiles_ground_and_never_waits() {
    let mut named = land();
    let unmade = named[0].0;
    let bytes = index(&named);
    // The same index with the first tile's fingerprint 0.
    let at = bytes.len() - 8 - 12 * named.len() + 4;
    let mut body = bytes[..bytes.len() - 8].to_vec();
    body[at..at + 8].fill(0);
    let root = fnv(&body);
    body.extend(root.to_le_bytes());
    let bare = Country::parse(&body).unwrap();
    let (lat, lon) = (unmade.row as f64 / 4.0 + 0.1, unmade.column as f64 / 4.0 + 0.1);
    bare.ground(lat, lon);
    assert_eq!(bare.wanted(), [unmade], "with no coarse tile it is ground that is not loaded");
    let coarse = Tile::parse(&named.remove(0).1).unwrap();
    let over = Country::parse(&body).unwrap().with_coarse(coarse.clone());
    assert_eq!(over.ground(lat, lon), coarse.ground(lat, lon));
    assert!(over.wanted().is_empty());
    assert_ne!(over, bare);
    assert_ne!(Terrain::Country(over).identity(), Terrain::Country(bare).identity());
}

#[test]
fn a_tile_alone_and_the_same_tile_in_the_country_are_the_same_ground() {
    let (cell, bytes) = &land()[4];
    let alone = Tile::parse(bytes).unwrap();
    let c = country(&land());
    c.load(bytes).unwrap();
    for k in 1..500 {
        let (y, x) = ((k * 37 % 500) as f64 / 2000.0, (k * 91 % 500) as f64 / 2000.0);
        let (lat, lon) = (cell.row as f64 / 4.0 + y, cell.column as f64 / 4.0 + x);
        assert_eq!(alone.ground(lat, lon), c.ground(lat, lon));
    }
}

/// A flight far from home needs nothing of the ground it began on: not to step, and not to say where it is. (The snapshot's
/// north and east are from the start; asking for the geoid there held up every flight that had let go of its first tile.)
#[test]
fn the_ground_a_flight_began_on_can_be_let_go() {
    let all = land();
    let c = country(&all);
    for (_, t) in &all {
        c.load(t).unwrap();
    }
    let mut s = start(Terrain::Country(c.clone())).unwrap();
    // Straight on, both wings past the edge.
    let on = Controls::parse_legacy([0, 12, 0, 0, 700, 0]).unwrap();
    s.advance(&on, 600).unwrap();
    assert!(s.snapshot().at.lon().degrees() > -73.4997, "past the edge: {}", s.snapshot().at.lon().degrees());
    let before = s.snapshot();
    // The start's column of tiles goes; the flight is in the next.
    c.keep_around(Cell { row: 164, column: -293 }, 1);
    assert!(c.loaded() < all.len());
    let after = s.snapshot();
    assert_eq!((before.north, before.east, before.agl), (after.north, after.east, after.agl));
    assert_eq!(c.wanted(), [], "looking asks for nothing");
    s.advance(&on, 120).unwrap();
    s.snapshot();
    assert_eq!(c.wanted(), []);
}

/// Nor of the ground it last touched: a landing is told from its own record, however far behind it lies.
#[test]
fn the_ground_of_the_last_touchdown_can_be_let_go() {
    let all = land();
    let c = country(&all);
    for (_, t) in &all {
        c.load(t).unwrap();
    }
    // Down a hundred metres short of a cell's edge, and rolling on over it.
    let at = Geodetic::parse(41.12, -73.5015).unwrap();
    let ground = Terrain::Country(c.clone());
    let mut s =
        Session::new(ground, at, Angle::from_degrees(85.0), Spawn::airborne(2.0, 30.0).unwrap(), HZ, Provenance::Integrated).unwrap();
    let on = Controls::parse_legacy([0, 60, 0, 0, 500, 0]).unwrap();
    while s.snapshot().at.lon().degrees() < -73.4998 && s.tick().0 < 3000 {
        s.advance(&on, 20).unwrap();
    }
    let told = s.snapshot();
    let landing = told.touchdown.expect("it touched the ground");
    assert!(told.at.lon().degrees() > -73.4999 && landing.along < 100.0, "{} {}", told.at.lon().degrees(), landing.along);
    c.keep_around(Cell { row: 164, column: -293 }, 1);
    let again = s.snapshot();
    let same = again.touchdown.unwrap();
    assert_eq!((landing.along, landing.sink_rate, landing.pitch, told.agl), (same.along, same.sink_rate, same.pitch, again.agl));
    assert_eq!(c.wanted(), [], "telling of it asks for nothing");
}
