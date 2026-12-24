// The SR-71 on the real page, as eye-page-c172.test.mjs has the Cessna: where the renderer's arithmetic (web/lab/hero/view.js) draws things against a second calculation
// by angles from fuselage stations and the core's raw position and attitude.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { boot, frames, hold, supported, windowEvent } from "./support/page.mjs";
import { seen as drawnBy } from "./support/render-stub.mjs";
import { sceneToW } from "../web/lab/hero/view.js";
import { SR71_PILOT } from "../web/camera.js";
import { D, pixel, intoAircraft, towards, drawnAt } from "./support/sightline.mjs";

// The drawn pilot, 61-7976 as measured: 16.53 m ahead of the main wheels (FS 940.2, so FS 289.57) and 2.679 m above them
// in the core's axes.
const PILOT = { fs: 289.57, up: 2.679 };
/** The core's centre of mass: its station from the chord fraction it reports (core/src/sr71: the chord starts at FS 787 and is 452.4 in
 *  long), and 2.05 m above the wheels at rest. */
const mass = (s) => ({ fs: 787 + 452.4 * s.cg_mac, up: 2.05 });

let sim;
const alive = setInterval(() => {}, 500);
before(async () => {
  if (!supported) return;
  sim = await boot("?mode=flight&vehicle=sr71", { width: 1440, height: 900 });
  sim.motion(0);
});
/** The Earth's curve, which the vertex shaders put on (shaders/common.js): the ground falls away with the square of the distance. */
const curved = ([x, y, z]) => [x, y - (x * x + z * z) / (2 * 6371000), z];
function shot(yaw, pitch) {
  sim.pause(true); sim.camera({ mode: "cockpit", yaw: yaw * D, pitch: pitch * D }); sim.scene(true); frames(2);
  const { eye, viewProj, posW, bodyToW: R } = drawnBy.view, off = (w) => w.map((v, k) => v - eye[k]);
  return { place: (w) => drawnAt(viewProj, curved(off(w)), 1440, 900),
    part: ([f, r, d]) => drawnAt(viewProj, off([0, 1, 2].map((k) => posW[k] + R[k * 3] * f - R[k * 3 + 1] * d + R[k * 3 + 2] * r)), 1440, 900) };
}
const SCREEN = { W: 1440, F: 0.46 * Math.hypot(1440, 900), cy: 0.45 * 900 };

test("the SR-71's airframe and the world are drawn round its pilot's eye, from its stations and the core's position", { skip: !supported }, async () => {
  const { runwayEnd, loadWorld, localFrame } = await import("../web/world.js");
  const file = async (p) => readFileSync(new URL(p));
  const world = await loadWorld(new URL("../web/world/", import.meta.url).href, async (p) => { const b = await file(p); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); }, async (p) => JSON.parse(await file(p)));
  const { end } = runwayEnd(world.manifest, "HPN", "16"), threshold = [end.lat, end.lon, world.tile.ground(end.lat, end.lon).height];
  const origin = sceneToW(localFrame(...threshold))([0, 0, 0]).w;
  sim.view({ lat: 41.088, lon: -73.7185, heading: 158, agl: 160, speed: 110 });
  const eyeAt = (s, station) => [(mass(s).fs - station) * 0.0254, 0, PILOT.up - mass(s).up];
  const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  let seen = 0, planted = 0;
  for (const [key, seconds] of [["ArrowRight", 0.5], ["ArrowLeft", 1.5], ["ArrowDown", 0.5]]) {
    sim.pause(false); hold(key, seconds);
    for (const [yaw, pitch] of [[0, 0], [15, -10], [-20, -15]]) {
      const { place, part } = shot(yaw, pitch), s = sim.core.snapshot(), head = { yaw: yaw * D, pitch: pitch * D, neck: 0 };
      const seenFrom = (station) => { const o = eyeAt(s, station); return pixel(intoAircraft(towards([s.lat / D, s.lon / D, s.altitude], threshold), s.heading, s.pitch, s.roll).map((v, i) => v - o[i]), head, SCREEN); };
      const got = place(origin), what = `bank ${(s.roll / D).toFixed(1)}, head ${yaw}/${pitch}`;
      // W is a chart of latitude and longitude, metres to the degree as at the airport: 3 parts in 10,000 out at 2 km north.
      assert.ok(distance(seenFrom(PILOT.fs), got) < 0.15, `${what}: the threshold is drawn at ${got}, should be at ${seenFrom(PILOT.fs)}`);
      // What main had until this was checked: the pilot 140.5 in (3.57 m) further forward on the physics.
      planted = Math.max(planted, distance(seenFrom(PILOT.fs - 140.5), got)); seen++;
      // The airframe: points off the coaming, the chine and the canopy's frame, metres ahead of, right of and above the eye.
      for (const p of [[1, 0, -0.125], [3, -0.9, -0.6], [2, 0.7, 0.1]]) {
        const want = pixel(p, head, SCREEN), drawn = part([SR71_PILOT[0] + p[0], SR71_PILOT[1] + p[1], SR71_PILOT[2] - p[2]]);
        assert.ok(distance(want, drawn) < 0.1, `${what}: the airframe's ${p} is drawn at ${drawn}, should be at ${want}`);
      }
    }
  }
  assert.equal(seen, 9);
  assert.ok(planted > 0.5, `the pilot 3.57 m out would show: ${planted.toFixed(2)} px`);
});

test("teardown", () => { clearInterval(alive); setImmediate(() => process.exit()); });
