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

For a failed criterion the coach supports (steep-turn altitude; landing sink rate, touchdown point and centreline),
"What would have fixed it?" searches for the smallest change to the pilot's own controls that passes it, and shows it
replayed and rescored, with its trace dashed on the timeline and "Watch the corrected flight" / "Watch mine".

- The change is a few hats in time (eight: four on each of two controls) over the stretch that matters: the steep
  turn from its roll-in to its roll-out on the stick and the throttle; the last twelve seconds before touchdown on the
  stick and the throttle (sink, point) or the ailerons and rudder (centreline).
- `core/src/c172/coach.rs` flies the stretch on `Dual<8>` from the recorded state, through the same step as the
  simulator, and returns after every tick the quantities graded (height above the runway, along and across, vertical
  speed, attitude, true airspeed, altitude) with their exact derivatives by each hat's height (`sim_coach`). The
  touchdown moves with the controls: its time's derivative is minus the height's derivative over the sink rate.
- Each iteration: one dual rollout, then the minimum of the change's size (its squared change summed over the ticks)
  plus a heavy penalty on every sample the linearisation puts outside its band (or near its edge), solved as a small
  normal-equation system; a step is kept only if the flight it gives is less out of band (halved up to five times;
  no control moves more than 0.15 of its travel per iteration). Every quantity the task grades is constrained, not
  only the failed one.
- The result is rounded to the wire's thousandths, written as a log that ends at the stretch's end (the pilot's later
  controls flown open loop from another state would be another flight), replayed by the core, and scored by the
  scorer. "Fixed" is that verdict.
- What the derivatives leave out: the discrete state (flaps, engine and systems updates, the touchdown record)
  advances on values, as `grad` does. Against central differences of the whole flight the derivatives agree to
  3.9 % at worst (`core/tests/coach.rs`).

Results (2026-12-12, an M-series laptop shared with other heavy jobs; the times are upper bounds):

| Flight | Criterion | Before | After (replayed, rescored) | Change (rms of travel) | Iterations | Time |
|---|---|---|---|---|---|---|
| air work pilot, altitude sinking 5 ft/s in the turns | steep turn left, altitude | -114 ft | -98.8 ft: pass, nothing else in the task broken | pitch 0.9 %, throttle 5.7 % over 36 s | 2 | Node 66 s; Chrome main thread 52.9 s; Chrome worker beside the drawing page 200.7 s |
| keyboard pilot, flare from 2 m | landing, point | 488 ft past | 63 ft past: pass | pitch 0.23 %, throttle 0.19 % over 15 s | 1 | Node 77 s |
| keyboard pilot (auto-rudder) | landing, centreline | 8.9 ft right | 1.95 ft right: pass | roll 0.15 %, yaw 0.08 % over 15 s | 1 | Chrome main thread 64.1 s |

Most of each time is the two plain replays of the whole flight (to the stretch's start, and the corrected flight's
verification), not the search: one dual rollout of the 36 s steep turn takes about 2 s. Chrome and Node give the same
corrected flights bit for bit.

What it does not do yet: a steep turn sagging 179 ft (the air work pilot at 8 ft/s) comes back to -108 ft after eight
iterations and stops, not fixed (the altitude responds to the stick through the phugoid and the throttle saturates;
the penalty search with a trust region is slow there). The landing's float is very sensitive: a fraction of a percent
of stick moves the touchdown hundreds of feet, so its "fix" is a real answer about this model but not advice a
student could fly. The corrected flight is shown on the timeline beside the pilot's and replayed in the same view in
turn ("Watch the corrected flight", "Watch mine"); there is no split-screen view.
