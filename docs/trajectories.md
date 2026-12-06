# Trajectories: flights as training data

A flight log (`.simlog`) is an action log: where the flight started, each control change, one sealed fingerprint.
`simrun` turns flights into tables: one row every few ticks with the state, the observation and the action. It
flies them itself with a seeded pilot, or re-flies a log. The code is `core/src/trajectory.rs` (pure: no files, no
clock, no threads) and `core/src/bin/simrun.rs` (files, threads, timing). `DATA.md` at the repository root is
about the world's data sources, not this.

## Run it

```
cd core && cargo build --release --bin simrun

# 64 one-minute Cessna episodes: seeded start, loading and weather, the random pilot, all cores
target/release/simrun fly --vehicle c172 --policy random --randomize --seed 1 --episodes 64 --ticks 7200 --out /tmp/c172

# one episode from a stated start and scenario
target/release/simrun fly --vehicle c172 --policy hold --height 900 --speed 50 --heading 270 \
    --scenario "wind surface 250 10; wind 3000 270 18; gusts 18 11; turbulence 5 moderate" --ticks 14400 --out /tmp/one

# the rows of a recorded flight (exit 1 if the replay does not reach the log's fingerprint)
target/release/simrun export ../out/c172-circuit.simlog --tile ../web/world/N40.95W073.85-1s-*.simtile.bin --out /tmp/circuit

# the step alone, timed
target/release/simrun bench --vehicle c172

python3 ../tools/load_trajectory.py /tmp/c172
```

| Option | Meaning | Default |
|---|---|---|
| `--vehicle` | `c172` or `sr71` | `c172` |
| `--policy` | `hold` or `random` (below) | `random` |
| `--seed`, `--episodes` | base seed and how many episodes | 0, 1 |
| `--ticks`, `--stride`, `--control-stride` | length, a row every N ticks, a decision every N ticks (120 ticks a second) | 7200, 4, 4 |
| `--randomize` | draw the start and the scenario of every episode from the declared ranges | off |
| `--height`, `--speed` (or `--mach`), `--heading`, `--parked` | the start: metres above the ground at the anchor, m/s over the ground, degrees true | 600 m, 50 m/s, 0 (SR-71: 23,700 m, Mach 3.2) |
| `--scenario "a; b"`, `--scenario-file` | C172 scenario directives (`core/src/c172/scenario.rs`): day, wind, gusts, turbulence, load, fuel, failures | calm, standard |
| `--fuel` | SR-71 fuel, kg, spread over the tanks by capacity | 18,000 |
| `--at LAT,LON`, `--level M`, `--tile PATH`, `--outside M` | the anchor and the ground: level, one tile, or several tiles with a level outside | First Flight Airport, level at 3.54 m |
| `--threads` | worker threads | all cores |
| `--no-logs`, `--build ID`, `--out DIR` | skip the per-episode logs; name the build yourself; where to write (nothing is written without it) | |

The summary line reports episodes, rows, ticks, the rate per core (ticks over the seconds the worker threads spent
flying) and the rate in all (ticks over wall time), each also as a multiple of real time.

## What is written

```
DIR/trajectories.f64     rows x cols little-endian IEEE 754 doubles, row-major, no header, episodes end to end
DIR/manifest.json        everything needed to read and trust the rows
DIR/logs/ep-000000.simlog  each flown episode as a format 4 log (core/src/bin/replay.rs re-flies it)
```

Why this format: one flat array of doubles is `np.memmap(path, "<f8", "r", shape=(rows, cols))`, with nothing to
parse, no dependency on either side, and episodes concatenate by appending. NPY would add only a header, and the
manifest already says more than that header can (names, units, frames, provenance).

A row, in order (`manifest.columns` has each column's `index`, `name`, `group`, `unit`, `frame`):

| Group | Columns | What |
|---|---|---|
| `tick` | 1 | the tick (120 a second) |
| `state.*` | 17 (C172), 24 (SR-71) | `pos_xyz`, `vel_xyz` (inertial, m and m/s), `att_wxyz` (body to inertial), `omega_xyz` (body, rad/s), `mass`, then the integrated stores: C172 `engine_speed`, `fuel_left`, `fuel_right`; SR-71 eight tanks and two power states |
| `obs.*` | 136 | every field of the core's snapshot (`snapshot::WIRE`, schema 7), true values and instrument readings |
| `action.*` | 13 (C172), 12 (SR-71) | the controls as integers on the wire: thousandths of travel, switch positions |

So 167 columns for the C172 and 173 for the SR-71. The row at tick `t` holds the state at `t`, the observation at
`t` as the pilot saw it, and the action applied from `t` on. Three observation fields depend on the controls being
held (`specific_force_*`, `trim`, `throttle`); they reflect the controls held coming into `t`. Angles are radians
and everything else SI unless the unit says otherwise (the controls, `flap_*` in degrees, `engine_rpm`,
`cg_station` in inches). The inertial frame coincides with the Earth-fixed frame at tick zero and does not turn.

Not in a row: the vehicle's discrete state that no snapshot field shows (turbulence filter states, the failure
schedule). A row is an observation of the state, not a restart point; the episode's log is the restart point.

The manifest also carries: the core version, snapshot schema, log format and tick rate; `build`, an FNV-1a hash of
the `simrun` executable (the page names a WebAssembly build the same way); the terrain kind and tile
fingerprints; the source (policy, base seed, ticks, control stride, the ranges drawn from; or the log's name, its
sealed fingerprint and whether the replay matched); the core's own schema (status labels, limit bits, switch
positions); and one record per episode: seed, `row_start`, `rows`, `end_tick`, the sealed `fingerprint`, final
`status`, how it `ended` (`completed`, `crashed`, `diverged`), the start, the scenario lines, the log's path.

An episode that crashes stops at the first sampled row that shows it. One whose integration diverges stops at the
last good sample.

## Determinism

All randomness is SplitMix64 (`c172::turbulence::Rng`) from the seed given: episode `i` takes output `i + 1` of
the stream seeded with `--seed`, and that value's first two outputs seed the start-and-scenario draw and the
pilot. No clock, no thread id, no platform random source; transcendentals go through `num` (libm). The worker
threads hand episodes to one writer that writes them in index order. The same command gives the same bytes in
`trajectories.f64`, `manifest.json` and every log, whatever the thread count (pass `--build` to compare two
different binaries; the build hash is otherwise the one difference).

Tests (`core/tests/trajectory.rs`): the same seed gives the same bytes; a flown episode's log replays to its
fingerprint and exports to the same rows; a log recorded elsewhere exports to rows whose last one carries the
log's sealed fingerprint, at strides 1, 4, 7 and 120; every column has a unit; the pilots keep flying.

## Pilots

- `hold`: the test helpers' `level` law (aileron for the wings, rudder for the ball), pitch attitude for altitude,
  throttle for speed (C172); the gate's cruise law with power for Mach (SR-71). It holds the start's altitude and
  speed. From a parked C172 it takes off as the gate's smoke flight does and climbs 300 m.
- `random`: the hold law chasing targets that wander as first-order Gauss-Markov processes, with band-limited
  noise added to stick and pedals. C172: bank 14 degrees rms over 8 s (limit 34), altitude 120 m over 40 s, speed
  4 m/s over 30 s, throttle 0.1 over 15 s, stick 0.04 over 0.5 s. Below 120 m above the ground it levels the wings
  and climbs at full throttle; below 54 kt it stops pulling. SR-71, gentler because the limit is 1.5 g at Mach 3:
  bank 3.4 degrees rms over 20 s (limit 11.5), altitude 150 m over 60 s, Mach 0.02 over 60 s, stick 0.008.
- A log: `simrun export`.

`--randomize` draws, for the C172: height 300 to 2,500 m, speed 65 to 110 kt, any heading, payload by station and
fuel per tank (redrawn until weight and centre of gravity are inside the normal or utility category), surface
wind 0 to 20 kt from any direction, a wind at 3,000 ft, gusts (30 %, with 5 kt of wind or more), turbulence
(light 30 %, moderate 25 %, severe 5 %), sea-level pressure 990 to 1,035 hPa and temperature -15 to +20 C from
standard. For the SR-71: 22,800 to 24,200 m, Mach 3.0 to 3.2, any heading, 14 to 20 t of fuel. The ranges are
`C172Ranges::DEFAULT` and `Sr71Ranges::DEFAULT`, and the manifest records them.

Measured, 6 December 2026: 200 randomized one-minute C172 episodes, 48 ten-minute ones and 100 two-minute SR-71
episodes all completed. Over the 200: 33 to 125 KIAS, bank within 39 degrees, angle of attack -7 to +17 degrees
(so some episodes touch the stall), load factor -0.4 to 2.3 g.

## Limits

- The SR-71 has no wind, turbulence or scenario in the core, and its pilots start it airborne.
- The anchor is one place per dataset; over a terrain tile the randomization does not move it.
- Failures (`fail ...`) are accepted in `--scenario` and never drawn by `--randomize`.
- No images: rows only.
