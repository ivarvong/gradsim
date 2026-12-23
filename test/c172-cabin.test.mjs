import test from "node:test";
import assert from "node:assert/strict";
import { buildData } from "../web/lab/hero/aircraft/c172/build.js";
import { pad, wallFrame } from "../web/lab/hero/aircraft/c172/cockpit/cabin-kit.js";
import { ventFrame } from "../web/lab/hero/aircraft/c172/cockpit/vent.js";
import { skinY, skinZ, fromPage } from "../web/lab/hero/aircraft/c172/lines.js";
import { Part, IN, cross, dot, sub, mad, mul, len, toFrame, DEG } from "../web/lab/hero/aircraft/geom/kernel.js";
import { CORE_EYE } from "../web/aircraft/c172-geometry.js";
import { FRAMING, viewCamera } from "../web/camera.js";

const build = detail => buildData({ only: "^(cabin|wing)$", detail });
const desktop = build(1);
const part = (model, name) => model.parts.find(p => p.name === name);
const point = (xyz, i) => xyz.subarray(3 * i, 3 * i + 3);

// Intersect the actual triangles, including back-face culling. Return the
// closest visible surface, so a wall intruding into a vent also fails.
function cast(model, name, eye, dir) {
  const { positions, indices, ids } = part(model, name);
  let distance = Infinity, material;
  for (let i = 0; i < indices.length; i += 3) {
    const a = point(positions, indices[i]);
    const ab = sub(point(positions, indices[i + 1]), a), ac = sub(point(positions, indices[i + 2]), a);
    const h = cross(dir, ac), det = dot(ab, h);
    if (det <= 1e-12) continue;
    const s = sub(eye, a), u = dot(s, h) / det;
    if (u < -1e-6 || u > 1.000001) continue;
    const q = cross(s, ab), v = dot(dir, q) / det;
    if (v < -1e-6 || v + u > 1.000001) continue;
    const t = dot(ac, q) / det;
    if (t >= 0 && t < distance) {
      distance = t;
      material = model.materials[ids[4 * indices[i]]].name;
    }
  }
  return { distance, material };
}

test("both ventilators sit on the liner and have an unobstructed recessed throat", () => {
  for (const side of [-1, 1]) {
    const f = ventFrame(side), dir = mul(f.z, -1);
    for (const x of [-0.027, 0, 0.027]) for (const y of [-0.015, 0.015]) {
      const hit = cast(desktop, "cabin", toFrame(f, [x, y, 0.01]), dir);
      assert.ok(hit.distance > 0.01 && hit.distance < 0.09, JSON.stringify({ side, x, y, hit }));
    }
    for (const x of [-0.012, 0, 0.012]) for (const y of [-0.005, 0.005]) {
      const hit = cast(desktop, "cabinTrim", toFrame(f, [x, y, 0.08]), dir);
      assert.equal(hit.material, "cavity");
      assert.ok(hit.distance > 0.07);
    }
  }
});

test("closed door clearances are backed by rubber and the rear panes have separate posts", () => {
  for (const side of [-1, 1]) {
    const sample = (fs, wl) => {
      const w = wallFrame(fs, wl, side);
      return cast(desktop, "cabin", mad(w.o, w.z, 0.05), mul(w.z, -1));
    };
    for (const fs of [37, 40, 45, 50, 55, 60]) assert.equal(sample(fs, 28.9).material, "rubber");
    for (const wl of [14, 18, 22, 26]) {
      assert.equal(sample(64.6, wl).material, "rubber");
      assert.equal(sample(28.6 + Math.max(0, wl - 14.2) * 0.3125, wl).material, "rubber");
    }
    // The post between the side pane and the wrap-round pane leans, as measured (lines.js OPENINGS): FS 94 at WL 22, 91.3 at WL 25.
    for (const wl of [22, 23.5, 25]) assert.equal(sample(93.9 - 0.86 * (wl - 22), wl).material, "cabTrim");
    assert.equal(sample(47, 22).material, undefined);
  }
});

test("wing roots stay within the wall thickness and upholstery and mouldings face outward", () => {
  for (const model of [desktop, build(0.25), build(0.1)]) {
    for (const side of ["L", "R"]) {
      const { positions } = part(model, "wing" + side);
      for (let i = 0; i < positions.length; i += 3) {
        const x = positions[i], y = positions[i + 1], z = positions[i + 2];
        if (Math.abs(z) > 0.55) continue;
        const roof = skinY(x, z);
        if (roof === null || y >= roof - 0.011) continue;
        assert.ok(Math.abs(z) >= skinZ(x, y) - 0.011, "wing penetrates the cabin");
      }
    }
    for (const name of ["cabin", "cabinTrim", "seatL", "seatR", "seatRear", "doorLTrim", "doorRTrim"]) {
      const { positions, normals, indices } = part(model, name);
      for (let i = 0; i < indices.length; i += 3) {
        const a = point(positions, indices[i]);
        const n = cross(sub(point(positions, indices[i + 1]), a), sub(point(positions, indices[i + 2]), a));
        if (len(n) < 1e-10) continue;
        if (dot(n, point(normals, indices[i])) < -0.01 * len(n)) assert.fail(name + " folded at " + a);
      }
    }
  }
});

test("shoulder checks keep the camera clear of the pilot seat at both height stops", () => {
  const body = { eye: CORE_EYE, fwd: [1, 0, 0], right: [0, 1, 0], down: [0, 0, 1] };
  const cam = Object.fromEntries(Object.keys(body).map(k => [k, new Float64Array(3)]));
  const { positions } = part(desktop, "seatL");
  for (const seatHeight of [-0.03, 0, 0.03]) for (const pitch of [-55, -25, 0, 20, 60]) {
    for (const yaw of [-135, -115, -90, 90, 115, 135]) {
      viewCamera(body, { ...FRAMING.c172, seatHeight, mode: "cockpit", pitch: pitch * DEG, yaw: yaw * DEG }, cam);
      const eye = fromPage(cam.eye);
      for (let i = 0; i < positions.length; i += 3) {
        const d2 = (positions[i] - eye[0]) ** 2 + (positions[i + 1] - eye[1]) ** 2 + (positions[i + 2] - eye[2]) ** 2;
        if (d2 < 0.08 ** 2) assert.fail(JSON.stringify({ seatHeight, pitch, yaw, d2 }));
      }
    }
  }
});

test("the headrest has one closed skin, including the centre insert and the back", () => {
  for (const detail of [0.1, 0.25, 1]) {
    const p = new Part({ detail }, "headrest");
    pad(p, { o: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }, 4.6 * IN, 2.6 * IN,
      { r: 0.03, depth: 2.9 * IN, corner: 0.05, crown: 0.012, seg: [56, 12] });
    // Vertices are duplicated at material boundaries and hard normals. Weld
    // positions to a micron, then require a reversed mate for every edge.
    const key = Array.from({ length: p.count }, (_, i) => p.pos.slice(i * 3, i * 3 + 3).map(x => Math.round(x * 1e6)).join());
    const edges = new Set();
    for (let i = 0; i < p.idx.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        const a = key[p.idx[i + k]], b = key[p.idx[i + (k + 1) % 3]];
        assert.notEqual(a, b);
        assert.ok(!edges.has(a + "/" + b), "duplicate directed edge");
        edges.add(a + "/" + b);
      }
    }
    for (const edge of edges) {
      const [a, b] = edge.split("/");
      assert.ok(edges.has(b + "/" + a), "open seam at " + edge);
    }
  }
});
