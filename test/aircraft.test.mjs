// Aircraft assets, materials, cockpits and views: the baked SR-71 model (format, scale, parts), the material model's
// equations, the SR-71 state interface and plume, the cockpit's geometry and atlas, look-around.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { parseModel, decodeVertex, octDecode, chooseLevel, hingeMatrix, gpuBytes } from "../web/gfx/model.js";
import { dGGX, vSmith, fSchlick, envBRDF, specularOcclusion } from "../web/gfx/model.js";
import { hung } from "../web/lab/hero/aircraft/sr71/rig.js";
import { EYE } from "../web/lab/hero/aircraft/sr71/cockpit.js";
import { readSr71, plume, isa, animateTowards, SR71_FIELDS } from "../web/aircraft/sr71.js";
import { scaffoldBody, SR71_EYE_BODY, SR71_PILOT, SR71_CONTACT_Z, SR71_MAINS_X, visualAircraft, scaffolded, FRAMING } from "../web/camera.js";
import { CORE_EYE, GEAR_DRAWN } from "../web/aircraft/c172-geometry.js";
import { packAtlas, addInstrument, c172Cockpit, sr71Cockpit, facesClear } from "../web/aircraft/cockpit.js";
import { C172_PANEL } from "../web/aircraft/panel-layout.js";
import { look, recentre, looksAround } from "../web/camera.js";
import * as FACES from "../web/aircraft/sr71.js";

const manifest = JSON.parse(readFileSync(new URL("../web/aircraft/aircraft.json", import.meta.url)));
const bytes = readFileSync(new URL("../web/aircraft/" + manifest.sr71.file, import.meta.url));
const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
const model = parseModel(buffer);
const FT = 0.3048;

test("the SR-71 model file is the one the manifest names, by SHA-256, and under the 3 MB budget", () => {
  assert.equal(createHash("sha256").update(bytes).digest("hex"), manifest.sr71.sha256);
  assert.ok(manifest.sr71.file.includes(manifest.sr71.sha256.slice(0, 12)));
  assert.ok(bytes.length < 3e6, bytes.length);
  assert.equal(gpuBytes(model), model.levels.reduce((s, l) => s + l.vertices * 12 + l.triangles * 6, 0));
});

test("levels of detail get coarser, every index is in range, every part and material is named", () => {
  const h = model.header;
  let last = Infinity;
  for (const l of model.levels) {
    assert.ok(l.triangles < last); last = l.triangles;
    assert.ok(l.vertices < 65536);
    for (const i of l.indices) assert.ok(i < l.vertices);
    for (let k = 0; k < l.vertices; k += 97) {
      const v = decodeVertex(h, l, k);
      assert.ok(v.material < h.materials.length && v.part < h.parts.length);
      assert.ok(Math.abs(Math.hypot(...v.normal) - 1) < 1e-6);
      assert.ok(v.occlusion >= 0 && v.occlusion <= 1);
    }
  }
  assert.ok(model.levels[0].triangles <= 30000, "level 0 within its triangle budget");
});

test("the model's size matches the flight manual's dimensions (length, span, height) within 0.1 m", () => {
  const l = model.levels[0], h = model.header, lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
  const chute = h.parts.indexOf("chute");
  for (let k = 0; k < l.vertices; k++) {
    const v = decodeVertex(h, l, k);
    if (v.part === chute) continue;
    for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i], v.pos[i]); hi[i] = Math.max(hi[i], v.pos[i]); }
  }
  // Body axes: x length, y span; height from the wheels' contact (z = gear contact) to the top of the fins.
  assert.ok(Math.abs(hi[0] - lo[0] - 107.4 * FT) < 0.1, hi[0] - lo[0]);
  assert.ok(Math.abs(hi[1] - lo[1] - 55.6 * FT) < 0.1, hi[1] - lo[1]);
  assert.ok(Math.abs(h.gear_contact_body.main[2] - lo[2] - 18.5 * FT) < 0.1, h.gear_contact_body.main[2] - lo[2]);
  assert.ok(Math.abs(2 * h.gear_contact_body.main[1] - 16.67 * FT) < 0.035, "tread");   // 61-7976 measures 5.112 m between the legs' middles, 3 cm over the book (docs/sr71-photogrammetry.md)
});

test("the page's copy of the SR-71's pilot and contact height is the baked model's", () => {
  const eye = hung(EYE);   // the WebGPU model's pilot, x forward, y up, z right
  [eye[0], eye[2], -eye[1]].forEach((v, i) => assert.ok(Math.abs(v - SR71_PILOT[i]) < 2e-3, `the pilot's eye, axis ${i}: ${v}`));
  assert.ok(Math.abs(model.header.gear_contact_body.main[2] - SR71_CONTACT_Z) < 2e-3); assert.ok(Math.abs(model.header.gear_contact_body.main[0] - SR71_MAINS_X) < 2e-3);
});

test("octahedral normals decode to unit vectors pointing the right way", () => {
  for (const [x, y] of [[0, 0], [0.5, 0.2], [-0.9, 0.05], [0.3, -0.8]]) assert.ok(Math.abs(Math.hypot(...octDecode(x, y)) - 1) < 1e-9);
  assert.deepEqual(octDecode(0, 0).map((v) => Math.round(v)), [0, 0, 1]);
  assert.ok(octDecode(1, 0)[0] > 0.99);
});

test("hinge matrices rotate about their line and leave points on it fixed", () => {
  const m = new Float32Array(16), p = [1, 2, 3];
  hingeMatrix(m, 0, p, [0, 1, 0], 0.7);
  const at = (q) => [0, 1, 2].map((i) => m[i] * q[0] + m[4 + i] * q[1] + m[8 + i] * q[2] + m[12 + i]);
  for (const q of [p, [1, 5, 3]]) at(q).forEach((v, i) => assert.ok(Math.abs(v - q[i]) < 1e-5));
  hingeMatrix(m, 0, p, [0, 1, 0], 0, null, 0);
  at([9, 9, 9]).forEach((v, i) => assert.ok(Math.abs(v - p[i]) < 1e-6), "scale 0 collapses to the hinge point");
});

test("levels of detail by screen size: fine close up, coarse far away", () => {
  assert.equal(chooseLevel(32.7, 40, 1000), 0);
  assert.equal(chooseLevel(32.7, 200, 1000), 1);
  assert.equal(chooseLevel(32.7, 2000, 1000), 2);
});

test("GGX integrates to one over the hemisphere (projected), Smith visibility and Fresnel limits", () => {
  for (const r of [0.2, 0.5, 0.8]) {
    let s = 0; const N = 20000;
    for (let i = 0; i < N; i++) { const mu = (i + 0.5) / N; s += dGGX(mu, r) * mu * 2 * Math.PI / N; }
    assert.ok(Math.abs(s - 1) < 0.01, `r ${r}: ${s}`);
  }
  assert.ok(Math.abs(fSchlick(0.04, 1) - 0.04) < 1e-12 && Math.abs(fSchlick(0.04, 0) - 1) < 1e-12);
  // V = G / (4 NoL NoV) and G <= 1.
  for (const [nv, nl, r] of [[0.9, 0.8, 0.3], [0.2, 0.5, 0.7]]) assert.ok(vSmith(nv, nl, r) * 4 * nv * nl <= 1 + 1e-9);
  // The environment BRDF: scale + bias <= 1, and for a smooth surface at normal incidence nearly F0 alone.
  for (const [nv, r] of [[1, 0.05], [0.5, 0.5], [0.1, 0.9]]) { const [a, b] = envBRDF(nv, r); assert.ok(a + b <= 1.01 && a >= 0 && b > -0.001, [a, b]); }   // the fit dips a hair under 0 at grazing
  assert.ok(envBRDF(1, 0.05)[0] > 0.9);
  assert.equal(specularOcclusion(1, 1, 0.5), 1);
  assert.ok(specularOcclusion(0.5, 0.2, 0.5) < 0.3);
});

test("SR-71 state: Mach, KEAS and inlet temperature derived by the cited relations until the core has them", () => {
  const h = 24384, atm = isa(h);
  assert.ok(Math.abs(atm.T - 216.65) < 1e-9);
  const tas = 3.2 * Math.sqrt(1.4 * 287.053 * atm.T);
  const sr = readSr71({ altitude: h, true_airspeed: tas, throttle: 1, contacts: 0, agl: h });
  assert.ok(Math.abs(sr.mach - 3.2) < 1e-9);
  assert.equal(sr.source.mach, "derived");
  // Stagnation temperature at Mach 3.2 at 80,000 ft: 216.65 (1 + 0.2 x 10.24) - 273.15 = 387 C (the SR-71's limit is 427).
  assert.ok(Math.abs(sr.cit - (216.65 * 3.048 - 273.15)) < 1e-6);
  // Spikes: forward to Mach 1.6, then aft about 1-5/8 in per 0.1 Mach, 26 in in all (flight manual, "Spikes").
  assert.ok(Math.abs(sr.left.spike - 26) < 1e-9);
  assert.equal(readSr71({ true_airspeed: 100 }).left.spike, 0);
  assert.equal(sr.gear, 0);
  // A snapshot field by name wins over the derived value.
  const s2 = readSr71({ mach: 2.5, keas: 400, gear: 0, afterburner_left: 0.5 });
  assert.equal(s2.mach, 2.5); assert.equal(s2.source.mach, "snapshot"); assert.equal(s2.left.afterburner, 0.5);
  for (const names of Object.values(SR71_FIELDS)) assert.ok(names.length >= 1);
});

test("shock cells: none for a subsonic jet, spacing by Prandtl and Pack for a supersonic one", () => {
  assert.equal(plume(1.5, 1, 1.56).cells, 0);
  const p = plume(4, 1, 1.56);
  const mj = Math.sqrt(2 / 0.3 * (4 ** (0.3 / 1.3) - 1));
  assert.ok(Math.abs(p.mj - mj) < 1e-12 && p.mj > 1.5);
  assert.ok(Math.abs(p.spacing - 1.306 * 1.56 * Math.sqrt(mj * mj - 1)) < 1e-12);
  assert.ok(p.length > p.spacing * p.cells);
  assert.ok(plume(4, 1, 1.56, 0.05).brightness < p.brightness, "thin air: a fainter plume");
  assert.equal(animateTowards(0, 1, 2, 8), 0.25);
});

test("scaffolding: the SR-71 on the Cessna's physics keeps its attitude and stands on the same contact plane", () => {
  const body = { eye: Float64Array.from([10, 20, -5]), fwd: Float64Array.from([1, 0, 0]), right: Float64Array.from([0, 1, 0]), down: Float64Array.from([0, 0, 1]) };
  const out = { eye: new Float64Array(3), fwd: new Float64Array(3), right: new Float64Array(3), down: new Float64Array(3) };
  scaffoldBody(body, out);
  // Cessna: the drawn origin = eye - CORE_EYE, its wheels GEAR_DRAWN below. SR-71: its wheels 1.90 below its own origin.
  const contact = -5 - CORE_EYE[2] + GEAR_DRAWN.main[2], cg = contact - SR71_CONTACT_Z;
  assert.ok(Math.abs(out.eye[2] - (cg + SR71_EYE_BODY[2])) < 1e-9);
  assert.ok(Math.abs(out.eye[0] - (10 - CORE_EYE[0] + SR71_EYE_BODY[0])) < 1e-9);
  const P = (q) => new URLSearchParams(q);
  assert.equal(visualAircraft(P("visual=sr71")), "sr71"); assert.equal(visualAircraft(P("vehicle=sr71")), "sr71"); assert.equal(visualAircraft(P("")), "c172");
  assert.equal(scaffolded(P("visual=sr71")), true); assert.equal(scaffolded(P("vehicle=sr71")), false);
});

test("cockpits: atlases fit, instruments sit in front of the eye, face UVs inside their own cells", () => {
  for (const [def, eye] of [[c172Cockpit("low"), [0.10, 0, -0.29]], [sr71Cockpit(SR71_PILOT), SR71_PILOT]]) {
    const [W, H] = def.atlas.size;
    assert.ok(W <= 1024 && H <= 1024);
    const cells = Object.values(def.atlas.cells);
    for (let i = 0; i < cells.length; i++) for (let j = i + 1; j < cells.length; j++) {
      const a = cells[i], b = cells[j];
      assert.ok(a.x + a.size <= b.x || b.x + b.size <= a.x || a.y + a.size <= b.y || b.y + b.size <= a.y, "cells overlap");
    }
    const v = def.geometry.v;
    for (let k = 0; k < v.length; k += 9) {
      assert.ok(v[k] > eye[0] - 0.6, "geometry ahead of (or beside) the eye");
      if (v[k + 8] === 1) assert.ok(v[k + 6] >= 0 && v[k + 6] <= 1 && v[k + 7] >= 0 && v[k + 7] <= 1);
    }
    if (def.id === "sr71") {
      assert.ok(def.geometry.idx.length / 3 < 6000, "SR-71 cockpit triangles within budget");
      assert.ok(def.geometry.v.length / 9 < 65535, "SR-71 cockpit vertices fit a 16-bit index");
    }
    const verts = def.geometry.v.length / 9;
    for (let i = 0; i < def.geometry.idx.length; i += 97) assert.ok(def.geometry.idx[i] < verts, "index in range");
  }
  const g = { v: [], idx: [], add(p, n, uv, m) { this.v.push(...p, ...n, ...uv, m); return this.v.length / 9 - 1; }, fan() {}, strip() {} };
  addInstrument(g, { c: [1, 0, 0], u: [0, 1, 0], w: [0, 0, 1], n: [-1, 0, 0], d: 0.08, cell: { x: 256, y: 0, size: 256 }, atlasSize: [1024, 512] });
  const us = []; for (let k = 0; k < g.v.length; k += 9) if (g.v[k + 8] === 1) us.push(g.v[k + 6]);
  assert.ok(Math.min(...us) >= 0.25 - 1e-9 && Math.max(...us) <= 0.5 + 1e-9);
  assert.deepEqual(packAtlas([{ id: "a", size: 256 }, { id: "b", size: 128 }], 256).size, [256, 512]);
  // The avionics well is the only place a radio or CDI may draw. It stays clear of the six-pack.
  assert.equal(C172_PANEL.radiosClear(), true);
  assert.ok(c172Cockpit("low").geometry.v.some((v, i) => i % 9 === 8 && v === 4), "the Cessna has yokes");
});

test("Cessna cockpit: every LOD leaves the six-pack, tachometer and trim clear, and the desktop mesh is the dense one", () => {
  const expect = { low: [5000, 20000], medium: [20000, 80000], high: [280000, 500000] };
  for (const lod of ["low", "medium", "high"]) {
    const n = c172Cockpit(lod).geometry.idx.length / 3;
    const clear = facesClear(lod);
    assert.equal(clear.ok, true, `${lod} covers ${clear.blocked.join(",")}`);
    assert.ok(n >= expect[lod][0] && n < expect[lod][1], `${lod} has ${n} triangles`);
  }
});

test("every SR-71 panel instrument has a face, a needle and a redraw key", () => {
  for (const [id] of FACES.SR71_PANEL) {
    if (id === "altimeter") continue;          // the Cessna's altimeter face, shared
    assert.equal(typeof FACES.FACES[id], "function", id); assert.equal(typeof FACES.LIVE[id], "function", id); assert.equal(typeof FACES.KEYS[id], "function", id);
  }
});

test("look-around stays within the head's limits and recentres; orbit wraps; only the upper screen looks", () => {
  let v = { mode: "cockpit", yaw: 0, pitch: 0 };
  for (let i = 0; i < 100; i++) v = look(v, 50, 50);
  assert.ok(v.yaw <= 2.36 && v.pitch >= -0.96);
  for (let i = 0; i < 200; i++) v = recentre(v, FRAMING.c172.rest, 1 / 60);
  assert.equal(v.yaw, FRAMING.c172.rest.yaw); assert.equal(v.pitch, FRAMING.c172.rest.pitch);
  let c = { mode: "chase", yaw: 3.1, distance: 16, height: 3.5 };
  c = look(c, -100, 0);
  assert.ok(c.yaw >= -Math.PI && c.yaw <= Math.PI);
  c = look(c, 0, 10000); assert.ok(c.height / c.distance <= Math.tan(80 * Math.PI / 180) + 1e-9);
  assert.equal(looksAround("cockpit", 100, 400), true); assert.equal(looksAround("cockpit", 500, 400), false); assert.equal(looksAround("eye", 100, 400), false);
});
