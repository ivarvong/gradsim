// Is the WebGPU flight page drawn from the pilot's eye? The page itself, its renderer on a software GPU (host.mjs), and a second
// calculation by angles (test/support/sightline.mjs), as test/eye-page-*.test.mjs do for WebGL. What is compared is the matrix the
// renderer writes for its shaders and the poses it draws the aircraft with.
//   GPU_NODE=<dir with webgpu and @napi-rs/canvas> node scripts/webgpu-node/eye.mjs [c172 | sr71]
import { installGpu } from "./host.mjs";
import * as page from "../../test/support/page.mjs";
import { D, from, pixel, intoAircraft, towards } from "../../test/support/sightline.mjs";
import { sceneToW } from "../../web/lab/hero/renderer.js";
import { localFrame, runwayEnd, loadWorld } from "../../web/world.js";
import { FRAME_FLOATS } from "../../web/lab/hero/shaders/common.js";

const type = process.argv[2] ?? "c172", W = 640, H = 400, realTimeout = setTimeout, alive = setInterval(() => {}, 500);
let $;
const sim = await page.boot(`?mode=flight&r=2&vehicle=${type}`, { width: W, height: H, extra: "&acaodirs=16&veg=0", setup(q) { installGpu(q); $ = q; globalThis.gradsimBoot = { mark() {}, working() {}, frame() {}, watch() {} }; } });
const device = $("scene").gpuContext?.d.device;
if (!device) { console.error("the page did not start WebGPU"); process.exit(1); }
// The frame block (renderer.js FU): the view-projection without the temporal filter's jitter is at 48, relative to the eye.
let matrix = null;
const write = device.queue.writeBuffer;
Object.defineProperty(device.queue, "writeBuffer", { configurable: true, value(b, o, data, ...r) { if (data instanceof Float32Array && data.length === FRAME_FLOATS) matrix = data.slice(48, 64); return write.call(this, b, o, data, ...r); } });
sim.motion(0);

const world = await loadWorld("world/", async (p) => (await fetch(p)).arrayBuffer(), async (p) => (await fetch(p)).json()), { end } = runwayEnd(world.manifest, "HPN", "16");
const g = world.tile.ground(end.lat, end.lon).height;
const eyes = { c172: [["", [46, -9.5, 26]], ["193", [46 + (0.50 * 17.4 + 0.3681 * 17.4 * Math.sin(10 * D)) / 2.54, -9.5, 26 + 0.3681 * 17.4 * Math.cos(10 * D) / 2.54]]], sr71: [["", null]] }[type];
// Points of the airframe in the model's own axes (ahead, up, right; metres), and the same from the eye: inches for the Cessna.
const parts = type === "c172" ? [[13.5, 0, 21.85], [16, -9.5, 17], [7, 0, 16.6], [28, -20.3, 14.2], [-20, 0, 13]] : null;
// The WebGPU SR-71's seat: its station, and metres above the ground its wheels stand on (web/lab/hero/aircraft/sr71/cockpit.js EYE).
// The seat from the main wheels' contact, FS 934: 16.333 m ahead and 1.185 + 2.18 m up on the drawing, turned 2.4 degrees nose down about it.
const tilt = 2.4 * Math.PI / 180, ahead = (934 - 102) * 0.0254 - 4.80, over = 1.185 + 2.18;
const SR71_SEAT = { fs: 934 - (ahead * Math.cos(tilt) + over * Math.sin(tilt)) / 0.0254, up: over * Math.cos(tilt) - ahead * Math.sin(tilt) };
const HEADS = [[0, 0], [30, -10], [-25, -20]];
let worstParts = 0, worstWorld = 0, n = 0;
for (const [tall, eye] of eyes) {
  if (type === "c172") sim.pilot({ height: tall });
  sim.view(type === "c172" ? { lat: 41.082, lon: -73.7165, heading: 158, agl: 90, speed: 55 } : { lat: 41.088, lon: -73.7185, heading: 158, agl: 160, speed: 110 });
  for (const [key, seconds] of [["ArrowRight", 0.7], ["ArrowLeft", 1.8]]) {
    sim.scene(false); sim.pause(false); page.hold(key, seconds); sim.pause(true); sim.scene(true);
    for (const [yaw, pitch] of HEADS) {
      sim.camera({ mode: "cockpit", yaw: yaw * D, pitch: pitch * D }); page.frames(1, 0.01);
      await device.queue.onSubmittedWorkDone(); await new Promise((r) => realTimeout(r, 1));
      const s = sim.core.snapshot(), h = sim.inspect("hero"), head = { yaw: yaw * D, pitch: pitch * D, neck: type === "c172" ? 0.09 : 0 };
      const draw = (w) => { const p = w.map((v, i) => v - h.eye[i]), c = (r) => matrix[r] * p[0] + matrix[4 + r] * p[1] + matrix[8 + r] * p[2] + matrix[12 + r]; return c(3) > 0 ? [(c(0) / c(3) + 1) / 2 * W, (1 - c(1) / c(3)) / 2 * H] : null; };
      const onBody = ([f, u, r]) => [0, 1, 2].map((k) => h.pos[k] + h.bodyToW[k * 3] * f + h.bodyToW[k * 3 + 1] * u + h.bodyToW[k * 3 + 2] * r);
      const down = eye && (eye[2] - 4.75) / (eye[0] - 16.5), F = eye ? Math.max(0.75 * H / down, 0.4 * Math.hypot(W, H)) : 0.46 * Math.hypot(W, H);
      const screen = { W, F, cy: eye ? Math.max(0.25 * H, Math.min(0.45 * H, H - down * F)) : 0.45 * H };
      const say = (what, want, got) => { const miss = want && got ? Math.hypot(want[0] - got[0], want[1] - got[1]) : null; console.log(type, tall || "design", key, yaw, pitch, what, want?.map((v) => v.toFixed(2)).join(), got?.map((v) => v.toFixed(2)).join(), miss?.toFixed(3)); return miss ?? 0; };
      if (parts) for (const P of parts) {
        const want = pixel(from(eye, P), head, screen);
        if (!want || want[0] < 0 || want[0] > W || want[1] < 0 || want[1] > H) continue;
        worstParts = Math.max(worstParts, say("part " + P, want, draw(onBody([(46.3 - P[0]) * 0.0254, (P[2] - 8.64) * 0.0254, P[1] * 0.0254])))); n++;
      }
      // The runway's threshold, in the renderer's own world.
      const off = eye ? [(s.cg_station - eye[0]) * 0.0254, eye[1] * 0.0254, (eye[2] - 7) * 0.0254]
        : [(787 + 452.4 * s.cg_mac - SR71_SEAT.fs) * 0.0254, 0, SR71_SEAT.up - 2.05];
      const where = intoAircraft(towards([s.lat / D, s.lon / D, s.altitude], [end.lat, end.lon, g]), s.heading, s.pitch, s.roll).map((v, i) => v - off[i]);
      worstWorld = Math.max(worstWorld, say("threshold", pixel(where, head, screen), draw(sceneToW(localFrame(end.lat, end.lon, g))([0, 0, 0]).w)));
    }
  }
}
console.log(`${type}: ${n} airframe points, the worst ${worstParts.toFixed(3)} px out; the runway's threshold, the worst ${worstWorld.toFixed(3)} px out (${W} x ${H})`);
clearInterval(alive); process.exit(0);
