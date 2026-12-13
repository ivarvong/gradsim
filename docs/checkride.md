# The checkride

A flight scored against the FAA's Private Pilot Airman Certification Standards, a score anyone can check, and for a
failed manoeuvre the nearest flight that would have passed. The code is `web/checkride/` (scorer, missions, link,
coach, page) and `core/src/c172/coach.rs` (the derivatives); the tests are `test/checkride.test.mjs`,
`test/checkride/native.mjs` and `core/tests/coach.rs`.

The standard is FAA-S-ACS-6C, *Private Pilot for Airplane Category Airman Certification Standards*, November 2023,
kept in the repository at `docs/sources/faa-s-acs-6c-private-airplane-2023.pdf` (fetched from faa.gov 2026-12-12; a US
government work). Every tolerance the scorer applies is quoted with its element code and printed page in
`web/checkride/acs.js` (`REF`), and every criterion in a score carries the code and page it is graded against.

## Flying one

`?mission=first-solo` (one circuit at Westchester, runway 16) and `?mission=airwork` (steep turns left and right, slow
flight, power-off and power-on stalls, over the Sound at 3,000 ft) start the flight page on the mission's start with
its briefing. While flying, a box at the top left says what is being asked now, its ACS task, and a bar for each
tolerance with the aircraft's value in it. When the last task ends (or "End and debrief") the debrief opens: each task
and criterion with its pass or fail, the measured value or range, the tolerance, the time of the worst excursion and
the ACS element and page; a timeline of altitude and airspeed with the deviations marked; clicking the timeline, a
deviation or a criterion's time jumps the replay to that instant (from the nearest state saved every two seconds).

## Scoring

The scorer (`web/checkride/scorer.js`) reads one sample per tick: the core's snapshot fields `SAMPLE_FIELDS`, nothing
else. It is JavaScript over the snapshot stream rather than Rust in the core so that it can change without changing
the core (a new core build changes no fingerprint but is a new archived binary) and so that it runs on the snapshot
stream of any build. It is deterministic because it does only IEEE operations that are exactly rounded the same
everywhere: `+ - * /`, comparisons, `%`, `Math.abs/min/max/round/sqrt` (no `sin`, `cos`, `atan2`, `hypot` or `pow`,
whose results may differ between engines). The test "native against WebAssembly" scores the snapshots of the same log
replayed by the native x86-64/arm64 core (`simrun export --stride 1`) and by the WebAssembly core, and compares the
digests (check.sh runs it).

A result (`gradsim-checkride-result-1`) is JSON: the mission and its version, the scorer version, the ticks, a crash if
any, and per task its status (pass, fail, incomplete), start and end ticks, and criteria. A criterion is
`{ id, acs, page, kind, label, unit, target, lo, hi, value, min, max, worst: { value, tick, by }, window, firstOut, pass, note }`.
`kind` is `acs` (an ACS number), `reading` (gradsim's number for words the ACS leaves without one, below) or `report`
(measured, not graded). The digest is SHA-256 of the result's JSON text as built (key order fixed).

### Tasks and what is graded

| Task | ACS | Graded |
|---|---|---|
| Normal take-off and climb | PA.IV.A S9, S11, S13, S14 (p. 19) | VY +10/-5 kt from lift-off to the safe altitude (VY from the POH's table by pressure altitude); roll within 10 ft of the centreline*; climb track within 100 ft of the extended centreline until the first turn* |
| Traffic pattern | PA.III.B S2, S5, S6 (p. 17) | Legs in order; pattern altitude ±100 ft and airspeed ±10 kt on downwind |
| Normal approach and landing | PA.IV.B S7, S10 (p. 20) | Approach speed +10/-5 kt from 500 to 50 ft*; touchdown 0 to 400 ft past the point (the PAPI aiming point, 414 m); on the runway; over the centreline*; no side drift*; aligned*; main wheels first*; sink rate* (not ACS); float reported |
| Short-field approach and landing | PA.IV.F S7, S10 (p. 25) | As above with 0 to 200 ft |
| Go-around | PA.IV.N S3, S4, S5, S7 (p. 35) | Decision before touching down; full power within 3 s*; flaps retracted only with a positive rate; VY +10/-5 kt to the safe altitude |
| Steep turns | PA.V.A S2–S5 (p. 36) | Entry at or below VA (99 KCAS, TCDS 3A12); direction; bank 45° ±5°; entry altitude ±100 ft; entry airspeed ±10 kt; roll-out on the entry heading ±10° |
| Slow flight | PA.VII.A S2, S4, S5 (p. 42) | 1,500 ft AGL; no stall warning; specified altitude ±100 ft, heading ±10°, airspeed +10/-0 kt, bank ±10° once established* |
| Power-off stall | PA.VII.B S2, S3, S6–S9 (p. 43) | 1,500 ft AGL; landing configuration; power idle; heading ±10° while inducing; a full stall*; recovery promptly*; accelerate to VY |
| Power-on stall | PA.VII.C S2–S4, S6–S9 (pp. 44–45) | 1,500 ft AGL; take-off/departure configuration; power ≥ 65 %; heading ±10°; full stall*; prompt recovery*; VY |
| Emergency approach (engine out) | PA.IX.B S1, S4 (p. 52) | Best glide (65 KIAS) ±10 kt*; the field reached |

\* a reading (below).

### Readings

Where the ACS gives no number, the scorer uses one and says so in the criterion's note (`READING` in `acs.js`):

| Words | Reading |
|---|---|
| "Over the runway centerline" | the centreline between the main wheels: ±1.27 m (this model's track) |
| "No side drift" | under 2 kt sideways at touchdown |
| "Longitudinal axis aligned with the runway" | heading within 5° of track at touchdown |
| (sink rate) | under 510 ft/min, the landing card's "Hard"; not an ACS tolerance |
| "A proper pitch attitude" | main wheels first |
| "A full stall" | 30 % of the wing's area separated (the core's `buffet`) |
| "Recover promptly" | unstalled (under 2 % separated) within 3 s of the full stall |
| "Apply takeoff power immediately" | full throttle within 3 s |
| "Directional control" on the roll | within 10 ft of the centreline |
| "Wind-drift correction throughout the climb" | within 100 ft of the extended centreline until the first turn |
| Approach speed | graded from 500 ft to 50 ft above the runway |
| Best glide | from 10 s after the engine stops |
| Slow flight | graded once the airspeed has been in its band for 2 s |

## The verifiable link

The debrief's "Copy verifiable link" gives `https://gradsim.com/?mission=<id>#c=<payload>`. The fragment is not sent
to the server. Opening it replays the flight in the visitor's browser (a Web Worker) on the core build that flew it,
fetched from `cores/<build>.wasm` and used only if its bytes hash to that build id, scores it again, and shows
"Verified" only if the replay ends on the log's sealed fingerprint and the recomputed result's digest equals the
claimed one. Otherwise it says which: `diverged` (the controls do not produce the claimed end state on that build),
`mismatch` (the flight replays but its score is not the claim), `scorer` (scored by another scorer version),
`no-core` (the build is not in the archive), `unreadable`.

The payload (format 1), before compression:

| Bytes | Content |
|---|---|
| 0–1 | `CR` |
| 2 | 1, the format |
| varint, then that many | the header, UTF-8 JSON: `{ mission, missionVersion, scorer, core, build, hz, terrain, end: { tick, fingerprint }, claim: { digest, pass, passed, graded } }` |
| the rest | the control rows as `state-url.js` `encodeLog` writes them (`GL` 1: tick deltas, changed-control bit masks, zigzag varint deltas, FNV-1a 32 check) |

then deflate-raw (`CompressionStream`), then base64url. The log's place, spawn and scenario are not in it: they are
the mission's, so a link cannot claim a mission's score for a flight that started elsewhere. The page's other links
(`#s=`, `&l=`) stay under 2,000 characters; this one does not try to. Measured: the air work (23,650 ticks, 7,203 control rows; 359 KB as log text) is a 10,527-character
fragment; a full circuit (46,800 ticks) about 35,300. Verifying the air work took 34.5 s in Chrome on a loaded
laptop (a replay at roughly 700 ticks a second while the page also draws).

## What would have fixed it

For a failed criterion the coach supports, "What would have fixed it?" searches for the nearest flight that passes it
and says the correction the way an instructor would: "1.5° more nose-up by 3 s into the slow flight, then …", "add
200 rpm by 33 s into the turn", "begin the flare 0.4 s earlier". Then "Watch it with the corrected flight as a ghost"
replays the pilot's flight with the corrected one as a translucent second aircraft beside it, in step, over a split
timeline (yours above, the corrected flight below, one playhead; click it to move both).

Supported criteria (`COACHED` in `web/checkride/coach.js`): steep turn altitude, airspeed and roll-out; landing and
short-field sink, touchdown point and centreline; pattern altitude and airspeed; slow-flight altitude, airspeed and
heading; power-off and power-on stall recovery ("promptly").

### The correction, in a pilot's terms

A correction is up to eight numbers, each a hat in time on one thing a pilot holds (`core/src/c172/coach.rs`, `Kind`):

- **Hold** (pitch attitude in degrees, bank in degrees, power in rpm): a change of the target the pilot holds, from
  what the pilot's own flight had at that instant. The control is the pilot's recorded one plus a steady hand's
  proportional-derivative law on the difference (`HOLD`: the stick 3.5 per radian of attitude and 0.6 per rad/s; the
  ailerons 2.2 and 0.5; the throttle a hundredth per rad/s of crankshaft speed). With every number zero the law adds
  nothing and the flight is the recorded one (to 1e-9; `core/tests/coach.rs`).
- **Lead** (seconds): the same target moved earlier, the flare begun sooner (to first order: the pilot's own rate of
  change of attitude there, times the lead).
- **Hat** (per cent of travel, open loop): the rudder in a centreline correction.

Every manoeuvre's basis holds pitch, power and bank together. This was measured, not assumed: on the 179 ft
steep-turn sag, more back pressure with the bank left open loop made things worse (+2° of pitch: −194 ft, +4°: −236 ft:
the added pull steepened the bank), and with the bank held it fixed them (+2°: −103 ft, +4°: −43 ft). Where the bank
is held only for its feedback (the downwind, slow flight, stalls), moving it costs ten times as much.

The advice is what the corrected flight actually did, not what was commanded: for each hat, the mean change in pitch
attitude, bank or rpm over the middle half of the hat against the pilot's own flight (a power target the airplane
could not reach, full throttle already, is not advice). It is listed in order of time; changes under a quarter of
the largest in a group are left out.

### The search

- `core.coach(rows, shapes, coeffs)` flies the stretch on `Dual<8>` from a saved state, through the same step as the
  simulator, and returns after every tick the quantities graded (height above the runway, along and across, vertical
  speed, attitude, heading, true airspeed, altitude, angle of attack, crankshaft speed), their exact derivatives by
  each number, contact, and the controls as applied. `{ derivatives: false }` flies the same flight on `Dual<0>`
  (values bit-identical, `core/tests/coach.rs`).
- Every quantity the task grades is a constraint over its window, with a quarter of the tolerance kept as margin (the
  linearisation and the wire's rounding use some of it); a window that opens on reaching its band (the downwind's
  level-off, slow flight once established, the steep turn's bank) holds its first second to the band itself. Events
  move with the controls: the touchdown (height), the roll-out (wings within 5°) and the stall recovery (the angle of
  attack falling back through its value at the recorded recovery), each time's derivative minus the quantity's
  derivative over its rate.
- Each iteration: one rollout with derivatives; the smallest, smoothest change (the mean squared change of each target
  in units of its per-iteration cap, plus the squared differences of neighbouring hats) under a heavy penalty on every
  sample the linearisation puts outside its band, a few small normal-equation solves; then trials flown without
  derivatives, kept only if less out of band. A trust region caps each number per iteration (3° of attitude or bank,
  300 rpm, 0.5 s of lead).
- Continuation for large failures: the targets of samples out of band are moved a fraction `tau` of the way to the
  band; a failed step quarters `tau` (the targets come back to where the linearisation holds), a kept one doubles it.
  The search stops in band, or within the band less a smaller margin; the replay decides.
- Speed: the search starts at the stretch, not at tick 0. A live flight keeps a saved state every two seconds and the
  scorer's sample of every tick; the worker loads the nearest state at or before the stretch, and the corrected
  flight is scored by the same scorer resumed from the pilot's own samples up to the stretch. A verified link's
  replay keeps both in the worker. The worker runs one job at a time, beside the page.
- The corrected log is the controls the last rollout applied, rounded to the wire's thousandths, to the stretch's end;
  it is flown from the saved state, sealed with the fingerprint it ends on, and scored. The tests replay every
  corrected log from tick 0: the same fingerprint and the same result digest as the checkpointed scoring. A criterion
  the pilot's flight settled after the corrected log ends (the pattern's legs) is reported as not judged, not as broken.
- What the derivatives leave out: the discrete state (flaps, engine and systems updates, the touchdown record)
  advances on values. Against central differences of the whole flight they agree to 3.9 % of an entry open loop and
  15 % with holds (the held engine update fed back through the rpm law); the search only steers by them.

Results (2026-12-12; an M-series laptop with a load average of 30 to 35 from other agents' jobs, so every time is an
upper bound; Node, one core):

| Flight | Criterion | Before | After (replayed from tick 0, rescored) | Advice (abridged) | Iterations | Time |
|---|---|---|---|---|---|---|
| air work pilot, altitude target sinking 5 ft/s | steep turn left, altitude | −114 ft | −82 ft: pass | add 108 rpm by 33 s; +0.4° nose-up by 22 s | 1 (2 dual, 2 trials) | 10.8 s search, 2.4 s scoring |
| the same at 8 ft/s | steep turn left, altitude | −179 ft | −67 ft: pass | +1.1° nose-up by 22 s; add 177 to 201 rpm through the turn; 1° more left bank | 2 (3 dual, 2 trials) | 13.0 s search |
| keyboard pilot, flare from 2 m | landing, point | 488 ft past | 259 ft past: pass | 0.4° more nose-down 5 s before touchdown | 1 (1 dual, 2 trials) | 6.0 s in all |
| air work pilot, stick held back 3.6 s after the break | power-off stall, recovery | 4.03 s | 0.52 s: pass | 11° more nose-down by 3 s after the break, then 15° more nose-up by 6 s | 8 | 15.7 s search |
| air work pilot, 25 % less power in slow flight | slow flight, altitude | lowest 3,455 ft, below its band | 3,538 ft: pass | 1.5° nose-up and 344 rpm more by 3 s in | 2 | 15.9 s in all |
| keyboard pilot | pattern, downwind altitude | −124 ft | −99.9 ft: pass | +1.6° nose-up by 8 s; add 77 then 163 rpm | 6 (7 dual, 12 trials) | 132.6 s search (a 95 s stretch) |

Before this, the coach replayed the whole flight from tick 0 twice per request (to the stretch, and to verify) and
searched open-loop stick and throttle hats: the 114 ft sag took 66 to 100 s in Node and 200 s in a Chrome worker; the
179 ft sag was not fixed (best −108 ft); the landing took 77 to 93 s. The replay to the stretch is now at most 239
ticks from a saved state (0.1 s); a flight's saved states and samples cost one replay when the worker has neither
(7 to 24 s here for a 3 to 6 minute flight; a live flight has them already).

The ghost, checked in headless Chromium (SwiftShader) on the 179 ft sag's corrected flight: drawn on every frame
(`sim.inspect("aircraft").ghost`), no page errors, the pilot's aircraft sinking below it and the split timeline under
both.

The ghost's interface to a renderer is one field, `vehicle.ghost`: a vehicle-shaped pose `{ body, pitch, roll, yaw,
snapshot, alpha, tick }` (`web/checkride/ghost.js`); the WebGL renderer draws it translucent at constant alpha
(`web/layers/aircraft.js drawGhost`), and any renderer that draws the vehicle from `vehicle.body` (the WebGPU one
reads `vehicle.body` and `vehicle.snapshot` the same way) can draw it from `vehicle.ghost.body`.

What it does not do yet: the pattern's stretch is the whole downwind (95 s), so each rollout costs several seconds and
the search there takes minutes; the coach works on one criterion at a time; its advice is a target profile at three
or four instants, not a continuous instruction; and the landing's float is very sensitive (a fraction of a degree
moves the touchdown hundreds of feet), so its advice is true of this model but finer than a student can fly.
