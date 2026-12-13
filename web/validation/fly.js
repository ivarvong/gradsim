// "Fly this row": a validation flight flown again, here, on the shipped WebAssembly core. A tape
// (core/tests/common Tape, written by the Rust test that declared the row) holds where and how the flight began and
// every control the test held, tick for tick. This flies it through the same host the page uses (sim-host.js),
// reads the row's value from the snapshots exactly as the test said it read it, and compares the flight's final
// fingerprint with the one the test recorded natively: equal means the same flight, bit for bit.
import { loadCore } from "../sim-host.js";

/** The ticks and fields a tape's readings need: Map(tick -> Set(field)). */
export function neededReadings(tape) {
  const need = new Map();
  for (const r of tape.readings ?? []) {
    for (const t of r.terms) {
      if (!need.has(t.tick)) need.set(t.tick, new Set());
      need.get(t.tick).add(t.field);
    }
  }
  return need;
}

/** A reading's value from the fields taken at its ticks (`taken`: Map(tick -> { field: value })). */
export function evaluate(reading, taken) {
  const parts = reading.terms.map((t) => {
    const at = taken.get(t.tick);
    if (!at || !(t.field in at)) throw new Error(`no ${t.field} at tick ${t.tick}`);
    return (at[t.field] * t.mul) / t.div;
  });
  if (reading.op === "hypot") return Math.sqrt(parts.reduce((s, x) => s + x * x, 0));
  return parts.reduce((s, x) => s + x, 0);
}

/** Total ticks a tape flies. */
export const tapeTicks = (tape) => tape.rows.reduce((s, r) => s + r[0], 0);

/**
 * Fly a tape. `wasm`: the core's bytes (or an already loaded core from loadCore). `trace`: sample these snapshot
 * fields every `every` ticks for a plot. `onProgress(done, total)` is called between chunks, and `yieldEvery` ticks
 * the flight awaits `pause()` (a browser passes a frame wait so the page stays responsive).
 * Returns { build, fingerprint, expected, same, tick, readings: [{ item, value, recorded, diff }], trace }.
 */
export async function flyTape(tape, wasm, { trace = [], every = 30, onProgress, yieldEvery = 2400, pause } = {}) {
  if (tape.schema !== "gradsim.tape/1") throw new Error("not a gradsim tape: " + tape.schema);
  if (tape.vehicle !== "c172") throw new Error("only C172 tapes can be flown here, not " + tape.vehicle);
  const core = wasm?.schema ? wasm : await loadCore(wasm);
  const names = core.schema.vehicle_controls?.c172 ?? core.schema.controls;
  if (names.join() !== tape.controls.join()) throw new Error("this core's controls are not the tape's: " + names.join());
  core.setVehicle("c172");
  if (tape.terrain.kind !== "level") throw new Error("only level-ground tapes can be flown here");
  core.setTerrainLevel(tape.terrain.elevation);
  core.setScenario(tape.scenario);
  core.init({ lat: tape.at.lat, lon: tape.at.lon, heading: tape.at.heading, spawn: tape.spawn });
  let tick = core.get("tick");
  if (tick !== tape.start.tick) throw new Error(`the spawn is at tick ${tick}, the tape's at ${tape.start.tick}`);
  const need = neededReadings(tape), taken = new Map(), samples = [];
  const takeAt = () => {
    if (need.has(tick)) taken.set(tick, Object.fromEntries([...need.get(tick)].map((f) => [f, core.get(f)])));
    if (trace.length && tick % every === 0) samples.push([tick, ...trace.map((f) => core.get(f))]);
  };
  takeAt();
  const stops = [...need.keys()].sort((a, b) => a - b);
  const total = tapeTicks(tape);
  let sinceYield = 0;
  for (const [n, ...wire] of tape.rows) {
    let left = n;
    while (left > 0) {
      // Step to the next tick something is read at (a reading, a trace sample, or the row's end).
      const nextStop = stops.find((s) => s > tick) ?? Infinity;
      const nextSample = trace.length ? (Math.floor(tick / every) + 1) * every : Infinity;
      const k = Math.min(left, nextStop - tick, nextSample - tick);
      core.step(k, wire);
      tick += k;
      left -= k;
      sinceYield += k;
      takeAt();
      if (sinceYield >= yieldEvery) {
        sinceYield = 0;
        onProgress?.(tick - tape.start.tick, total);
        if (pause) await pause();
      }
    }
  }
  onProgress?.(total, total);
  const fingerprint = core.fingerprint();
  const readings = (tape.readings ?? []).map((r) => {
    const value = evaluate(r, taken);
    return { item: r.item, value, recorded: r.value, diff: r.value === null ? null : value - r.value };
  });
  return { build: core.build, fingerprint, expected: tape.end.fingerprint, same: fingerprint === tape.end.fingerprint && tick === tape.end.tick, tick, readings, trace: { fields: ["tick", ...trace], samples } };
}
