// The SR-71 in the WebGPU renderer (web/lab/hero/aircraft/sr71): its cockpit's geometry and instruments, the drag chute,
// and the far field that travels with it (web/lab/hero/data/fartravel.js). The picture itself: scripts/webgpu-node.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildData } from "../web/lab/hero/aircraft/sr71/build.js";
import { poseMatrices } from "../web/lab/hero/aircraft/geom/pose.js";
import { artLayout, dialAngles, EYE, FRAMES, needleKey, PANEL } from "../web/lab/hero/aircraft/sr71/cockpit.js";
import { ATLAS } from "../web/lab/hero/aircraft/sr71/livery.js";
import { S_CG } from "../web/lab/hero/aircraft/sr71/lines.js";
import { straight, zOf } from "../web/lab/hero/aircraft/sr71/body.js";
import { skinAt } from "../web/lab/hero/aircraft/sr71/shape.js";
import { SR71_PANEL, GAUGES, PANEL_976 } from "../web/aircraft/sr71-faces.js";
import { cockpitReadings, readSr71 } from "../web/aircraft/sr71-state.js";
import { boxAbout, covers, albedoOf, fewerPosts, HALF } from "../web/lab/hero/data/fartravel.js";
import { SR71_TOP } from "../web/lab/hero/aircraft/index.js";
import { FITS } from "../web/lab/hero/fit.js";
import { LIVE_CELLS } from "../web/lab/hero/aircraft/sr71/cockpit-art.js";

const cockpit = buildData({ only: "cockpit" }), part = (name) => cockpit.parts.find((p) => p.name === name);
const apply = (m, p) => [0, 1, 2].map((k) => m[k] * p[0] + m[4 + k] * p[1] + m[8 + k] * p[2] + m[12 + k]);

test("the cockpit is drawn only from the seat, once, and crosses to the page as plain data", () => {
  assert.ok(cockpit.parts.length > 40);
  for (const p of cockpit.parts) assert.equal(p.only, "cockpit", p.name);
  assert.equal(buildData({ only: "cockpit", detail: 0.25 }).parts.length, 0, "the lower tiers carry no copy");
  assert.equal(buildData({ only: "canopy", detail: 0.25 }).parts.find((p) => p.name === "cockpitTub").only, "outside");
  structuredClone(cockpit);
});

test("the whole jet crosses from the worker that builds it: no function in its data", () => {
  // prepareSR71 (aircraft/index.js) builds every tier in a worker. A function anywhere in the data refuses the crossing,
  // and the page then builds the jet again on its main thread while the pilot waits (body.js had put one in `meta`).
  for (const detail of [1, 0.05]) structuredClone(buildData({ detail }));
});

test("the skin's wider rows on the forebody stay within 0.15 mm of its shape", () => {
  for (const [upper, side] of [[true, "top"], [false, "bot"]]) for (const [a, b] of straight(upper)) {
    let worst = 0;
    for (let s = a - 0.05; s < b; s += 0.031) for (let v = 0; v < 1; v += 0.02) {
      const [p, q, r] = [s, s + 0.05, s + 0.1].map((t) => skinAt(t, zOf(t, v)));
      if (Math.min(p.d, q.d, r.d) > 0) worst = Math.max(worst, Math.abs(q[side] - (p[side] + r[side]) / 2));
    }
    assert.ok(worst < 0.15e-3, `${side} ${a}-${b}: ${worst * 1000} mm`);
  }
});

test("the cockpit fits inside the skin, and its faces look the way their normals say", () => {
  let wrong = 0, total = 0;
  for (const { name, positions: P, normals: N, indices: I } of cockpit.parts) {
    for (let k = 0; k < P.length; k += 3) {
      const under = skinAt(S_CG - P[k], P[k + 2]).top - P[k + 1];
      assert.ok(under > 0.003, `${name} stands ${(-under * 1000).toFixed(0)} mm out of the skin`);
    }
    for (let k = 0; k < I.length; k += 3) {
      const [a, b, c] = [0, 1, 2].map((j) => [0, 1, 2].map((q) => P[I[k + j] * 3 + q])), u = b.map((x, q) => x - a[q]), v = c.map((x, q) => x - a[q]);
      const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]; total++;
      if ([0, 1, 2].reduce((s, q) => s + n[q] * (N[I[k] * 3 + q] + N[I[k + 1] * 3 + q] + N[I[k + 2] * 3 + q]), 0) < 0) wrong++;
    }
  }
  assert.ok(wrong / total < 0.001, `${wrong} of ${total} triangles face away from their normals`);
});

test("every instrument has its own place in the atlas, clear of the markings", () => {
  const cells = Object.entries(artLayout());
  for (const [id] of SR71_PANEL) assert.ok(cells.some(([k]) => k === id), id);
  for (const [id, c] of cells) {
    assert.ok(c.x >= 0 && c.x + c.w <= ATLAS.W && c.y >= ATLAS.marks + 64 && c.y + c.h <= ATLAS.H, id);
    for (const [other, d] of cells) if (other !== id) assert.ok(c.x + c.w <= d.x || d.x + d.w <= c.x || c.y + c.h <= d.y || d.y + d.h <= c.y, `${id} over ${other}`);
  }
});

test("the airplane you sit in has its cockpit on every device, however finely its airframe is meshed", () => {
  const whole = cockpit.parts.map((p) => [p.name, p.indices.length]);
  for (const [name, fit] of Object.entries(FITS)) {
    const seat = buildData({ detail: fit.airframe, seat: true, only: "cockpit" }).parts;
    assert.deepEqual(seat.map((p) => [p.name, p.indices.length]), whole, name);
  }
  assert.equal(SR71_TOP.seat, true, "and it is the one the page asks for (index.js)");
});

test("a phone's smaller atlas keeps every dial on whole pixels, the counters it redraws in flight included", () => {
  for (const [name, fit] of Object.entries(FITS)) {
    const k = fit.artSr71, cells = artLayout(), whole = (v) => Number.isInteger(v * k);
    assert.ok(whole(ATLAS.W) && whole(ATLAS.H), name);
    for (const id of [...SR71_PANEL.map((r) => r[0]), ...LIVE_CELLS]) { const c = cells[id]; assert.ok([c.x, c.y, c.w, c.h].every(whole), `${name}: ${id}`); }
  }
});

test("the far ground kept by a phone is the baked one's own, by averages, in new arrays the page can let the rest go of", () => {
  const n = 8, w = 8, h = 4, tier = { size: n, heights: Float32Array.from({ length: n * n }, (_, i) => i), slopes: Float32Array.from({ length: n * n * 2 }, (_, i) => (i & 1 ? -1 : 1) * 0.25), colour: { width: w, height: h, data: Uint8Array.from({ length: w * h * 4 }, (_, i) => (i & 3) * 60) } };
  const half = fewerPosts(tier, FITS.phone.farTravel);
  assert.equal(half.heights.length, 16); assert.equal(half.heights[0], (0 + 1 + 8 + 9) / 4); assert.equal(half.heights[15], (54 + 55 + 62 + 63) / 4);
  assert.deepEqual([...half.slopes.slice(0, 4)], [0.25, -0.25, 0.25, -0.25]);
  assert.equal(half.colour.data.length, 4 * 2 * 4); assert.deepEqual([...half.colour.data.slice(0, 4)], [0, 60, 120, 180]);
  const all = fewerPosts(tier, FITS.full.farTravel);
  assert.equal(all.heights, tier.heights, "a computer keeps every post, and no second copy");
});

const snapshot = { altitude: 24384, true_airspeed: 940, alpha: 0.1, specific_force_z: -9.80665, throttle: 1 }, sr = readSr71(snapshot);
const readings = cockpitReadings(snapshot, { airspeed: 420, altitude: 34567, vsi: 3000, pitch: 10, bank: 30, heading: 90, trim: 0, setting: 29.92 }, sr, new Date("2026-12-23T15:30:00Z"));

test("needles stand where the faces have their marks, and turn clockwise for the pilot", () => {
  const dial = dialAngles(readings), pose = poseMatrices(cockpit.parts, { dial });
  for (const [id] of SR71_PANEL) for (const n of GAUGES[id]?.needles ?? []) {
    const key = needleKey(id, n), p = part("ckN_" + key); assert.ok(p, key);
    const { x, y } = FRAMES[PANEL_976[id].plane], f = p.anim.hinge, tip = apply(pose["ckN_" + key], f.point.map((q, k) => q + y[k])).map((q, k) => q - f.point[k]);
    const clock = Math.atan2(tip.reduce((s, q, k) => s + q * x[k], 0), tip.reduce((s, q, k) => s + q * y[k], 0)), want = n.angle(readings) * Math.PI / 180;
    assert.ok(Math.abs(Math.atan2(Math.sin(clock - want), Math.cos(clock - want))) < 1e-4, key);
  }
  const turn = (id, k = 0, v = readings) => (((GAUGES[id].needles[k].angle(v) / 360) % 1) + 1) % 1;
  // 34,567 ft: the hundreds hand at 5.67 of ten, the thousands at 4.567, the ten-thousands at 3.4567.
  const alt = Object.fromEntries(GAUGES.altimeter.needles.map((n, k) => [n.name, turn("altimeter", k)]));
  assert.ok(Math.abs(alt["100"] - 0.567) < 1e-9); assert.ok(Math.abs(alt["1000"] - 0.4567) < 1e-9); assert.ok(Math.abs(alt["10k"] - 0.34567) < 1e-9);
  assert.ok(Math.abs(turn("clock", GAUGES.clock.needles.findIndex((n) => n.name === "hour")) - 3.5 / 12) < 1e-9);
  // A climb raises the vertical speed needle from nine o'clock.
  assert.ok(Math.abs(turn("ivsi", 0, { vsi: 0 }) - 0.75) < 0.01); assert.ok(GAUGES.ivsi.needles[0].angle({ vsi: 1000 }) > GAUGES.ivsi.needles[0].angle({ vsi: 0 }));
});

test("nose up brings the ball's sky down, and a right bank tilts its horizon left", () => {
  const ball = part("ckBall"), c = ball.anim[0].hinge.point, face = c.map((x, k) => x + 0.05 * PANEL.z[k]);
  const at = (state, p) => { const q = apply(poseMatrices(cockpit.parts, { dial: dialAngles({ ...readings, pitch: 0, bank: 0, ...state }) }).ckBall, p).map((x, k) => x - c[k]); return [PANEL.x, PANEL.y].map((a) => q.reduce((s, x, k) => s + x * a[k], 0)); };
  assert.ok(at({ pitch: 10 }, face)[1] < -0.005);
  const right = c.map((x, k) => x + 0.05 * PANEL.x[k]);
  assert.ok(at({ bank: 30 }, right)[1] > 0.02, "the horizon's right end rises");
});

test("the pilot sees over the glareshield, from under the canopy", () => {
  const s = S_CG - EYE[0]; assert.ok(skinAt(s, 0).top - EYE[1] > 0.12);
  const P = part("ckShield").positions; let top = -Infinity;
  for (let k = 0; k < P.length; k += 3) top = Math.max(top, Math.atan2(P[k + 1] - EYE[1], P[k] - EYE[0]));
  // The hood over the standby attitude indicator is measured, and is the highest thing ahead of the pilot.
  assert.ok(top < -7.4 * Math.PI / 180, `the shield hides down to ${(top * 57.3).toFixed(1)} degrees`);
});

test("either side of the centre post the pilot sees out of the windscreen, from the hood's edge to the horizon", () => {
  // Rays from the eye, degrees right and up of the drawn axis, against every triangle of the shell and the shield. On the runway the horizon is 2 degrees above that axis.
  // The glass beside the post ends 1.20 m above the wing plane, measured from outside and again from inside, which is 1 (as drawn) to 1.7 degrees above this eye: standing on the runway the horizon lies on its
  // upper edge, and in full view for an eye at the low end of its measured range (2.5 cm, docs/pilot-eye.md).
  const solid = ["ckShell", "ckShield", "ckFrame"].map(part).flatMap(({ positions: P, indices: I }) => Array.from({ length: I.length / 3 }, (_, t) => [0, 1, 2].map((j) => [0, 1, 2].map((q) => P[I[t * 3 + j] * 3 + q] - EYE[q]))));
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const hidden = (az, el, low = 0) => { const d = [1, Math.tan(el * Math.PI / 180), Math.tan(az * Math.PI / 180)]; return solid.some((t) => { const [a, b, c] = t.map(([x, y, z]) => [x, y + low, z]); const s = [dot(d, cross(a, b)), dot(d, cross(b, c)), dot(d, cross(c, a))]; return (s.every((x) => x > 0) || s.every((x) => x < 0)) && dot(a, cross([0, 1, 2].map((q) => b[q] - a[q]), [0, 1, 2].map((q) => c[q] - a[q]))) / dot(d, cross([0, 1, 2].map((q) => b[q] - a[q]), [0, 1, 2].map((q) => c[q] - a[q]))) > 0; }); };
  for (const side of [-1, 1]) {
    for (const [az, el] of [[3.3, 1], [4, 0], [5, -4], [5, -7], [8, -7]]) assert.ok(!hidden(side * az, el), `${side * az} right, ${el} up is hidden`);
    assert.ok(!hidden(side * 3.3, 3, 0.025), "the horizon from the low end of the eye's range"); assert.ok(hidden(side * 0.5, -3), "the post is there"); assert.ok(hidden(side * 3, -9), "the hood is there");
  }
});

test("the drag chute grows from its compartment and is no part of the airframe's size", () => {
  const p = buildData({ only: "chute", detail: 0.25 }).parts[0], at = p.anim.scale.point, far = [at[0] - 25, at[1], at[2]];
  assert.equal(p.loose, true); assert.equal(p.shadow, false);
  assert.deepEqual(apply(poseMatrices([p], { chute: 0 }).dragChute, far).map((x) => +x.toFixed(4)), at.map((x) => +x.toFixed(4)));
  assert.ok(Math.abs(apply(poseMatrices([p], { chute: 1 }).dragChute, far)[0] - far[0]) < 1e-4);
});

test("the travelling far field asks for a new box before the horizon reaches the old one's edge", () => {
  const box = boxAbout(38, -100), reach = 575e3;   // the horizon from 85,000 ft
  assert.ok(Math.abs(box.north - box.south - 2 * HALF.lat) < 1e-9 && Math.abs((box.south + box.north) / 2 - 38) < 0.01);
  assert.ok(covers(box, 38, -100, reach, 60e3));
  assert.ok(covers(boxAbout(49, -100), 49, -100, reach, 60e3), "at the Canadian border, where degrees of longitude are short");
  assert.ok(!covers(box, 42, -100, reach)); assert.ok(!covers(box, 38, -95, reach));
});

test("forest by the airport takes its photograph's albedo, desert the continental one", () => {
  assert.ok(Math.abs(albedoOf(0.0237, 5.4, 1) - 0.0925) < 0.005);
  assert.ok(Math.abs(albedoOf(0.1, 5.4, 1) / albedoOf(0.1, 5.4, 0) - 1) < 0.2);
  assert.equal(albedoOf(0.1, 5.4, 0), 2 * 0.1 / 1.1);
});
