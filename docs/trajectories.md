# Trajectories: flights as training data

A flight log (`.simlog`) is an action log: where the flight started, each control change, one sealed fingerprint.
`simrun` turns flights into tables: one row every few ticks with the state, the observation and the action, and
for the C172 optionally a linear model of the dynamics about that row. It flies them itself with a seeded pilot or
a feedback law, or re-flies a log. The format is `gradsim-trajectory-2`; what changed from 1 is at the end. The code is `core/src/trajectory.rs` (pure: no files, no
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

# start trimmed in a 30-degree turn and append the continuous linear model (A, B) to every row
target/release/simrun fly --vehicle c172 --policy hold --scenario "trim turn 30" --linearize rates --ticks 1200 --out /tmp/lin

# the rows of a recorded flight (exit 1 if the replay does not reach the log's fingerprint)
target/release/simrun export ../out/c172-circuit.simlog --tile ../web/world/N40.95W073.85-1s-*.simtile.bin --out /tmp/circuit

# the step alone, timed
target/release/simrun bench --vehicle c172

python3 ../tools/load_trajectory.py /tmp/c172
```

| Option | Meaning | Default |
|---|---|---|
| `--vehicle` | `c172` or `sr71` | `c172` |
| `--policy` | `hold`, `random` or `feedback` (below) | `random` |
| `--gains FILE` | the feedback law's gains (C172, with `--policy feedback`) | |
| `--linearize` | `rates` or `step`: append a linear model to every row (C172; also on `export`) | off |
| `--seed`, `--episodes` | base seed and how many episodes | 0, 1 |
| `--ticks`, `--stride`, `--control-stride` | length, a row every N ticks, a decision every N ticks (120 ticks a second) | 7200, 4, 4 |
| `--randomize` | draw the start and the scenario of every episode from the declared ranges | off |
| `--height`, `--speed` (or `--mach`), `--heading`, `--parked` | the start: metres above the ground at the anchor, m/s over the ground, degrees true | 600 m, 50 m/s, 0 (SR-71: 23,700 m, Mach 3.2) |
| `--scenario "a; b"`, `--scenario-file` | C172 scenario directives (`core/src/c172/scenario.rs`): day, wind, gusts, turbulence, load, fuel, failures, trim | calm, standard |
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

| `lin.*` | 247, C172 with `--linearize` only | a linear model about the row (below) |

So 167 columns for the C172 (414 with a linear model) and 173 for the SR-71. The row at tick `t` holds the state at `t`, the observation at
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
`status`, how it `ended` (`completed`, `crashed`, `diverged`), the start, the scenario lines, how the start's
`trim` went (or `null`), the log's path. `linearization` describes the `lin.*` columns, or is `null`.

An episode that crashes stops at the first sampled row that shows it. One whose integration diverges stops at the
last good sample.

## Trim

The scenario directive `trim <condition>` starts an airborne C172 in steady flight at the spawn's speed (true
airspeed), with the session holding the controls that keep it (`core/src/c172/trim.rs`): `trim level`,
`trim climb [throttle %]` (full throttle if not given), `trim glide` (throttle closed), `trim descend <degrees>`
or `trim turn <bank degrees>` (level, coordinated). Newton's method on the model's own accelerations solves the
angle of attack, bank or sideslip, elevator trim, aileron, rudder, throttle or flight-path angle, crankshaft
speed and body rates until the residual is under 1e-9 m/s^2 and 1e-9 rad/s^2. The pitch control it solves is the
trim wheel, so the stick is at rest. The log carries the directive, so a replay trims the same way.

The controls then go on the wire, in thousandths of travel, and the episode record says what that rounding costs:
`trim.residual` is the solution's and `trim.wire_residual` the residual with the controls the flight actually
holds. The record also has the condition, angle of attack, attitude, flight-path angle, turn rate, engine speed,
the real-valued and wire controls, and the Newton steps taken. A trim that fails (slower than the stall for the
weight, beyond the engine, a control past its stop) is recorded as `{"trimmed":false,"error":...}` and the flight
starts as spawned, with neutral controls. `--randomize` adds `trim level` to every C172 scenario, so those episodes
have no opening transient; the pilots then work about the trimmed controls and attitude.

## Linear models

`--linearize rates` or `--linearize step` appends 247 columns to every C172 row, about that row's own state and
action (`core/src/c172/linear.rs`), by central differences:

| Columns | Count | `rates` | `step` |
|---|---|---|---|
| `lin.z.<state>` | 13 | the point, in flight coordinates | the same |
| `lin.f.<state>` | 13 | dz/dt at the point | z one tick later |
| `lin.A.<out>.<in>` | 169, row-major | d(dz/dt)/dz | dz[next]/dz |
| `lin.B.<out>.<control>` | 52, row-major | d(dz/dt)/du | dz[next]/du |

The flight coordinates z are: body-axis air-relative velocity u, v, w (m/s); body rates p, q, r (rad/s); roll,
pitch, heading (rad); north, east (m, measured from the row's own position, so `lin.z` has zeros there);
altitude (m); crankshaft speed (rad/s). `manifest.linearization.state` has the names and units in order. The
controls u are pitch stick, roll, yaw and throttle as fractions of travel (the wire's thousandths over 1000). To
first order, `rates` says dz/dt = f + A (z - lin.z) + B (u - action) and `step` says the same of z at the next
tick. Fuel, flaps, the engine's slow states, failures and the turbulence filters are held. A row where the
vehicle has crashed has NaN in every `lin.*` column: `np.isfinite` on the A block finds them. The difference
steps are in the manifest (`difference_steps`).

Checks (`core/tests/linear.rs`, `core/tests/trajectory.rs`): the step model equals exp(A dt) of the rates model
entry by entry; A changes by under 2 % at four times the difference steps; `lin.f` of the step model is the next
row's `lin.z` to 3e-9 of a difference step over 240 ticks; an exported log carries the same model bit for bit.

## Determinism

All randomness is SplitMix64 (`c172::turbulence::Rng`) from the seed given: episode `i` takes output `i + 1` of
the stream seeded with `--seed`, and that value's first two outputs seed the start-and-scenario draw and the
pilot. No clock, no thread id, no platform random source; transcendentals go through `num` (libm). The worker
threads hand episodes to one writer that writes them in index order. The same command gives the same bytes in
`trajectories.f64`, `manifest.json` and every log, whatever the thread count (pass `--build` to compare two
different binaries; the build hash is otherwise the one difference).

Tests (`core/tests/trajectory.rs`): the same seed gives the same bytes; a flown episode's log replays to its
fingerprint and exports to the same rows; a log recorded elsewhere exports to rows whose last one carries the
log's sealed fingerprint, at strides 1, 4, 7 and 120; every column has a unit; the pilots keep flying; a trimmed episode
carries its linear model and flies under a zero-gain feedback law.

## Pilots

- `hold`: the test helpers' `level` law (aileron for the wings, rudder for the ball), pitch attitude for altitude,
  throttle for speed (C172); the gate's cruise law with power for Mach (SR-71). It holds the start's altitude and
  speed. From a parked C172 it takes off as the gate's smoke flight does and climbs 300 m.
- `random`: the hold law chasing targets that wander as first-order Gauss-Markov processes, with band-limited
  noise added to stick and pedals. C172: bank 14 degrees rms over 8 s (limit 34), altitude 120 m over 40 s, speed
  4 m/s over 30 s, throttle 0.1 over 15 s, stick 0.04 over 0.5 s. Below 120 m above the ground it levels the wings
  and climbs at full throttle; below 54 kt it stops pulling. SR-71, gentler because the limit is 1.5 g at Mach 3:
  bank 3.4 degrees rms over 20 s (limit 11.5), altitude 150 m over 60 s, Mach 0.02 over 60 s, stick 0.008.
- `feedback` (C172): u = u0 - K (z - z0) in the flight coordinates above, for pitch stick, roll, yaw and
  throttle; every other control stays as the session started (after a `trim`, the trimmed wheel). `--gains FILE`
  is 82 little-endian doubles: K (4 x 13, row-major), z0 (13), u0 (4). North and east in z0 are offsets from where
  the episode starts, and the heading error is taken the short way round. The controls are clamped to their
  travel and rounded to the wire. The gains are not in the manifest: keep the file with the dataset.
- A log: `simrun export`.

`--randomize` draws, for the C172: height 300 to 2,500 m, speed 65 to 110 kt, any heading, payload by station and
fuel per tank (redrawn until weight and centre of gravity are inside the normal or utility category), surface
wind 0 to 20 kt from any direction, a wind at 3,000 ft, gusts (30 %, with 5 kt of wind or more), turbulence
(light 30 %, moderate 25 %, severe 5 %), sea-level pressure 990 to 1,035 hPa and temperature -15 to +20 C from
standard. For the SR-71: 22,800 to 24,200 m, Mach 3.0 to 3.2, any heading, 14 to 20 t of fuel. The ranges are
`C172Ranges::DEFAULT` and `Sr71Ranges::DEFAULT`, and the manifest records them.

Measured, 6 December 2026 (format 2): 200 randomized one-minute C172 episodes, 48 ten-minute ones and 100
two-minute SR-71 episodes all completed. Of the 200, 199 started trimmed (worst residual with the wire's controls
2.2e-3 m/s^2) and one did not trim and started as spawned. Over the 200: 55 to 118 KIAS, bank within 37 degrees,
angle of attack -7 to +19 degrees (so some episodes touch the stall), load factor -0.5 to 2.4 g.

## Limits

- The SR-71 has no wind, turbulence or scenario in the core, and its pilots start it airborne.
- The anchor is one place per dataset; over a terrain tile the randomization does not move it.
- Failures (`fail ...`) are accepted in `--scenario` and never drawn by `--randomize`.
- No images: rows only.

## Format 2

`gradsim-trajectory-2` replaces `gradsim-trajectory-1`. The first 167 (C172) or 173 (SR-71) columns of a row are
unchanged. New: the manifest's `linearization` object (or `null`) and the `lin.*` columns it describes; `trim` in
every episode record; the `trim` scenario directive, the `feedback` policy and its gains file. `--randomize` now
trims every C172 start, so a format 1 dataset and a format 2 one from the same seed are different flights.
`tools/load_trajectory.py` reads format 2 only.
