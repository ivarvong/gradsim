//! Fly flights with no human and no browser, and write them out as trajectory datasets (`simcore::trajectory`).
//!
//! ```text
//! simrun fly    [--vehicle c172|sr71] [--policy hold|random|feedback] [--gains FILE] [--linearize rates|step]
//!               [--seed N] [--episodes N] [--ticks N] [--stride N] [--control-stride N] [--randomize] [--height M]
//!               [--speed MPS] [--mach M] [--heading DEG] [--parked] [--fuel KG] [--scenario "directive; directive"]
//!               [--scenario-file PATH] [--at LAT,LON] [--level M] [--tile PATH]... [--outside M] [--threads N]
//!               [--no-logs] [--build ID] [--out DIR]
//! simrun export <log.simlog> [--tile PATH]... [--stride N] [--linearize rates|step] [--build ID] --out DIR
//! simrun bench  [the start and scenario options of fly] [--ticks N]
//! ```
//! `fly` writes `DIR/trajectories.f64` (rows of little-endian doubles), `DIR/manifest.json` (columns, units, frames,
//! build, terrain, seeds, fingerprints) and `DIR/logs/ep-NNNNNN.simlog` (each episode as a log `replay` accepts).
//! `export` does the same for one recorded log and exits 1 if the replay does not reach the log's fingerprint.
//! `bench` times the step alone under the hold pilot. `--linearize` appends a linear model of the C172 to every row
//! and `--policy feedback --gains FILE` flies it by a linear state-feedback law (`trajectory::Feedback`); a scenario's
//! `trim` directive starts an airborne C172 in steady flight. docs/trajectories.md has the format.
use simcore::log::{Log, Verdict};
use simcore::session::Kind;
use simcore::terrain::{Terrain, Tile};
use simcore::trajectory::{self, Dataset, Episode, EpisodeRecord, Feedback, Linearization, Options, Policy, Setup, Source};
use simcore::world::Spawn;
use std::collections::BTreeMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc;
use std::time::Instant;

const USAGE: &str = "usage: simrun fly|export|bench ... (see core/src/bin/simrun.rs or docs/trajectories.md)";
const DATA_FILE: &str = "trajectories.f64";
/// Degrees in a radian, for the summary lines.
const DEG: f64 = 180.0 / std::f64::consts::PI;

/// Command-line options: flags with a value, flags without, and positional words.
struct Args {
    values: Vec<(String, String)>,
    flags: Vec<String>,
    words: Vec<String>,
}

const SWITCHES: [&str; 3] = ["--randomize", "--parked", "--no-logs"];

impl Args {
    fn parse(raw: impl Iterator<Item = String>) -> Result<Args, String> {
        let mut out = Args { values: Vec::new(), flags: Vec::new(), words: Vec::new() };
        let mut raw = raw.peekable();
        while let Some(a) = raw.next() {
            if SWITCHES.contains(&a.as_str()) {
                out.flags.push(a);
            } else if a.starts_with("--") {
                let value = raw.next().ok_or(format!("{a} needs a value"))?;
                out.values.push((a, value));
            } else {
                out.words.push(a);
            }
        }
        Ok(out)
    }
    fn get(&self, name: &str) -> Option<&str> {
        self.values.iter().rev().find(|(k, _)| k == name).map(|(_, v)| v.as_str())
    }
    fn all(&self, name: &str) -> Vec<&str> {
        self.values.iter().filter(|(k, _)| k == name).map(|(_, v)| v.as_str()).collect()
    }
    fn has(&self, name: &str) -> bool {
        self.flags.iter().any(|f| f == name)
    }
    fn number<T: std::str::FromStr>(&self, name: &str, default: T) -> Result<T, String> {
        match self.get(name) {
            None => Ok(default),
            Some(v) => v.parse().map_err(|_| format!("{name} {v}: not a number")),
        }
    }
    fn known(&self, allowed: &[&str]) -> Result<(), String> {
        match self.values.iter().map(|(k, _)| k).chain(&self.flags).find(|k| !allowed.contains(&k.as_str())) {
            Some(k) => Err(format!("unknown option {k}\n{USAGE}")),
            None => Ok(()),
        }
    }
}

/// `--linearize rates|step`: the linear model every row carries, if any.
fn linearization(args: &Args) -> Result<Option<Linearization>, String> {
    match args.get("--linearize") {
        None => Ok(None),
        Some(name) => Linearization::parse(name).map(Some).ok_or("--linearize must be rates or step".to_string()),
    }
}

fn tiles(args: &Args) -> Result<Vec<Tile>, String> {
    args.all("--tile")
        .into_iter()
        .map(|p| {
            let bytes = std::fs::read(p).map_err(|e| format!("cannot read {p}: {e}"))?;
            Tile::parse(&bytes).map_err(|e| format!("{p} is not a valid terrain tile: {e:?}"))
        })
        .collect()
}

/// The exact build: FNV-1a (64-bit) of this executable, as the page names a build by a hash of its WebAssembly.
fn build_id(args: &Args) -> String {
    if let Some(id) = args.get("--build") {
        return id.to_string();
    }
    let bytes = std::env::current_exe().and_then(std::fs::read).unwrap_or_default();
    let hash = bytes.iter().fold(0xcbf2_9ce4_8422_2325_u64, |h, b| (h ^ *b as u64).wrapping_mul(0x0000_0100_0000_01b3));
    format!("native-{}-{}-{hash:016x}", std::env::consts::ARCH, std::env::consts::OS)
}

const START_OPTIONS: [&str; 16] = [
    "--vehicle",
    "--height",
    "--speed",
    "--mach",
    "--heading",
    "--parked",
    "--fuel",
    "--scenario",
    "--scenario-file",
    "--at",
    "--level",
    "--tile",
    "--outside",
    "--ticks",
    "--build",
    "--randomize",
];

/// The start and scenario the options describe.
fn setup(args: &Args) -> Result<Setup, String> {
    let kind = Kind::parse(args.get("--vehicle").unwrap_or("c172")).ok_or("--vehicle must be c172 or sr71")?;
    let mut s = Setup::default_for(kind);
    if let Some(at) = args.get("--at") {
        let (lat, lon) = at.split_once(',').ok_or("--at LAT,LON")?;
        s.lat = lat.trim().parse().map_err(|_| "--at LAT,LON")?;
        s.lon = lon.trim().parse().map_err(|_| "--at LAT,LON")?;
    }
    let mut tiles = tiles(args)?;
    s.terrain = match (tiles.len(), args.get("--outside")) {
        (0, _) => Terrain::Level { elevation: args.number("--level", trajectory::DEFAULT_PLACE.2)? },
        (1, None) => Terrain::Tile(tiles.remove(0)),
        (_, outside) => Terrain::Layered { tiles, outside: outside.unwrap_or("0").parse().map_err(|_| "--outside M")? },
    };
    s.heading = args.number("--heading", s.heading)?;
    if let Spawn::Airborne { height, speed } = s.spawn {
        let height = args.number("--height", height)?;
        let speed = match args.get("--mach") {
            Some(m) => m.parse::<f64>().map_err(|_| "--mach M")? * trajectory::sound(height),
            None if kind == Kind::Sr71 && args.get("--speed").is_none() => speed / trajectory::sound(23_700.0) * trajectory::sound(height),
            None => args.number("--speed", speed)?,
        };
        s.spawn = Spawn::airborne(height, speed).map_err(|_| "--height and --speed must be positive")?;
    }
    if args.has("--parked") {
        s.spawn = Spawn::Parked;
    }
    if let Some(kg) = args.get("--fuel") {
        let kg: f64 = kg.parse().map_err(|_| "--fuel KG")?;
        s.fuel = simcore::sr71::FuelLoad::proportional(kg).map_err(|_| "--fuel KG out of range")?.tanks();
    }
    let mut lines: Vec<String> = Vec::new();
    if let Some(path) = args.get("--scenario-file") {
        let text = std::fs::read_to_string(path).map_err(|e| format!("cannot read {path}: {e}"))?;
        lines.extend(text.lines().map(str::to_string));
    }
    if let Some(text) = args.get("--scenario") {
        lines.extend(text.split(';').map(str::to_string));
    }
    // The scenario's own parser canonicalises the directives (comments and blanks dropped).
    s.scenario = simcore::c172::scenario::Scenario::parse(&lines.join("\n"))
        .map_err(|e| format!("scenario line {}: expected {}", e.line, e.expected))?
        .text;
    Ok(s)
}

struct Flown {
    index: u64,
    seed: u64,
    setup: Setup,
    episode: Episode,
    /// Seconds this episode took on its thread.
    busy: f64,
}

fn write_dataset(dir: &Path, manifest: &str) -> Result<(), String> {
    std::fs::write(dir.join("manifest.json"), manifest).map_err(|e| format!("cannot write the manifest: {e}"))
}

fn fly(args: &Args) -> Result<bool, String> {
    let mut allowed = START_OPTIONS.to_vec();
    allowed.extend([
        "--policy",
        "--gains",
        "--linearize",
        "--seed",
        "--episodes",
        "--stride",
        "--control-stride",
        "--threads",
        "--no-logs",
        "--out",
    ]);
    args.known(&allowed)?;
    let base = setup(args)?;
    let policy = Policy::parse(args.get("--policy").unwrap_or("random")).ok_or("--policy must be hold, random or feedback")?;
    let linearization = linearization(args)?;
    let gains = match (policy, args.get("--gains")) {
        (Policy::Feedback, None) => return Err("--policy feedback needs --gains FILE".to_string()),
        (Policy::Feedback, Some(path)) => {
            let bytes = std::fs::read(path).map_err(|e| format!("cannot read {path}: {e}"))?;
            let law = Feedback::parse(&bytes)
                .ok_or(format!("{path} is not a gains file: {} finite little-endian doubles (K 4 x 13, z0, u0)", Feedback::LEN))?;
            Some(law)
        }
        (_, Some(_)) => return Err("--gains goes with --policy feedback".to_string()),
        (_, None) => None,
    };
    let options = Options { linearization, feedback: gains.as_ref() };
    let cols = trajectory::columns_with(base.kind, linearization).len();
    let seed: u64 = args.number("--seed", 0)?;
    let episodes: u64 = args.number("--episodes", 1)?;
    let ticks: u64 = args.number("--ticks", 7200)?;
    let stride: u64 = args.number("--stride", 4)?;
    let control_stride: u64 = args.number("--control-stride", 4)?;
    let cores = std::thread::available_parallelism().map_or(1, |n| n.get());
    let threads = args.number("--threads", cores)?.clamp(1, episodes.max(1) as usize);
    let randomized = args.has("--randomize");
    let logs = !args.has("--no-logs");
    let build = build_id(args);
    let out = args.get("--out").map(PathBuf::from);
    let mut data = match &out {
        None => None,
        Some(dir) => {
            std::fs::create_dir_all(dir.join(if logs { "logs" } else { "" }))
                .map_err(|e| format!("cannot create {}: {e}", dir.display()))?;
            let file = std::fs::File::create(dir.join(DATA_FILE)).map_err(|e| format!("cannot create the trajectory file: {e}"))?;
            Some(std::io::BufWriter::new(file))
        }
    };

    let started = Instant::now();
    let next = AtomicU64::new(0);
    let (tx, rx) = mpsc::sync_channel::<Result<Flown, String>>(threads * 2);
    let mut records: Vec<EpisodeRecord> = Vec::with_capacity(episodes as usize);
    let (mut busy, mut total_ticks, mut total_rows, mut crashed, mut diverged) = (0.0, 0u64, 0u64, 0u64, 0u64);
    let mut failure: Option<String> = None;
    std::thread::scope(|scope| {
        for _ in 0..threads {
            let (tx, base, build, next, options) = (tx.clone(), &base, &build, &next, &options);
            scope.spawn(move || loop {
                let index = next.fetch_add(1, Ordering::Relaxed);
                if index >= episodes {
                    break;
                }
                let clock = Instant::now();
                let seed = trajectory::episode_seed(seed, index);
                let (world, pilot) = trajectory::streams(seed);
                let setup = if randomized { trajectory::randomize(base, world) } else { base.clone() };
                let flown = trajectory::fly_with(&setup, policy, pilot, ticks, stride, control_stride, build, options)
                    .map(|episode| Flown { index, seed, setup, episode, busy: clock.elapsed().as_secs_f64() })
                    .map_err(|e| format!("episode {index}: {e:?}"));
                if tx.send(flown).is_err() {
                    break;
                }
            });
        }
        drop(tx);
        // Episodes arrive in any order and are written in index order, so the file does not depend on the threads.
        let mut waiting: BTreeMap<u64, Flown> = BTreeMap::new();
        let mut due = 0u64;
        for flown in rx {
            match flown {
                Err(e) => {
                    failure.get_or_insert(e);
                    next.store(episodes, Ordering::Relaxed);
                }
                Ok(f) => {
                    waiting.insert(f.index, f);
                }
            }
            while let Some(f) = waiting.remove(&due) {
                due += 1;
                busy += f.busy;
                total_ticks += f.episode.end_tick;
                crashed += (f.episode.ended == trajectory::Ended::Crashed) as u64;
                diverged += (f.episode.ended == trajectory::Ended::Diverged) as u64;
                let mut log = None;
                if let (Some(dir), Some(file)) = (&out, data.as_mut()) {
                    if let Err(e) = file.write_all(&f.episode.bytes()) {
                        failure.get_or_insert(format!("cannot write the trajectory file: {e}"));
                    }
                    if logs {
                        let name = format!("logs/ep-{:06}.simlog", f.index);
                        if let Err(e) = std::fs::write(dir.join(&name), &f.episode.log) {
                            failure.get_or_insert(format!("cannot write {name}: {e}"));
                        }
                        log = Some(name);
                    }
                }
                records.push(EpisodeRecord::of(f.index, Some(f.seed), total_rows, &f.setup, &f.episode, log));
                total_rows += f.episode.rows() as u64;
            }
        }
    });
    if let Some(e) = failure {
        return Err(e);
    }
    if let Some(mut file) = data {
        file.flush().map_err(|e| format!("cannot write the trajectory file: {e}"))?;
    }
    let wall = started.elapsed().as_secs_f64();
    if let Some(dir) = &out {
        let source = Source::Policy { policy, seed, ticks, control_stride, randomized };
        let (kind, terrain, hz) = (base.kind, base.terrain_ref(), base.hz);
        write_dataset(
            dir,
            &trajectory::manifest(&Dataset {
                kind,
                terrain,
                source,
                stride,
                hz,
                build: &build,
                file: DATA_FILE,
                episodes: &records,
                linearization,
            }),
        )?;
    }
    let hz = base.hz as f64;
    let per_core = total_ticks as f64 / busy.max(1e-9);
    let aggregate = total_ticks as f64 / wall.max(1e-9);
    println!(
        "{} {}: episodes {episodes} ({crashed} crashed, {diverged} diverged), rows {total_rows} x {cols} columns, ticks {total_ticks}, {wall:.2} s on {threads} threads; {per_core:.0} ticks/s per core ({:.1}x real time), {aggregate:.0} ticks/s in all ({:.0}x real time)",
        base.kind.name(),
        policy.name(),
        per_core / hz,
        aggregate / hz,
    );
    if let Some(dir) = &out {
        println!("wrote {} ({} bytes) and manifest.json, build {build}", dir.join(DATA_FILE).display(), total_rows * 8 * cols as u64);
    }
    let untrimmed = records.iter().filter(|r| matches!(r.trim, Some(Err(_)))).count();
    if untrimmed > 0 {
        println!("trim: {untrimmed} of {episodes} episodes did not trim and started as spawned (manifest: episodes[].trim)");
    }
    if let [only] = records.as_slice() {
        if let Some(Ok(t)) = &only.trim {
            println!(
                "trim {}: alpha {:.3} deg, pitch {:.3} deg, path {:.3} deg, {:.0} rpm, throttle {:.4}; residual with the wire's controls {:.1e} m/s2, {:.1e} rad/s2",
                t.condition.label(),
                t.alpha * DEG,
                t.pitch * DEG,
                t.path * DEG,
                t.engine_speed * 30.0 / std::f64::consts::PI,
                t.inputs.throttle,
                t.wire_residual.linear,
                t.wire_residual.angular
            );
        }
        println!("end tick {} fingerprint {:016x} {}", only.end_tick, only.fingerprint, simcore::snapshot::status_label(only.status));
    }
    Ok(true)
}

fn export(args: &Args) -> Result<bool, String> {
    args.known(&["--tile", "--stride", "--linearize", "--build", "--out"])?;
    let path = args.words.get(1).ok_or(USAGE)?;
    let dir = PathBuf::from(args.get("--out").ok_or("export needs --out DIR")?);
    let stride: u64 = args.number("--stride", 4)?;
    let build = build_id(args);
    let linearization = linearization(args)?;
    let options = Options { linearization, feedback: None };
    let text = std::fs::read_to_string(path).map_err(|e| format!("cannot read {path}: {e}"))?;
    let log = Log::parse(&text).map_err(|e| format!("not a valid log: {e:?}"))?;
    let tiles = tiles(args)?;
    let started = Instant::now();
    let (episode, verdict) =
        trajectory::export_with(&log, &tiles, stride, &build, &options).map_err(|e| format!("export failed: {e:?}"))?;
    let wall = started.elapsed().as_secs_f64();
    let setup = Setup::from_log(&log, &tiles).map_err(|e| format!("export failed: {e:?}"))?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("cannot create {}: {e}", dir.display()))?;
    std::fs::write(dir.join(DATA_FILE), episode.bytes()).map_err(|e| format!("cannot write the trajectory file: {e}"))?;
    let name = Path::new(path).file_name().map_or(path.clone(), |n| n.to_string_lossy().into_owned());
    let source = Source::Log { name, recorded_fingerprint: log.end_fingerprint, verdict };
    let record = EpisodeRecord::of(0, None, 0, &setup, &episode, None);
    let (kind, terrain, hz) = (setup.kind, setup.terrain_ref(), setup.hz);
    write_dataset(
        &dir,
        &trajectory::manifest(&Dataset {
            kind,
            terrain,
            source,
            stride,
            hz,
            build: &build,
            file: DATA_FILE,
            episodes: &[record],
            linearization,
        }),
    )?;
    let word = if verdict == Verdict::Match { "MATCH" } else { "DIVERGED" };
    println!(
        "{}: rows {} x {} columns to tick {} fingerprint {:016x} {word} ({:.0} ticks/s)",
        setup.kind.name(),
        episode.rows(),
        episode.cols,
        episode.end_tick,
        episode.fingerprint,
        episode.end_tick as f64 / wall.max(1e-9)
    );
    Ok(verdict == Verdict::Match)
}

/// The step alone: the hold pilot decides every 12 ticks (its snapshot is not timed), the clock runs only
/// around `advance`.
fn bench(args: &Args) -> Result<bool, String> {
    args.known(&START_OPTIONS)?;
    let base = setup(args)?;
    let ticks: u64 = args.number("--ticks", 36_000)?;
    let setup = if args.has("--randomize") { trajectory::randomize(&base, 1) } else { base };
    let mut session = setup.open(simcore::snapshot::Provenance::Integrated).map_err(|e| format!("{e:?}"))?;
    let every = 12;
    let (held, trimmed) = (session.held(), matches!(session.trim(), Some(Ok(_))));
    let mut pilot =
        trajectory::Pilot::new(setup.kind, Policy::Hold, 0, &session.snapshot(), every as f64 / setup.hz as f64, &held, trimmed);
    // Timed in chunks of 1,200 ticks: on a busy machine the best chunk is the step on an undisturbed core.
    let (mut spent, mut chunk, mut chunks) = (0.0, 0.0, Vec::new());
    let mut tick = 0;
    while tick < ticks {
        let action = pilot.act(&session.snapshot());
        let clock = Instant::now();
        session.advance_wire(&action, every).map_err(|e| format!("{e:?}"))?;
        chunk += clock.elapsed().as_secs_f64();
        tick += every;
        if tick.is_multiple_of(1200) || tick >= ticks {
            spent += chunk;
            if tick.is_multiple_of(1200) {
                chunks.push(1200.0 / chunk);
            }
            chunk = 0.0;
        }
    }
    chunks.sort_by(f64::total_cmp);
    let snap = session.snapshot();
    let rate = tick as f64 / spent;
    let (best, median) = (chunks.last().copied().unwrap_or(rate), chunks.get(chunks.len() / 2).copied().unwrap_or(rate));
    println!(
        "{} step: {tick} ticks in {spent:.3} s, {rate:.0} ticks/s; best 10 s chunk {best:.0} ticks/s ({:.1}x real time, {:.1} us a tick), median {median:.0}; end fingerprint {:016x} {}; scenario [{}]",
        setup.kind.name(),
        best / setup.hz as f64,
        1e6 / best,
        session.fingerprint(),
        simcore::snapshot::status_label(snap.status),
        setup.scenario.join("; ")
    );
    Ok(snap.status == simcore::sim::Status::Flying)
}

fn run() -> Result<bool, String> {
    let args = Args::parse(std::env::args().skip(1))?;
    match args.words.first().map(String::as_str) {
        Some("fly") => fly(&args),
        Some("export") => export(&args),
        Some("bench") => bench(&args),
        _ => Err(USAGE.to_string()),
    }
}

fn main() -> ExitCode {
    match run() {
        Ok(true) => ExitCode::SUCCESS,
        Ok(false) => ExitCode::from(1),
        Err(message) => {
            eprintln!("{message}");
            ExitCode::from(2)
        }
    }
}
