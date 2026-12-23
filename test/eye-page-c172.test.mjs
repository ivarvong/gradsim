// The whole chain on the real page: the core's flight, the page's seat and settings, web/camera.js and the WebGL renderer's own
// matrices, as uploaded, against a second calculation by angles (support/sightline.mjs) from the airframe's drawing and the
// core's raw latitude, longitude, height, heading, pitch and bank. One page per process: the SR-71 is eye-page-sr71.test.mjs.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { boot, frames, hold, drawing, supported, windowEvent } from "./support/page.mjs";
import { fakeGl } from "./support/fake-gl.mjs";
import { D, from, pixel, intoAircraft, towards, drawnAt } from "./support/sightline.mjs";

// The eye, inches (station, right, waterline): the design eye, and a 193 cm pilot's as docs/pilot-eye.md derives it by hand: 17.4 cm
// taller than the average man is 0.3681 of that taller sitting, along a back leaning 10 degrees, on a seat 0.50 of it further aft.
const DESIGN = [46, -9.5, 26], TALL = [46 + (0.50 * 17.4 + 0.3681 * 17.4 * Math.sin(10 * D)) / 2.54, -9.5, 26 + 0.3681 * 17.4 * Math.cos(10 * D) / 2.54];
// Points of the airframe, inches, from the drawing: the compass, the attitude indicator, the left yoke's shaft at the panel, both ends
// of the windscreen's base, the right wing tip's leading edge, a point on the cowl's crown, the left door's window sill.
const POINTS = [[13.5, 0, 21.85], [16, -9.5, 17], [16.5, -9, 11], [7, 0, 16.6], [28, 20.3, 14.2], [28, -20.3, 14.2], [26, 215, 42], [-20, 0, 13], [40, -20, 13]];
/** That point in the axes of the drawn mesh: metres forward, right and down of FS 46.3, WL 8.64. */
const mesh = ([fs, bl, wl]) => [(46.3 - fs) * 0.0254, bl * 0.0254, (8.64 - wl) * 0.0254];
/** The window: 0.75 of its height reaches from the axis, a quarter of the way down, to WL 4.75 on the panel at FS 16.5, just above its foot. */
const screen = (W, H, zoom, eye) => { const down = (eye[2] - 4.75) / (eye[0] - 16.5), F = Math.max(0.75 * H / down, 0.4 * Math.hypot(W, H)) * zoom; return { W, F, cy: Math.max(0.25 * H, Math.min(0.45 * H, H - down * F)) }; };

let sim, gl, anchor;
const alive = setInterval(() => {}, 500);
before(async () => {
  if (!supported) return;
  drawing.real = true;
  sim = await boot("?mode=flight&vehicle=c172", { width: 1440, height: 900, setup(q) { const c = q("scene"), was = c.getContext.bind(c); gl = fakeGl(c); c.getContext = (k, o) => (k === "webgl2" ? gl : was(k)); } });
  sim.motion(0);
  sim.view({ lat: 41.09, lon: -73.72, heading: 215, agl: 600, speed: 50 }); sim.pause(false);
});
/** Draw the paused flight with the head at yaw and pitch (degrees) and return what the graphics card was given. */
function shot(yaw, pitch, mode = "cockpit") {
  sim.pause(true); sim.camera({ mode, yaw: yaw * D, pitch: pitch * D });
  gl.uploads.length = 0; sim.scene(true); frames(2);
  // Two programs draw the airframe from the seat: its skin (a cockpit flag) and the cabin (its faces' atlas). The shadows' are not views.
  const got = {}, kind = (u) => (u.uniforms.includes("u_cockpit") ? "skin" : u.uniforms.includes("u_faces") ? "cabin" : null);
  for (const u of gl.uploads) if (kind(u) && (u.name === "u_vp" || u.name === "u_model")) (got[kind(u)] ??= {})[u.name] = u.value;
  return { ...got, scene: gl.blocks[168].slice(0, 16), sceneEye: gl.blocks[168].slice(16, 19) };
}
const HEADS = [[0, 0], [35, 0], [-48, 6], [20, -25], [-10, 30], [50, -40]];
/** The largest distance, pixels, between where the airframe's points are drawn and where they should be, over the head turns; `n` points compared. */
function cockpitError(eye, W, H, zoom) {
  let worst = 0, n = 0;
  Object.assign(globalThis, { innerWidth: W, innerHeight: H }); windowEvent("resize"); sim.camera({ zoom });
  const s = screen(W, H, zoom, eye);
  for (const [yaw, pitch] of HEADS) {
    const { skin, cabin } = shot(yaw, pitch);
    for (const P of POINTS) for (const p of [skin, cabin]) {
      const want = pixel(from(eye, P), { yaw: yaw * D, pitch: pitch * D }, s), got = drawnAt(p.u_vp, mesh(P), W, H);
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
      assert.ok(n > 20, "points on the screen");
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
  // The scene's origin is runway 16's threshold on the ground: its latitude and longitude are the world's own data.
  const { runwayEnd, loadWorld } = await import("../web/world.js");
  const file = async (p) => readFileSync(new URL(p));
  const world = await loadWorld(new URL("../web/world/", import.meta.url).href, async (p) => { const b = await file(p); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); }, async (p) => JSON.parse(await file(p)));
  const { end } = runwayEnd(world.manifest, "HPN", "16"), threshold = [end.lat, end.lon, world.tile.ground(end.lat, end.lon).height];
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
      const { scene } = shot(yaw, pitch), s = sim.core.snapshot(), sc = screen(1440, 900, 1, TALL), head = { yaw: yaw * D, pitch: pitch * D };
      const want = pixel(where(s), head, sc), got = drawnAt(scene, [0, 0, 0], 1440, 900);
      banks.push(s.roll / D);
      if (!want || want[0] < -200 || want[0] > 1640 || want[1] < -200 || want[1] > 1100) continue;
      seen++;
      const miss = Math.hypot(want[0] - got[0], want[1] - got[1]);
      assert.ok(miss < 0.05, `bank ${(s.roll / D).toFixed(1)}, pitch ${(s.pitch / D).toFixed(1)}, head ${yaw}/${pitch}: drawn at ${got}, should be ${want}`);
      const wrong = pixel(where(s, -1), head, sc);
      planted = Math.max(planted, wrong ? Math.hypot(wrong[0] - got[0], wrong[1] - got[1]) : Infinity);
    }
  }
  assert.ok(seen >= 8, "the threshold was in view " + seen + " times");
  assert.ok(Math.max(...banks) > 15 && Math.min(...banks) < -15, "banked both ways: " + banks.map((b) => b.toFixed(0)));
  assert.ok(planted > 100, "a bank of the wrong sign would show");
});

test("teardown", () => { clearInterval(alive); setImmediate(() => process.exit()); });
