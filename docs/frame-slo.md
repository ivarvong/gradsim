# Frame budgets, error budgets and burn rate

What each feature may cost, how we know what it does cost, and what happens when it costs more. Numbers marked
**proposed** are for Ivar to choose; everything reads them from one place, so changing one is a one-line edit.

| Question | Where |
|---|---|
| What may each feature cost? | `web/gfx/frame-budget.data.js` (the only copy) |
| What does it cost now, in this tab? | Menu, Graphics, "Frame budget", or `?budget=1` |
| 60 or 120 on this Mac, and what is over? | `.venv/bin/python tools/baseline.py` |
| What does each feature allocate, without a GPU? | `node --expose-gc tools/webgpu/check.mjs` |
| Is this build worse than that one? | `tools/baseline.py --against out/baseline/<old>.json` |

## The budget

Every feature has a line for GPU ms, main-thread ms, GPU memory and JS memory, at 60 and 120 pictures a second, for
high, medium and low. At high and 2560x1600 the GPU lines add up to 15.0 ms of a 16.7 ms frame at 60, and to 7.5 ms of
8.3 at 120; the rest is headroom for the compositor and for clocks that move. The main thread gets half a frame (8 and
4 ms): the browser, input and garbage collection need the other half. `test/frame-budget.test.mjs` fails when the sums
do not fit, when a feature lacks a line, or when a GPU pass or drawer in the renderer's source belongs to no feature.

## What was over on the day this was written

GPU times are the last ones taken on a real GPU (2026-12-12, the lead's M3 Max, high, 2560x1600), before the renderer work of
20 and 21 December. Memory was counted on 2026-12-23. Nothing here was timed on the new code: `tools/baseline.py` is for that.

| Feature | Then | 60 budget | 120 budget |
|---|---|---|---|
| Clouds | 58.0 ms | 2.5 | 1.2 |
| Trees and grass | 14.3 ms in chase, 20.3 with clouds | 3.5 | 1.6 |
| Sky, water, lighting, lights and post together | 5.3 ms | 4.7 | 2.4 |
| Terrain | 1.5 ms in chase, 2.8 with clouds | 1.9 | 1.0 |
| Aircraft | 1.1 ms | 1.3 | 0.7 |
| Whole frame in chase, clear sky | 22.9 ms | 15.0 | 7.5 |

The clouds were timed on a busy machine: take 58 as "far over", not as a figure to the millisecond.

- **GPU memory:** 1,648 MB at 2560x1600. The largest are water (312), clouds (266), terrain (257) and the aircraft (228).
- **JS heap:** ground, roads and buildings still hold 450 MB after they are on the GPU, against a budget of 150.
- **A resolution step leaves about 90 MB** of old render targets for the garbage collector: `renderer.js` `resize()` destroys
  most of the old set, not all of the post chain's and the lighting's. The pacer steps more often when a frame is already late.
- **SR-71 flights keep the C172 loaded**, 343 MB of aircraft in place of 228.

## The service level

**Indicator:** pictures shown on time over pictures due. The target rate is fixed when the session starts. If two drawn
pictures are `dt` apart, `round(dt / T)` were due and all but one are late. It is a count, so seconds, sessions and
machines add up. A percentile does not: the mean of two sessions' p95 is nobody's p95. The target does not follow the
pacer, so a session that settles for 30 is late on half its pictures at 60.

**Good minutes**, beside it: a minute with 99 % on time and no gap over 100 ms. The first number hides one bad stall in
a long flight; this one does not.

**Objectives (proposed):** 99 % of pictures on time, over ten minutes of flying; 95 % of minutes good.

| Objective | Late pictures allowed in 10 min at 60 | at 120 | What it is like |
|---|---|---|---|
| 98 % | 720 | 1,440 | about one a second |
| **99 %** | 360 | 720 | one every two seconds at 60 |
| 99.5 % | 180 | 360 | one every three seconds |
| 99.9 % | 36 | 72 | one every seventeen seconds; a browser's own hitches may use it all |

**Burn rate** is the late share over the allowed share. At 1 the budget lasts exactly the period; at 10 it is gone in a
tenth of it. A window fires only when the long one and a short one (1/12 as long) are both over, as in Google's SRE
workbook ([Alerting on SLOs](https://sre.google/workbook/alerting-on-slos/)): the long one keeps a single hitch from
firing it, the short one lets it stop when the trouble does.

| Window (proposed) | Long | Short | Burn | Budget spent when it fires | For |
|---|---|---|---|---|---|
| fast | 30 s | 2.5 s | 10 | half | the pacer: give up resolution now |
| slow | 120 s | 10 s | 3 | three fifths | report it, name the feature |

**Who is charged.** A late picture with a GPU or main-thread sample is charged to the feature furthest over its own line.
If every feature was inside its line it is charged to "Outside the game" (the browser, another program, a clock change),
or to "Not measured" when that picture had no sample. GPU passes overlap on Apple's chips, so a pass is charged how far
it moves the end of the frame, and the charges add up to the GPU's busy time.

## How many pictures before we may say anything

- **A window** stays silent until it holds enough pictures for ten late ones at its threshold: 100 due for the fast
  one (1.7 s at 60), 334 for the slow one.
- **Two builds.** To tell burn 1 from burn 2 (two-sided 5 %, power 80 %) takes 2,319 independent pictures in each
  build. Late pictures come in bunches, and bunches of four need four times as many: 9,273, or 2.6 minutes at 60.
  Burn 1 against 1.5 takes 7,750, and 31,000 in bunches of four.
- So a comparison needs at least 24 blocks of 5 s in each build, resamples whole blocks, and says **too few** instead
  of passing when it has less. It calls a build worse only if the 95 % interval of the difference is above zero and the
  burn went up by at least 0.25.
- **A release** is compared by session, not by picture: one slow laptop's 30,000 late pictures are one opinion. Compare
  within the same GPU family, tier and craft, with at least 24 sessions in each. Below that, say so and wait.

## The three uses

1. **In flight.** `?burn=1` lets the pacer step the resolution down when the fast window fires, in place of its own count
   of bad seconds. Off by default until it has flown on a real GPU against the present rule.
2. **In the checks.** `tools/baseline.py --against` fails a build that burns faster than the last, or whose feature went
   over its line. Main's own overruns are listed, not hidden.
3. **For a release.** Compare the new version's burn with the old one's over the same kinds of machine, and roll back on
   the fast window. This needs the telemetry change below.

## What records all the time, and what cannot

| | Every visitor's tab | On your own machine |
|---|---|---|
| Pictures due, late, good minutes | always, in memory | same |
| Main-thread ms by feature | always | same, plus a CPU profile |
| GPU ms by feature | one picture in four, where the browser gives timestamps | every pass, split by feature |
| GPU memory by feature | always (counted when a buffer or texture is made) | same |
| JS heap, total | Chrome and Edge only | all, by feature, from an allocation profile |
| Flight core's memory | always | same |
| Garbage collection pauses | no browser tells a page | from a trace, each pause |
| Long tasks, and whose script | Chrome and Edge 123+, 50 ms and up | same |

**CPU sampling for visitors** exists: the JS Self-Profiling API, in Chromium only and still experimental. It needs the
response header `Document-Policy: js-profiling`, and
[MDN](https://developer.mozilla.org/en-US/docs/Web/API/JS_Self-Profiling_API) advises short windows, not a profiler left
on. Our spans already say which feature; a sampler would say which function. Not turned on. **Allocation sampling** has no
page API in any browser, so it is local only. Long tasks come from
[Long Animation Frames](https://developer.chrome.com/docs/web-platform/long-animation-frames).

Nothing recorded leaves the tab. `?otlp=1` posts OpenTelemetry JSON to a collector on 127.0.0.1 and nowhere else;
`python3 tools/live_trace.py --otlp` is one.

## Proposed changes to visitors' telemetry (Ivar's decision; none is made)

`web/telemetry.js` sends percentiles for each 30 s, which cannot be added up, and drops every gap of 250 ms or more,
which are the worst ones. Proposed additions to the `perf` event, about 120 bytes each 30 s, no new identifiers:

| Field | Why |
|---|---|
| `hz`, `due`, `late` | the indicator itself, which adds up across sessions |
| `goodMin`, `minutes` | good minutes |
| `gaps250` | how many gaps of 250 ms or more, with the tab in view |
| `blame`, `blameLate` | the feature charged with most of the late pictures, and how many |
| `gpuMs`, `cpuMs`, `gpuMB` | the medians of the whole frame, and what we allocated |
| `renderer`, `adapter` | WebGPU or WebGL, and the GPU family WebGPU gives (`apple`, `metal-3`): the current field reads WebGL only |

With them, burn by release is two sums, never a mean of percentiles:

```sql
SELECT version, gpu_family, SUM(late) / SUM(due) / 0.01 AS burn, COUNT(DISTINCT session) AS sessions
FROM perf WHERE renderer = 'webgpu' AND hz = 60 GROUP BY version, gpu_family HAVING sessions >= 24
```

(Column names are for reading; Analytics Engine stores them as numbered blobs and doubles, and samples, so each sum
there is weighted by `_sample_interval`.)
