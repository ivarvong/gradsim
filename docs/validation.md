# The validation table and the scoreboard

gradsim.com/validation shows every check the gate runs against a published figure. It serves static files that
check.sh writes, and no server computes anything.

## How a row gets there

1. A test prints one line per check. The fields are the item, the reference, the measured value, the tolerance, the
   outcome, the source, and the line of the test that declared it:

   ```
   VALIDATION | Stall flaps up, power off, forward c.g.: KCAS | 51.00 kt | 50.60 kt | 3 kt | PASS | 1981 Model 172P Information Manual p. ii, ... (NTSB docket item 40175286) | @ core/tests/c172_validation.rs:897
   ```

   Each language has a helper that prints these lines:
   - Rust uses `#[track_caller]` with `Location::caller()` in each test file's row helper (`check` in
     core/tests/c172_validation.rs, `within` in performance.rs, and so on).
   - JavaScript uses `test/support/validation-row.mjs`.
   - bake/verify.py prints them when `GRADSIM_VALIDATION_ROWS=1` is set.

   The outcome is one of PASS, MISS, CALIBRATION or CALIBRATION (off). Each test asserts the outcome it declares.
   That means a figure that crosses its tolerance in either direction stops the build until someone updates the row.
2. check.sh keeps each step's full output in out/:
   - core-tests.txt
   - kernel-tests.txt
   - node-test.txt
   - smoke.txt
   - verify.txt
3. `node scripts/validation.mjs` turns those lines into the files under web/validation/:
   - `validation.json` (format: `validation.schema.json`). For each row it finds:
     - its source documents (scripts/validation/sources.mjs), with the SHA-256 of any copy kept in docs/sources
     - the value kind (MEASURED, DERIVED, CHOSEN or ILLUSTRATIVE; README, "Value kinds")
     - whether the reference is recalled
     - its subsystem and dimension
     - the test function and its GitHub link at the commit
     - its flight, if the row has one
   - `history.json`: one entry per core build, holding each row's measured value and outcome. A second run of the
     same build replaces that build's entry. Commit this file with the core it describes.
   - `flights/*.json`: the tapes the page can fly again (below).

## Fly this row

A test that flies a `Session` can record a tape (core/tests/common, `Tape`). The tape holds:
- the terrain, the place and the spawn
- the scenario text
- every change of the 13 wire controls, with the tick it applies from
- the final tick and its fingerprint
- each reading, written as a sum or hypot of snapshot fields at given ticks

web/validation/fly.js flies the tape on the shipped wasm core and checks the fingerprint. It then computes each
reading again. test/validation-page.test.mjs does the same in node for every tape, so a tape that no longer matches
the core fails the gate.

### Short-field landing

Each of the nine C172P landing flights in `core/tests/qtg.rs` supplies two rows. Ground roll begins at
main-wheel touchdown. Total distance begins at the 50 ft crossing, interpolated between the two surrounding
control samples. The replay applies those weights to the total distance. Both measurements end at the same stop.

The simulated pilot follows the short-field sequence in the [172P manual, pp. 4-20–21](sources/ntsb-docket-40175286-cessna-172p-information-manual-pp-ii-4-20-4-21.pdf).
The sink-rate controller, pitch guard and brake ramp are modeling choices. The pilot gets the same gains
for every temperature and elevation and has no access to the distance targets. The test rejects an
unstabilized approach, touchdown with power, a nose-first or hard landing, a strike, or an incomplete stop.
The measured distances still use the original comparison limits. These results depend on the technique as
well as the airframe and runway models.

## The scoreboard: metrics from other tracks

The scoreboard has twelve dimensions:

| Dimension | Example metric |
|---|---|
| flight-dynamics | |
| systems | |
| weather | |
| rendering | image error against a path-traced reference |
| world | |
| sound | |
| sky | eclipse contact times |
| interface | |
| operations | |
| platform | |
| trust | |
| aircraft | |

Each dimension shows its validation rows and its metrics. A metric that has no validation row goes here, for example
the rendering and sky metrics above. To add a measurement:

1. Write a JSON file under `metrics/<dimension>/`. It holds one object in the format `gradsim.metric/1`
   (web/validation/metric.schema.json), or an array of them. Required fields:
   - `id`: `<dimension>.<name>`. Keep it stable, because the history keys on it.
   - `title`
   - `unit`
   - `better`: lower, higher or target
   - `status`: PASS, MISS, INFO or PENDING
   - `value`
   - `kind`
   - `measured_by.script`

   Add `reference.source.text` whenever there is a pass mark.
2. Run your measuring script from check.sh, or by hand and then commit its output.
3. scripts/validation.mjs checks each file and refuses one that does not fit. It then places the metric on its
   dimension.

A placeholder for a metric that is not measured yet goes in `metrics/planned.json` with status PENDING. Remove the
placeholder when the real metric arrives under the same id.

The emitter computes the trust metrics from the table itself:
- the share of recalled references
- the share of references whose document is kept with its hash
- the share of calibrations
- the share of rows located to a test line
