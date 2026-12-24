// The whole chain on the real page: the core's flight, the page's seat and settings, web/camera.js and the renderer's own
// arithmetic from there to the shaders' matrix (web/lab/hero/view.js), against a second calculation by angles (support/sightline.mjs) from the airframe's drawing and the
// core's raw latitude, longitude, height, heading, pitch and bank. One page per process: the SR-71 is eye-page-sr71.test.mjs.
// (scripts/webgpu-node/eye.mjs has the same check on the bytes a WebGPU device is given.)
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { boot, frames, hold, supported, windowEvent } from "./support/page.mjs";
import { seen as drawn } from "./support/render-stub.mjs";
import { sceneToW } from "../web/lab/hero/view.js";
import { D, from, pixel, intoAircraft, towards, drawnAt } from "./support/sightline.mjs";

// The eye, inches (station, right, waterline): the design eye, and a 193 cm pilot's as docs/pilot-eye.md derives it by hand: 17.4 cm
// taller than the average man is 0.3681 of that taller sitting, along a back leaning 10 degrees, on a seat 0.50 of it further aft.
const DESIGN = [46, -9.5, 26], TALL = [46 + (0.50 * 17.4 + 0.3681 * 17.4 * Math.sin(10 * D)) / 2.54, -9.5, 26 + 0.3681 * 17.4 * Math.cos(10 * D) / 2.54];
// Points of the airframe, inches, from the drawing: the compass, the attitude indicator, the left yoke's shaft at the panel, both ends
// of the windscreen's base, the right wing tip's leading edge, a point on the cowl's crown, the left door's window sill.
const POINTS = [[13.5, 0, 21.85], [16, -9.5, 17], [16.5, -9, 11], [7, 0, 16.6], [28, 20.3, 14.2], [28, -20.3, 14.2], [26, 215, 42], [-20, 0, 13], [40, -20, 13]];
/** That point in the axes of the drawn model: metres forward, up and right of FS 46.3, WL 8.64. */
const mesh = ([fs, bl, wl]) => [(46.3 - fs) * 0.0254, (wl - 8.64) * 0.0254, bl * 0.0254];
/** The window: 0.75 of its height reaches from the axis, a quarter of the way down, to WL 4.75 on the panel at FS 16.5, just above its foot. */
const screen = (W, H, zoom, eye) => { const down = (eye[2] - 4.75) / (eye[0] - 16.5), F = Math.max(0.75 * H / down, 0.4 * Math.hypot(W, H)) * zoom; return { W, F, cy: Math.max(0.25 * H, Math.min(0.45 * H, H - down * F)) }; };

let sim;
const alive = setInterval(() => {}, 500);
before(async () => {
  if (!supported) return;
  sim = await boot("?mode=flight&vehicle=c172", { width: 1440, height: 900 });
  sim.motion(0);
  sim.view({ lat: 41.09, lon: -73.72, heading: 215, agl: 600, speed: 50 }); sim.pause(false);
});
/** The Earth's curve, which the vertex shaders put on (shaders/common.js): the ground falls away with the square of the distance. */
const curved = ([x, y, z]) => [x, y - (x * x + z * z) / (2 * 6371000), z];
/** Draw the paused flight with the head at yaw and pitch (degrees): where the renderer puts a point of the airframe, and one of W. */
function shot(yaw, pitch, mode = "cockpit") {
  sim.pause(true); sim.camera({ mode, yaw: yaw * D, pitch: pitch * D }); sim.scene(true); frames(2);
  const { eye, viewProj, posW, bodyToW: R } = drawn.view, off = (w) => w.map((v, k) => v - eye[k]);
  return { place: (w, W, H) => drawnAt(viewProj, curved(off(w)), W, H),
    part: ([f, u, r], W, H) => drawnAt(viewProj, off([0, 1, 2].map((k) => posW[k] + R[k * 3] * f + R[k * 3 + 1] * u + R[k * 3 + 2] * r)), W, H) };
}
const HEADS = [[0, 0], [35, 0], [-48, 6], [20, -25], [-10, 30], [50, -40]];
/** The largest distance, pixels, between where the airframe's points are drawn and where they should be, over the head turns; `n` points compared. */
function cockpitError(eye, W, H, zoom) {
  let worst = 0, n = 0;
  Object.assign(globalThis, { innerWidth: W, innerHeight: H }); windowEvent("resize"); sim.camera({ zoom });
  const s = screen(W, H, zoom, eye);
  for (const [yaw, pitch] of HEADS) {
    const { part } = shot(yaw, pitch);
    for (const P of POINTS) {
      const want = pixel(from(eye, P), { yaw: yaw * D, pitch: pitch * D }, s), got = part(mesh(P), W, H);
      if (!want !== !got) { worst = Infinity; continue; }   // in front of the eye in one and behind it in the other
      if (!want || want[0] < -200 || want[0] > W + 200 || want[1] < -200 || want[1] > H + 200) continue;   // well off the screen
      worst = Math.max(worst, Math.hypot(want[0] - got[0], want[1] - got[1])); n++;
    }
  }
  return { worst, n };
}

test("the cockpit is drawn where the airframe's drawing puts it from the pilot's eye", { skip: !supported }, () => {
  for (const [height, eye] of [["", DESIGN], ["193", TALL]]) {
    sim.pilot({ height });
    for (const [W, H, zoom] of [[1440, 900, 1], [1000, 700, Math.SQRT2], [2200, 900, 1]]) {
      const { worst, n } = cockpitError(eye, W, H, zoom);
      assert.ok(n > 10, "points on the screen");
      assert.ok(worst < 0.25, `height ${height || "design"}, ${W}x${H}, zoom ${zoom}: a point is ${worst.toFixed(2)} px from where it should be`);
    }
  }
});

test("a seat 1 cm out, on the wrong side or upside down does not pass", { skip: !supported }, () => {
  sim.pilot({ height: "" });
  const right = sim.camera().seat;
  for (const [what, seat, least] of [["1 cm aft", [right[0] - 0.01, right[1], right[2]], 1.5], ["1 cm low", [right[0], right[1], right[2] + 0.01], 3], ["the right seat's side", [right[0], -right[1], right[2]], 100], ["below the core's eye and not above", [right[0], right[1], -right[2]], 100]]) {
    sim.camera({ seat });
    const { worst } = cockpitError(DESIGN, 1440, 900, 1);
    assert.ok(worst > least, `${what}: only ${worst.toFixed(2)} px`);
  }
  sim.camera({ seat: right });
  assert.ok(cockpitError(DESIGN, 1440, 900, 1).worst < 0.25);
});

test("the runway is drawn where the core's latitude, longitude, height and attitude put it, banked, climbing and looking round", { skip: !supported }, async () => {
  const { runwayEnd, loadWorld, localFrame } = await import("../web/world.js");
  const file = async (p) => readFileSync(new URL(p));
  const world = await loadWorld(new URL("../web/world/", import.meta.url).href, async (p) => { const b = await file(p); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); }, async (p) => JSON.parse(await file(p)));
  const { end } = runwayEnd(world.manifest, "HPN", "16"), threshold = [end.lat, end.lon, world.tile.ground(end.lat, end.lon).height];
  const origin = sceneToW(localFrame(...threshold))([0, 0, 0]).w;
  Object.assign(globalThis, { innerWidth: 1440, innerHeight: 900 }); windowEvent("resize"); sim.camera({ zoom: 1 }); sim.pilot({ height: "193" });
  sim.view({ lat: 41.082, lon: -73.7165, heading: 158, agl: 90, speed: 55 });
  // From the aircraft's centre of mass to the eye, metres ahead, right and up: its station is the core's own; its water line, WL 8.68, is
  // the core's origin (WL 7.22: the main tyres' WL -36.6 plus the 1.113 m the core puts over them, standing) and the 3.7 cm the wings' fuel raises it.
  const off = (s) => [(s.cg_station - TALL[0]) * 0.0254, TALL[1] * 0.0254, (TALL[2] - 8.68) * 0.0254];
  const where = (s, sign = 1) => { const t = towards([s.lat / D, s.lon / D, s.altitude], threshold), o = off(s); return intoAircraft(t, s.heading, s.pitch, sign * s.roll).map((v, i) => v - o[i]); };
  const banks = [];
  let seen = 0, planted = 0;
  for (const [key, seconds] of [["ArrowRight", 0.9], ["ArrowLeft", 2.2], ["ArrowRight", 1.2], ["ArrowDown", 0.8], ["ArrowUp", 1.5]]) {
    sim.pause(false); hold(key, seconds);
    for (const [yaw, pitch] of [[0, 0], [0, -20], [25, -8], [-25, -15]]) {
      const { place } = shot(yaw, pitch), s = sim.core.snapshot(), sc = screen(1440, 900, 1, TALL), head = { yaw: yaw * D, pitch: pitch * D };
      const want = pixel(where(s), head, sc), got = place(origin, 1440, 900);
      banks.push(s.roll / D);
      if (!want || want[0] < -200 || want[0] > 1640 || want[1] < -200 || want[1] > 1100) continue;
      seen++;
      const miss = Math.hypot(want[0] - got[0], want[1] - got[1]);
      // W is a chart of latitude and longitude, metres to the degree as at the airport: 3 parts in 10,000 out at 2 km north.
      assert.ok(miss < 0.15, `bank ${(s.roll / D).toFixed(1)}, pitch ${(s.pitch / D).toFixed(1)}, head ${yaw}/${pitch}: drawn at ${got}, should be ${want}`);
      const wrong = pixel(where(s, -1), head, sc);
      planted = Math.max(planted, wrong ? Math.hypot(wrong[0] - got[0], wrong[1] - got[1]) : Infinity);
    }
  }
  assert.ok(seen >= 8, "the threshold was in view " + seen + " times");
  assert.ok(Math.max(...banks) > 15 && Math.min(...banks) < -15, "banked both ways: " + banks.map((b) => b.toFixed(0)));
  assert.ok(planted > 100, "a bank of the wrong sign would show");
});

test("teardown", () => { clearInterval(alive); setImmediate(() => process.exit()); });
