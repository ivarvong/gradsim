// A position link above the pattern is a cruise, and it starts in trim. The documented eclipse link (docs/deeplinks.md:
// a C172 over Cleveland at 3000 m) used to open with the final approach's nose-up trim at 120 kt: hands off it reached
// +35 degrees of pitch and 37 kt within fourteen seconds. The page now solves the start with the core (spawn-trim.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadCore } from "../web/sim-host.js";
import { loadWorld, runwayEnd } from "../web/world.js";
import { trimCruise, handsOff } from "../web/spawn-trim.js";

const at = (p) => new URL(p, import.meta.url);
const bytes = async (path) => { const b = readFileSync(path); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const json = async (path) => JSON.parse(readFileSync(path, "utf8"));
const KT = 0.514444, FT = 0.3048, DEG = Math.PI / 180;
const regions = await json(at("../web/world/regions.json"));
const bkl = regions.regions.find((r) => r.id === "bkl");
const world = await loadWorld(at("../web/world/bkl/").pathname, bytes, json);
const core = await loadCore(readFileSync(at("../web/sim.wasm")));
core.setTerrainTile(world.tileBytes);
const { end } = runwayEnd(world.manifest, bkl.start.airport, bkl.start.runway);

/** Thirty seconds hands off: the altitude band (ft from the start), the pitch range (degrees) and the slowest airspeed (KIAS). */
function thirtySeconds(place, trim, throttle) {
  core.init(place);
  const h0 = core.get("altitude_msl"), wire = handsOff(core, trim, throttle), out = { low: 0, high: 0, pitchLow: 0, pitchHigh: 0, slowest: Infinity };
  for (let i = 0; i < 30 * 4; i++) {
    core.step(core.schema.tick_hz / 4, wire);
    const d = (core.get("altitude_msl") - h0) / FT, p = core.get("pitch") / DEG;
    out.low = Math.min(out.low, d); out.high = Math.max(out.high, d); out.pitchLow = Math.min(out.pitchLow, p); out.pitchHigh = Math.max(out.pitchHigh, p);
    out.slowest = Math.min(out.slowest, core.get("indicated_airspeed") / KT);
  }
  assert.equal(core.get("status"), 0);
  return out;
}

// The documented link: ?mode=flight&place=bkl&lat=41.4993&lon=-81.6944&h=3000, and the same point at other heights.
const cruiseAt = (hEllipsoid) => {
  const g = world.tile.ground(41.4993, -81.6944).height;
  return { lat: 41.4993, lon: -81.6944, heading: end.true_heading, spawn: { kind: "airborne", height: hEllipsoid - g, speed: 120 * KT } };
};

test("the old cruise spawn was out of trim: the final's trim at 120 kt pitches up and stalls", () => {
  const was = thirtySeconds(cruiseAt(3000), 0.10, 0.70);
  console.log(`before: altitude ${was.low.toFixed(0)}..${was.high.toFixed(0)} ft, pitch ${was.pitchLow.toFixed(1)}..${was.pitchHigh.toFixed(1)} deg, slowest ${was.slowest.toFixed(0)} KIAS`);
  assert.ok(was.pitchHigh > 30 && was.slowest < 40 && was.high > 400, "the defect as it was found in the browser");
});

test("a hands-off cruise spawn holds its altitude within 100 ft, and its pitch within 5 degrees, for 30 s", () => {
  for (const h of [800, 1500, 3000, 3600]) {
    const place = cruiseAt(h), t0 = performance.now();
    const solved = trimCruise(core, place), ms = performance.now() - t0;
    assert.deepEqual(trimCruise(core, place), solved, "the solve is deterministic");
    const now = thirtySeconds({ ...place, spawn: { ...place.spawn, speed: solved.speed } }, solved.trim, solved.throttle);
    console.log(`h ${h} m: ${(solved.speed / KT).toFixed(0)} KTAS, trim ${solved.trim}, throttle ${solved.throttle} (${ms.toFixed(0)} ms): altitude ${now.low.toFixed(0)}..${now.high.toFixed(0)} ft, pitch ${now.pitchLow.toFixed(1)}..${now.pitchHigh.toFixed(1)} deg, slowest ${now.slowest.toFixed(0)} KIAS`);
    assert.ok(now.low > -100 && now.high < 100, `altitude band ${now.low.toFixed(0)}..${now.high.toFixed(0)} ft at ${h} m`);
    assert.ok(now.pitchLow > -5 && now.pitchHigh < 5, `pitch ${now.pitchLow.toFixed(1)}..${now.pitchHigh.toFixed(1)} at ${h} m`);
    assert.ok(now.slowest > 70, `slowest ${now.slowest.toFixed(0)} KIAS at ${h} m`);
    assert.ok(solved.speed <= 120 * KT && solved.speed >= 90 * KT);
  }
});
