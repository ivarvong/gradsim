import test from "node:test";
import assert from "node:assert/strict";
import { buffersOf, KINDS } from "../web/gfx/jobkinds.js";
import { attachModel, build } from "../web/lab/hero/aircraft/c172/build.js";
import { panelInputs } from "../web/lab/hero/aircraft/c172/cockpit/panel.js";
import { radioText } from "../web/lab/hero/aircraft/c172/cockpit/art.js";
import { instrumentState } from "../web/aircraft/c172-faces.js";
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

test("both panels distinguish a localizer from FROM and the radios follow receiver power", () => {
  const nav = { mode: "ILS", flag: 1, freq: 109.1, valid: true, needle: .25, glideslope: .5, glideslopeValid: true };
  const state = { instruments: { nav }, snapshot: { static_indicated: 101325 }, date: new Date("2026-12-20T18:54:42Z") };
  assert.equal(panelInputs(state).clockS, 42 / 60 * 2 * Math.PI);
  assert.deepEqual(radioText(state), { dark: false, active: "109.10", flightLevel: "FL 000" });
  for (const [mode, valid, expected] of [["ILS", true, 3], ["ILS", false, 0], ["VOR", true, 2]]) {
    Object.assign(nav, { mode, valid });
    assert.equal(panelInputs(state).navFlag, expected);
    assert.equal(instrumentState(state.instruments)[21], expected);
  }
  assert.equal(radioText({ ...state, systems: { volts: 0 } }).dark, true);
  nav.freq = 0;
  assert.equal(radioText(state).active, "");
});

test("WebGL keeps the C172's actual seat, shell, instrument geometry, artwork and pose tree", async () => {
  const { VERT_BYTES, packVertices } = await import("../web/lab/hero/aircraft/geom/pack.js");
  const { SURFACE } = await import("../web/aircraft/c172-batches.js");
  const { c172State } = await import("../web/aircraft/c172-state.js");
  const detail = 0.1;
  const data = transfer(await KINDS.cockpit(detail));
  const { vertices, indices, opaque, ...rig } = data;
  const full = build({ detail, only: "^(panel|controls|cabin|fuselage|prop)$" });
  const { blockedInstruments } = await import("../web/aircraft/c172-sight.js");
  assert.deepEqual(blockedInstruments(full.parts), []);
  // A fixed opaque obstruction directly ahead of the pilot must be detected.
  assert.ok(blockedInstruments([{ group: "interior", positions: [0.25, 2, 0, 0.25, -2, -2, 0.25, -2, 2], indices: [0, 1, 2] }]).includes("asi"));
  const model = attachModel(rig);
  assert.equal(model.meta.art, full.meta.art);
  assert.equal(typeof model.meta.art, "function");
  const state = c172State({
    controls: { roll: 0.25, throttle: 0.15, flaps: 2/3, magnetos: "both" },
    snapshot: { flap_left: 9, flap_right: 11 }, readings: { airspeed: 85, altitude: 6200, bank: 17 },
  }, true);
  assert.equal(state.flapNotch, 2);
  assert.equal(panelInputs(state).flapPointer.toFixed(3), "0.333");
  assert.deepEqual(model.pose(state), full.pose(state));
  // The panel owns both parts. A second assembly used to overwrite their
  // travel in controls.js, leaving the selector short of its printed marks.
  const pose = model.pose(state);
  const travel = 2.1 * 0.0254 / Math.cos(6 * Math.PI / 180);
  for (const [part, fraction] of [["flapLever", 2/3], ["flapPointer", 1/3]]) {
    assert.ok(Math.abs(Math.hypot(...pose[part].slice(12, 15)) - travel * fraction) < 1e-7);
    assert.ok(pose[part][13] < 0);
  }
  const ids = new Set();
  let offset = 0, solid = 0, glass = opaque;
  for (const part of full.parts) {
    if (part.group !== "interior" && !["fuselage", "doorL", "doorR", "baggageDoor", "spinner"].includes(part.name)) continue;
    const pose = model.parts.findIndex(p => p.name === part.name) + 1;
    const count = part.positions.length / 3;
    const original = new Uint8Array(packVertices(part.positions, part.normals, part.uvs, part.ids));
    for (let i = 0; i < count; i++) {
      const k = (offset + i) * VERT_BYTES;
      for (let j = 0; j < 30; j++) assert.equal(vertices[k + j], original[i * VERT_BYTES + j]);
      assert.equal(vertices[k + 30], pose);
      ids.add(vertices[k + 31]);
    }
    for (const index of part.indices) assert.equal(indices[part.transparent ? glass++ : solid++], index + offset);
    offset += count;
  }
  assert.equal(solid, opaque);
  assert.equal(glass, indices.length);
  assert.equal(offset * VERT_BYTES, vertices.length);
  assert.deepEqual(ids, new Set(Object.values(SURFACE)));
});
