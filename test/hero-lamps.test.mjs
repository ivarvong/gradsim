// The WebGPU renderer's signal lights and landing lamp (web/lab/hero/world/lamps.js, airport-lights.js): what the page
// hands the shader. The picture itself is checked by cockpit_check.py and browser_check.py (--renderer hero).
import { test } from "node:test";
import assert from "node:assert/strict";
import { KIND, LAMP_FLOATS, SIGNAL_PEAK, WGSL, faaKind } from "../web/lab/hero/world/lamps.js";
import { KIND0, OPTICS } from "../web/lab/hero/world/luminaires.js";
import { BEAM_ORDER } from "../web/gfx/photometry.js";
import { createAirportLights } from "../web/lab/hero/world/airport-lights.js";

test("the lamp kinds do not overlap", () => {
  const faa = BEAM_ORDER.map(faaKind), optic = OPTICS.map((_, i) => KIND0 + i);
  const all = [KIND.lamp, KIND.sprite, KIND.surface, KIND.rotating, ...optic, ...faa, KIND.signal, KIND.landing];
  assert.equal(new Set(all).size, all.length);
});

test("the shader text is whole: no missing constant", () => {
  for (const [name, code] of Object.entries(WGSL)) assert.doesNotMatch(code, /undefined|NaN|\[object/, name);
  assert.ok(SIGNAL_PEAK.red < SIGNAL_PEAK.white, "a red stops short of the tone curve's way to white");
});

test("on the path the PAPI goes to the shader as two red and two white signals, full by day and 5 per cent at night", () => {
  const added = {}, lamps = { step: 0.3, add: (name, d) => { added[name] = d; return { update: (x) => { added[name] = x; } }; } };
  const red = [1, 0.03, 0.01], white = [1, 0.8, 0.6], shared = { lamps, env: { night: 0 } };
  const aims = [3.5, 3 + 1 / 6, 2 + 5 / 6, 2.5], units = aims.map((aim, i) => ({ index: i, aim, pos: [-8 * i, 0, 0], out: [0, 0, 1] }));
  const lights = { count: 0, kinds: [], beams: BEAM_ORDER.map((name) => ({ name })), lights: new Float32Array(0), aim: new Float32Array(0), colours: { red, white, green: [0, 1, 0.3] }, papi: [{ end: "16", units }] };
  const airport = createAirportLights({ objects: { airport: { lights } }, groundAt: () => 0 }, shared, null);
  const d = 1852, eye = [-12, d * Math.tan(3 * Math.PI / 180), d];
  const read = () => units.map((_, i) => Array.from(added["airport-papi"].subarray(i * LAMP_FLOATS, (i + 1) * LAMP_FLOATS)));
  airport.update({ eye });
  const day = read();
  assert.deepEqual(day.map((u) => u[12]), Array(4).fill(KIND.signal));
  assert.deepEqual(day.map((u) => (u[5] < 0.1 ? "red" : "white")), ["red", "red", "white", "white"]);
  assert.deepEqual(day.map((u) => Math.round(u[7])), [15000, 15000, 30000, 30000]);
  shared.env.night = 1; airport.update({ eye });
  assert.deepEqual(read().map((u) => Math.round(u[7])), [750, 750, 1500, 1500]);
});

test("the road cap and the signal's pixel ratio have a uniform each, and the cap leaves the PAPI and landing lamp alone", () => {
  assert.match(WGSL.sprite, /F\.res\.y \/ max\(U\.r\.w/); assert.doesNotMatch(WGSL.sprite, /U\.r\.z/);
  assert.match(WGSL.volume, /select\(1\.0, U\.r\.z, isOptic\(kind\)\)/); assert.doesNotMatch(WGSL.volume, /U\.r\.w/);
  for (const k of [KIND.signal, KIND.landing]) assert.ok(k >= KIND0 + OPTICS.length, "not a luminaire (isOptic)");
});
