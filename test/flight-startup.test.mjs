import test from "node:test";
import assert from "node:assert/strict";
import { buffersOf, KINDS } from "../web/gfx/jobkinds.js";
import { attachModel, build } from "../web/lab/hero/aircraft/c172/build.js";
import { panelInputs } from "../web/lab/hero/aircraft/c172/cockpit/panel.js";
import { radioText } from "../web/lab/hero/aircraft/c172/cockpit/art.js";
import { attachWater, buildWaterField } from "../web/lab/hero/world/water-data.js";

const transfer = data => structuredClone(data, { transfer: [...buffersOf(data)] });

test("transferred aircraft keep their meshes, cockpit artwork and animated controls", async () => {
  const opts = { detail: 0.03, only: "panel|controls" };
  const generated = await KINDS.c172([opts]);
  const [received] = transfer(generated);
  assert.equal(generated[0].parts[0].positions.byteLength, 0);
  const model = attachModel(received), local = build(opts);
  assert.deepEqual(model.parts, local.parts);
  assert.equal(typeof model.meta.art, "function");
  const state = {
    controls: { pitch: 0.3, roll: -0.15, magnetos: "left" }, instruments: { airspeed: 65, rpm: 2200 },
    date: new Date("2026-12-20T18:54:42Z"), systems: { volts: 28, fuelGal: [12, 16], oilF: 190, oilPsi: 62, amps: -4 },
  };
  assert.deepEqual(model.pose(state), local.pose(state));
  assert.notDeepEqual(model.pose(state).needleAsi, model.pose({}).needleAsi);
});

test("the distant aircraft keeps its lights without constructing the cabin", async () => {
  const [far] = await KINDS.c172([{ detail: 0.03, only: "cabin", interior: "none" }]);
  assert.equal(far.parts.length, 0);
  assert.equal(far.stats.vertices, 0);
  assert.ok(far.lights.dome);
});

test("transferred water grids retain shore, level, depth and type samplers", async () => {
  const grid = { x0: 0, z0: 0, dx: 1, dz: -1 };
  const world = {
    terrain: { ...grid, cols: 4, rows: 4, heights: new Float32Array(16).fill(5), geoid: 0 },
    water: { ...grid, size: 4, mask: new Uint8Array(16), nodeFeature: new Uint16Array(16), features: [{ name: "lake", height: 3 }] },
  };
  world.water.mask[5] = 255;
  world.water.nodeFeature[5] = 1;
  const local = buildWaterField(world), received = attachWater(transfer(await KINDS.water(world)));
  for (const sample of ["sampleLevel", "sampleDepth", "sampleShore", "typeAt"]) {
    for (const xy of [[1, -1], [1.5, -1.2], [4, -7]]) assert.deepEqual(received[sample](...xy), local[sample](...xy));
  }
});

test("the panel distinguishes a localizer from FROM and the radios follow receiver power", () => {
  const nav = { mode: "ILS", flag: 1, freq: 109.1, valid: true, needle: .25, glideslope: .5, glideslopeValid: true };
  const state = { instruments: { nav }, snapshot: { static_indicated: 101325 }, date: new Date("2026-12-20T18:54:42Z") };
  assert.equal(panelInputs(state).clockS, 42 / 60 * 2 * Math.PI);
  assert.deepEqual(radioText(state), { dark: false, active: "109.10", flightLevel: "FL 000" });
  for (const [mode, valid, expected] of [["ILS", true, 3], ["ILS", false, 0], ["VOR", true, 2]]) {
    Object.assign(nav, { mode, valid });
    assert.equal(panelInputs(state).navFlag, expected);
  }
  assert.equal(radioText({ ...state, systems: { volts: 0 } }).dark, true);
  nav.freq = 0;
  assert.equal(radioText(state).active, "");
});

