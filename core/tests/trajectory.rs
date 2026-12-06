//! Trajectories: flights flown by a seeded pilot and written out as rows; logs exported as rows.
#![allow(clippy::disallowed_methods)] // tests compare, they do not need bit-portability
mod common;
use common::*;
use simcore::controls::Controls;
use simcore::log::{replay, Log, Verdict};
use simcore::session::{Kind, Session};
use simcore::sim::Status;
use simcore::snapshot::{Provenance, WIRE};
use simcore::terrain::Terrain;
use simcore::trajectory::{
    self, columns, columns_with, episode_seed, export, export_with, fly, fly_with, randomize, streams, Dataset, Ended, EpisodeRecord,
    Feedback, FlyError, Linearization, Options, Policy, Setup, Source,
};
use simcore::world::Spawn;

fn column(kind: Kind, name: &str) -> usize {
    columns(kind).iter().position(|c| c.name == name).unwrap_or_else(|| panic!("no column {name}"))
}

/// Episode `index` of a batch from `base`, as `simrun fly --randomize` flies it.
fn flown(kind: Kind, base: u64, index: u64, policy: Policy, ticks: u64) -> (Setup, trajectory::Episode) {
    let (world, pilot) = streams(episode_seed(base, index));
    let setup = randomize(&Setup::default_for(kind), world);
    let episode = fly(&setup, policy, pilot, ticks, 4, 4, "test").unwrap();
    (setup, episode)
}

/// The same seed gives the same bytes: the table, the log and the manifest. Another seed gives another flight.
#[test]
fn the_same_seed_gives_the_same_bytes() {
    for kind in Kind::ALL {
        let (setup, a) = flown(kind, 7, 3, Policy::Random, 1800);
        let (again, b) = flown(kind, 7, 3, Policy::Random, 1800);
        assert_eq!(setup, again);
        assert_eq!(a.bytes(), b.bytes(), "{}: the trajectory's bytes", kind.name());
        assert_eq!(a.log, b.log);
        assert_eq!(a.fingerprint, b.fingerprint);
        let manifest = |e: &trajectory::Episode| {
            let source = Source::Policy { policy: Policy::Random, seed: 7, ticks: 1800, control_stride: 4, randomized: true };
            let record = EpisodeRecord::of(3, Some(episode_seed(7, 3)), 0, &setup, e, None);
            let (terrain, episodes) = (setup.terrain_ref(), [record]);
            trajectory::manifest(&Dataset {
                kind,
                terrain,
                source,
                stride: 4,
                hz: setup.hz,
                build: "test",
                file: "t.f64",
                episodes: &episodes,
                linearization: None,
            })
        };
        assert_eq!(manifest(&a), manifest(&b));
        let (other_setup, c) = flown(kind, 8, 3, Policy::Random, 1800);
        assert_ne!(setup, other_setup, "another base seed draws another start");
        assert_ne!(a.fingerprint, c.fingerprint);
        // The same start with another pilot seed is another flight too.
        let d = fly(&setup, Policy::Random, 12345, 1800, 4, 4, "test").unwrap();
        assert_ne!(a.fingerprint, d.fingerprint);
        println!(
            "{}: seed 7 episode 3 twice: {} rows x {} columns, {} bytes, fingerprint {:016x} both times; seed 8: {:016x}",
            kind.name(),
            a.rows(),
            a.cols,
            a.bytes().len(),
            a.fingerprint,
            c.fingerprint
        );
        assert_eq!(a.rows(), 1800 / 4 + 1);
        assert_eq!(a.ended, Ended::Completed);
    }
}

/// An episode's own log is a flight log: the existing replay re-flies it to the fingerprint the episode sealed,
/// and exporting that log gives back the same table.
#[test]
fn a_flown_episode_replays_from_its_log_and_exports_to_the_same_rows() {
    for kind in Kind::ALL {
        let (_, e) = flown(kind, 21, 0, Policy::Random, 1200);
        let log = Log::parse(&e.log).unwrap_or_else(|err| panic!("{}: {err:?}\n{}", kind.name(), e.log));
        let (ended, verdict) = replay(&log, &[]).unwrap();
        assert_eq!(verdict, Verdict::Match, "{}", kind.name());
        assert_eq!((ended.tick, ended.fingerprint), (e.end_tick, e.fingerprint));
        let (again, verdict) = export(&log, &[], 4, "test").unwrap();
        assert_eq!(verdict, Verdict::Match);
        // The exported rows differ from the flown ones only in the provenance column (replayed, not integrated).
        let provenance = column(kind, "obs.provenance");
        assert_eq!(again.rows(), e.rows());
        for (i, (x, y)) in e.data.iter().zip(&again.data).enumerate() {
            if i % e.cols == provenance {
                assert_eq!((*x, *y), (Provenance::Integrated.code() as f64, Provenance::Replayed.code() as f64));
            } else {
                assert_eq!(x.to_bits(), y.to_bits(), "{} row {} column {}", kind.name(), i / e.cols, columns(kind)[i % e.cols].name);
            }
        }
        println!(
            "{}: {} log rows, replay {verdict:?} at tick {} fingerprint {:016x}",
            kind.name(),
            log.flight.row_count(),
            ended.tick,
            ended.fingerprint
        );
    }
}

/// A log recorded elsewhere (here: a scripted flight in wind, gusts and turbulence through a `Session`, as
/// `record.rs` writes them) exports to rows whose last one carries the fingerprint the log sealed.
#[test]
fn a_trajectory_exported_from_a_log_reproduces_the_logs_sealed_fingerprint() {
    use simcore::c172::scenario::Scenario;
    let (_, anchor) = kffa();
    let scenario_text = "wind surface 250 15\nwind 3000 270 25\ngusts 25 11\nturbulence 42 moderate\nday 1003 12";
    let scenario = Scenario::parse(scenario_text).unwrap();
    let how = Spawn::airborne(300.0, 70.0 * KT).unwrap();
    let mut session =
        Session::c172(Terrain::Level { elevation: 3.54 }, anchor.at, anchor.heading, how, &scenario, HZ, Provenance::Integrated).unwrap();
    let rows = [
        (0u64, [0, 0, 0, 100, 600, 0, 0, 0, 1000, 0, 3, 2, 2992]),
        (1210, [60, 150, 40, 100, 800, 0, 0, 1, 1000, 0, 3, 2, 2992]),
        (2407, [-40, -200, -30, 100, 500, 0, 0, 1, 900, 1000, 3, 1, 3010]),
    ];
    let end = 3600u64;
    let mut text = format!(
        "simlog 4\ncore 0.4.0 test\nhz 120\nvehicle c172\nterrain level 3.54\nspawn airborne 36.013615 -75.6728776 15 300 {}\n",
        70.0 * KT
    );
    for l in scenario_text.lines() {
        text += &format!("scenario {l}\n");
    }
    for (i, (tick, wire)) in rows.iter().enumerate() {
        let until = rows.get(i + 1).map_or(end, |r| r.0);
        session.advance(&Controls::parse(*wire).unwrap(), until - tick).unwrap();
        text += &format!("row {tick} {}\n", wire.map(|x| x.to_string()).join(" "));
    }
    let sealed = session.fingerprint();
    text += &format!("end {end} {sealed:016x}\n");
    let log = Log::parse(&text).unwrap();

    for stride in [1u64, 4, 7, 120] {
        let (e, verdict) = export(&log, &[], stride, "test").unwrap();
        assert_eq!(verdict, Verdict::Match, "stride {stride}");
        assert_eq!((e.end_tick, e.fingerprint), (end, sealed), "stride {stride}: the export ends where the log sealed");
        assert_eq!(e.rows() as u64, end / stride + 1);
        let (tick, hi, lo) =
            (column(Kind::C172, "tick"), column(Kind::C172, "obs.fingerprint_hi"), column(Kind::C172, "obs.fingerprint_lo"));
        let last = &e.data[e.data.len() - e.cols..];
        if end.is_multiple_of(stride) {
            assert_eq!(last[tick], end as f64);
            assert_eq!(((last[hi] as u64) << 32) | last[lo] as u64, sealed, "stride {stride}: the last row's fingerprint");
        }
        // Every row's action is the log's controls in force at its tick, and its state is the session's.
        let first_action = column(Kind::C172, "action.pitch");
        for row in e.data.chunks(e.cols) {
            let t = row[tick] as u64;
            let (_, wire) = rows.iter().rev().find(|(from, _)| *from <= t).unwrap();
            assert_eq!(&row[first_action..], wire.map(|x| x as f64).as_slice(), "tick {t}");
        }
        println!(
            "export at stride {stride}: {} rows, end tick {} fingerprint {:016x} = sealed {sealed:016x}",
            e.rows(),
            e.end_tick,
            e.fingerprint
        );
    }
    // A tampered log still exports, and says it diverged.
    let tampered = Log::parse(&text.replace("row 1210 60 150", "row 1210 61 150")).unwrap();
    assert!(matches!(export(&tampered, &[], 4, "test").unwrap().1, Verdict::Diverged { .. }));
}

/// Every column has a name of its own and a unit; the observation columns are the snapshot's wire, in order.
#[test]
fn every_column_is_named_and_has_a_unit() {
    for kind in Kind::ALL {
        let cols = columns(kind);
        let stores = match kind {
            Kind::C172 => simcore::c172::STORES,
            Kind::Sr71 => simcore::sr71::STORES,
        };
        assert_eq!(cols.len(), 1 + 14 + stores + WIRE.len() + kind.controls().len());
        for (i, c) in cols.iter().enumerate() {
            assert!(!c.unit.is_empty(), "{} has no unit", c.name);
            assert!(cols.iter().skip(i + 1).all(|d| d.name != c.name), "{} twice", c.name);
        }
        let first_obs = column(kind, "obs.tick");
        for (i, (name, _)) in WIRE.iter().enumerate() {
            assert_eq!(cols[first_obs + i].name, format!("obs.{name}"));
        }
        println!(
            "{}: {} columns ({} state, {} observation, {} action)",
            kind.name(),
            cols.len(),
            14 + stores,
            WIRE.len(),
            kind.controls().len()
        );
    }
}

/// The seeded pilots keep the aircraft flying and the data varied: randomized starts and scenarios, the hold law
/// near its targets, the random pilot moving every axis without leaving the envelope.
#[test]
fn the_pilots_keep_flying_and_the_random_one_explores() {
    let stat = |e: &trajectory::Episode, name: &str| {
        let i = column(e.kind, name);
        let xs: Vec<f64> = e.data.chunks(e.cols).map(|r| r[i]).collect();
        let mean = xs.iter().sum::<f64>() / xs.len() as f64;
        let var = xs.iter().map(|x| (x - mean) * (x - mean)).sum::<f64>() / xs.len() as f64;
        (xs.iter().cloned().fold(f64::INFINITY, f64::min), xs.iter().cloned().fold(f64::NEG_INFINITY, f64::max), var.sqrt())
    };
    // The C172: eight randomized one-minute episodes (wind, gusts, turbulence, loading, day).
    let mut scenarios = std::collections::BTreeSet::new();
    for index in 0..8 {
        let (setup, e) = flown(Kind::C172, 2026, index, Policy::Random, 7200);
        scenarios.insert(setup.scenario.join("; "));
        let (roll, pitch, ias, agl) =
            (stat(&e, "obs.roll"), stat(&e, "obs.pitch"), stat(&e, "obs.indicated_airspeed"), stat(&e, "obs.agl"));
        println!(
            "c172 random {index}: {:?}, roll {:.0}..{:.0} deg (sd {:.1}), pitch {:.0}..{:.0} deg, IAS {:.0}..{:.0} kt, AGL {:.0}..{:.0} m; {}",
            e.ended,
            roll.0.to_degrees(),
            roll.1.to_degrees(),
            roll.2.to_degrees(),
            pitch.0.to_degrees(),
            pitch.1.to_degrees(),
            ias.0 / KT,
            ias.1 / KT,
            agl.0,
            agl.1,
            setup.scenario.join("; ")
        );
        assert_eq!((e.ended, e.status), (Ended::Completed, Status::Flying), "episode {index}");
        assert!(roll.2 > 3.0_f64.to_radians(), "episode {index}: the bank should wander, sd {:.2} deg", roll.2.to_degrees());
        assert!(roll.0 > -75.0_f64.to_radians() && roll.1 < 75.0_f64.to_radians(), "episode {index}: bank {roll:?}");
        assert!(
            ias.0 > 40.0 * KT && ias.1 < 158.0 * KT,
            "episode {index}: between the stall and Vne, {:.0}..{:.0} kt",
            ias.0 / KT,
            ias.1 / KT
        );
        assert!(agl.0 > 50.0, "episode {index}: {:.0} m above the ground", agl.0);
        assert!(stat(&e, "action.pitch").2 > 10.0 && stat(&e, "action.roll").2 > 10.0 && stat(&e, "action.throttle").2 > 10.0);
    }
    assert_eq!(scenarios.len(), 8, "eight episodes, eight scenarios");
    // The hold law on a calm standard day: two minutes within 30 m and 5 kt of where it started.
    let calm = Setup::default_for(Kind::C172);
    let e = fly(&calm, Policy::Hold, 0, 14_400, 12, 4, "test").unwrap();
    let (alt, ias) = (stat(&e, "obs.altitude_msl"), stat(&e, "obs.indicated_airspeed"));
    let settled: Vec<&[f64]> = e.data.chunks(e.cols).skip(e.rows() / 2).collect();
    let (i_alt, i_ias) = (column(Kind::C172, "obs.altitude_msl"), column(Kind::C172, "obs.indicated_airspeed"));
    let (alt0, ias0) = (e.data[i_alt], e.data[i_ias]);
    println!(
        "c172 hold: altitude {:.0}..{:.0} m from {alt0:.0}, IAS {:.0}..{:.0} kt from {:.0}",
        alt.0,
        alt.1,
        ias.0 / KT,
        ias.1 / KT,
        ias0 / KT
    );
    assert_eq!(e.ended, Ended::Completed);
    assert!(settled.iter().all(|r| (r[i_alt] - alt0).abs() < 30.0 && (r[i_ias] - ias0).abs() < 5.0 * KT));
    // The SR-71 about its Mach 3.2 cruise: four randomized one-minute episodes, no unstart-and-overstress ending.
    for index in 0..4 {
        let (setup, e) = flown(Kind::Sr71, 71, index, Policy::Random, 7200);
        let (mach, roll, g) = (stat(&e, "obs.mach"), stat(&e, "obs.roll"), stat(&e, "obs.load_factor"));
        println!(
            "sr71 random {index}: {:?}, Mach {:.2}..{:.2}, roll {:.1}..{:.1} deg, load factor {:.2}..{:.2} g, start {:?} heading {}",
            e.ended,
            mach.0,
            mach.1,
            roll.0.to_degrees(),
            roll.1.to_degrees(),
            g.0,
            g.1,
            setup.spawn,
            setup.heading
        );
        assert_eq!((e.ended, e.status), (Ended::Completed, Status::Flying), "episode {index}");
        assert!(mach.0 > 2.7 && mach.1 < 3.35 && g.1 < 1.5 && roll.2 > 0.2_f64.to_radians());
    }
}

/// Format 2: a scenario's `trim` starts the episode steady and the manifest says how it went; `--linearize` adds a
/// linear model to every row whose prediction of the next tick is the next row; a log exports with the same model;
/// a feedback law with no gain holds the trimmed controls.
#[test]
fn a_trimmed_episode_carries_its_linear_model_and_flies_under_feedback() {
    use simcore::c172::linear;
    let setup = Setup { scenario: vec!["trim level".to_string()], ..Setup::default_for(Kind::C172) };
    let step = Options { linearization: Some(Linearization::Step), feedback: None };
    let e = fly_with(&setup, Policy::Hold, 0, 240, 1, 4, "test", &step).unwrap();
    let cols = columns_with(Kind::C172, step.linearization);
    let (n, m) = (linear::N, linear::M);
    assert_eq!(cols.len(), columns(Kind::C172).len() + 2 * n + n * n + n * m);
    assert_eq!((e.cols, e.rows()), (cols.len(), 241));
    for (i, c) in cols.iter().enumerate() {
        assert!(!c.unit.is_empty() && cols.iter().skip(i + 1).all(|d| d.name != c.name), "{}", c.name);
    }
    let at = |name: &str| cols.iter().position(|c| c.name == name).unwrap_or_else(|| panic!("no column {name}"));
    let (z, f, a) = (at("lin.z.u"), at("lin.f.u"), at("lin.A.u.u"));
    assert_eq!((f - z, a - f, at("lin.B.u.pitch") - a, cols.len() - at("lin.B.u.pitch")), (n, n, n * n, n * m));
    // The step model's f is the state one tick on: the next row's point (north and east restart at every row).
    let rows: Vec<&[f64]> = e.data.chunks(e.cols).collect();
    let mut worst = 0.0_f64;
    for pair in rows.windows(2) {
        assert!(pair[0][z..].iter().all(|x| x.is_finite()));
        assert_eq!((pair[0][z + linear::NORTH], pair[0][z + linear::EAST]), (0.0, 0.0));
        for i in (0..n).filter(|i| *i != linear::NORTH && *i != linear::EAST) {
            worst = worst.max((pair[0][f + i] - pair[1][z + i]).abs() / linear::STEPS[i]);
        }
    }
    println!("FORMAT 2 | step model: lin.f against the next row's lin.z over 240 ticks, worst difference {worst:.2e} of a difference step");
    assert!(worst < 1e-6, "{worst}");
    // The trim is in the episode and in the manifest, with the model's description.
    let trim = e.trim.expect("the scenario asked for a trim").expect("level flight at 50 m/s trims");
    let record = EpisodeRecord::of(0, Some(0), 0, &setup, &e, None);
    let manifest = |linearization| {
        let source = Source::Policy { policy: Policy::Hold, seed: 0, ticks: 240, control_stride: 4, randomized: false };
        trajectory::manifest(&Dataset {
            kind: Kind::C172,
            terrain: setup.terrain_ref(),
            source,
            stride: 1,
            hz: setup.hz,
            build: "test",
            file: "t.f64",
            episodes: core::slice::from_ref(&record),
            linearization,
        })
    };
    let with = manifest(step.linearization);
    assert!(with.starts_with("{\"format\":\"gradsim-trajectory-2\""));
    assert!(with.contains("\"linearization\":{\"kind\":\"step\"") && with.contains("\"trim\":{\"trimmed\":true,\"condition\":"));
    assert!(with.contains(&format!("\"cols\":{}", cols.len())));
    assert!(manifest(None).contains("\"linearization\":null"));
    // Exported from its own log, the rows carry the same model (the provenance column aside).
    let log = Log::parse(&e.log).unwrap();
    let (again, verdict) = export_with(&log, &[], 1, "test", &step).unwrap();
    assert_eq!(verdict, Verdict::Match);
    let provenance = column(Kind::C172, "obs.provenance");
    assert!(e.data.iter().zip(&again.data).enumerate().all(|(i, (x, y))| i % e.cols == provenance || x.to_bits() == y.to_bits()));
    // The rates model has the same columns; its f is dz/dt, near zero in trim but for north and east.
    let rates = Options { linearization: Some(Linearization::Rates), feedback: None };
    let r = fly_with(&setup, Policy::Hold, 0, 0, 1, 4, "test", &rates).unwrap();
    assert_eq!(r.cols, e.cols);
    let rate = |i: usize| r.data[f + i].abs();
    let steady = (0..linear::SPEED).filter(|i| *i != linear::NORTH && *i != linear::EAST).map(rate).fold(0.0, f64::max);
    println!(
        "FORMAT 2 | rates model at the trimmed start (wire-rounded controls): largest |dz/dt| of the airframe besides north and east {steady:.2e}, crankshaft {:.2e} rad/s2",
        rate(linear::SPEED)
    );
    // The bound is what the wire's 0.001 control steps leave: 1.1e-2 with the propeller of `tests/propeller.rs`.
    assert!(steady < 2e-2 && rate(linear::SPEED) < 0.5, "{steady} {}", rate(linear::SPEED));
    // A feedback law with no gain holds u0: with the trimmed wire's controls it is the hands-off flight.
    let held = trim.controls.wire();
    let mut gains = vec![0.0; n * m + n];
    gains.extend([0usize, 1, 2, 4].map(|slot| held[slot] as f64 / 1000.0));
    let bytes: Vec<u8> = gains.iter().flat_map(|x| x.to_le_bytes()).collect();
    let law = Feedback::parse(&bytes).unwrap();
    assert_eq!(bytes.len(), Feedback::LEN * 8);
    assert!(Feedback::parse(&bytes[8..]).is_none());
    let flown = fly_with(&setup, Policy::Feedback, 0, 3600, 12, 4, "test", &Options { linearization: None, feedback: Some(&law) }).unwrap();
    assert_eq!((flown.ended, Log::parse(&flown.log).unwrap().flight.row_count()), (Ended::Completed, 1));
    let alt = column(Kind::C172, "obs.altitude_msl");
    let drift = flown.data.chunks(flown.cols).map(|row| (row[alt] - flown.data[alt]).abs()).fold(0.0, f64::max);
    println!("FORMAT 2 | feedback with zero gain about the trim: 30 s, altitude within {drift:.2} m, controls {held:?}");
    assert!(drift < 5.0, "{drift}");
    // What is refused: the law without its gains, and either addition on the SR-71.
    assert_eq!(fly_with(&setup, Policy::Feedback, 0, 10, 1, 1, "test", &Options::default()).unwrap_err(), FlyError::Gains);
    assert_eq!(fly_with(&Setup::default_for(Kind::Sr71), Policy::Hold, 0, 10, 1, 1, "test", &step).unwrap_err(), FlyError::C172Only);
}
