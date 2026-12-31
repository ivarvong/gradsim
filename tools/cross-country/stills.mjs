// Pictures of the first real leg, HPN to Danbury, from the flight page's own renderer (scripts/webgpu-node/shoot.mjs): the
// pilot program flies the page's core over the page's ground, and the page draws where it is.
//   GPU_NODE=<dir> node scripts/webgpu-node/shoot.mjs tools/cross-country/stills.mjs <out dir>
import { readFileSync } from "node:fs";
import { createPilot } from "./pilot.mjs";
import { GroundWanted } from "../../web/sim-host.js";

// Node 22 has no Float16Array: the half floats' bits in a Uint16Array, converted by set() (as tools/webgpu/fly.mjs does).
if (!globalThis.Float16Array) {
  const f = new Float32Array(1), u = new Uint32Array(f.buffer);
  const half = (v) => { f[0] = v; const x = u[0], s = (x >>> 16) & 0x8000, e = ((x >>> 23) & 255) - 112, m = x & 0x7fffff; return e >= 31 ? s | 0x7c00 : e > 0 ? s | (e << 10) | (m >>> 13) : e > -11 ? s | ((m | 0x800000) >> (14 - e)) : s; };
  globalThis.Float16Array = class extends Uint16Array { set(src, at = 0) { for (let i = 0; i < src.length; i++) this[at + i] = half(src[i]); } };
}
const leg = JSON.parse(readFileSync(new URL("hpn-dxr.json", import.meta.url), "utf8"))[0], D = Math.PI / 180;
let pilot = null;
/** Fly until `when(snapshot, pilot)`. */
async function fly(sim, when) {
  const core = sim.core, land = sim.ground();
  pilot ??= createPilot(core, leg);
  let x = core.snapshot(), wire = null;
  for (let k = 0; !pilot.done && !when(x, pilot); k++) {
    wire = pilot.fly(x);
    const until = x.tick + 12;
    while (core.get("tick") < until) try { core.step(until - core.get("tick"), wire); } catch (e) { if (!(e instanceof GroundWanted)) throw e; await land.wanted(); }
    x = core.snapshot();
    if (k % 50 === 0) land.follow(x.lat / D, x.lon / D);
  }
  return x;
}
const shot = (name, when, view = "cockpit", more = {}) => ({ name, frames: 130, least: 40, async setup(sim, page, log) {
  const x = await fly(sim, when); sim.look(view); page.frames(1, 0.01);
  log(name, (x.lat / D).toFixed(4), (x.lon / D).toFixed(4), Math.round(x.altitude_msl / 0.3048) + " ft", pilot.phase);
}, after: (sim) => ({ stats: sim.inspect("hero").stats?.surface?.country ?? null }), ...more });
const at = (nm) => (x) => Math.hypot(x.lat / D - leg.arrival.lat, (x.lon / D - leg.arrival.lon) * 0.75) * 60 < nm;

export default { address: "?mode=flight&t=2026-10-18T15:00:00Z", width: 1280, height: 720, shots: [
  shot("1-climb-out", (x) => x.altitude_msl > 500),
  shot("2-leaving-the-region", (x) => x.lat / D > 41.2),
  shot("3-between", (x) => x.lat / D > 41.27, "chase"),
  shot("4-five-miles", at(5)),
  shot("5-two-miles", at(2)),
  shot("6-short-final", at(0.45)),
  shot("7-landed", (x, p) => p.phase === "rollout", "chase"),
] };
