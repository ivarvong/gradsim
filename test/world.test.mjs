// The host's geodesy: relating two local frames, and where a final approach starts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { localFrame, relate, finalApproach, bearingAndDistance, runwayEnd } from "../web/world.js";

const apply = ({ rotation: m, offset: o }, p) => [0, 1, 2].map((i) => m[i * 3] * p[0] + m[i * 3 + 1] * p[1] + m[i * 3 + 2] * p[2] + o[i]);

test("a point keeps its place when moved from one local frame to another", () => {
  const a = localFrame(41.10, -73.69, 120), b = localFrame(41.0756, -73.7133, 133);
  const rel = relate(a, b);
  for (const [lat, lon, h] of [[41.09, -73.70, 300], [41.06, -73.72, 140], [41.12, -73.66, 900]]) {
    const direct = b.toNed(lat, lon, h), via = apply(rel, a.toNed(lat, lon, h));
    direct.forEach((v, i) => assert.ok(Math.abs(v - via[i]) < 1e-6, `axis ${i}: ${v} vs ${via[i]}`));
  }
  const m = rel.rotation;
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
    const dot = m[i] * m[j] + m[3 + i] * m[3 + j] + m[6 + i] * m[6 + j];
    assert.ok(Math.abs(dot - (i === j ? 1 : 0)) < 1e-12, "rotation is orthonormal");
  }
});

test("a final approach to runway 16 starts on the extended centreline, on the published glide path", () => {
  const world = JSON.parse(readFileSync(new URL("../web/world/world.json", import.meta.url), "utf8"));
  const { end, other } = runwayEnd(world, "HPN", "16");
  const ground = () => 100;                                         // level ground for the geometry check
  const tch = end.threshold_crossing_height_ft * 0.3048, d = 2000;
  const p = finalApproach(end, other, d, tch, end.glide_path_angle.degrees, 33, ground);
  const back = bearingAndDistance(p.lat, p.lon, end.lat, end.lon);
  assert.ok(Math.abs(back.distance - d) < 0.5, `${back.distance} m from the threshold`);
  assert.ok(Math.abs(((back.bearing - p.heading + 540) % 360) - 180) < 0.05, "pointing at the threshold along the runway");
  assert.ok(Math.abs(p.spawn.height - (tch + d * Math.tan(3 * Math.PI / 180))) < 1e-9);
  assert.equal(p.spawn.kind, "airborne");
});
