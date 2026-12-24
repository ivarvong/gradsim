// Where the start-on-final solve begins and how it corrects (web/spawn-trim.js APPROACH.guess and APPROACH.correct),
// measured on the built web/sim.wasm: the solution a mile out, and the inverse of its three-by-three sensitivities by
// central differences.
//
//   node scripts/fd/settle-guess.mjs
import { readFileSync } from "node:fs";
const at = (p) => new URL(p, import.meta.url);
const { loadCore } = await import(at("../../web/sim-host.js"));
const { loadWorld, runwayEnd, finalApproach } = await import(at("../../web/world.js"));
const { flySettle, APPROACH } = await import(at("../../web/spawn-trim.js"));
const KT = 0.514444, FT = 0.3048, DEG = Math.PI / 180;
const bytes = async (path) => { const b = readFileSync(path); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const json = async (path) => JSON.parse(readFileSync(path, "utf8"));
const world = await loadWorld(at("../../web/world/").pathname, bytes, json);
const core = await loadCore(readFileSync(at("../../web/sim.wasm")));
core.setTerrainTile(world.tileBytes);
const rw = runwayEnd(world.manifest, "HPN", "16"), ground = (lat, lon) => world.tile.ground(lat, lon).height;
const TCH = (rw.end.threshold_crossing_height_ft ?? 50) * FT, { back, up } = APPROACH.lead;
const place = (speed) => { const p = finalApproach(rw.end, rw.other, 1852 + back, TCH, 3, speed, ground); return { ...p, spawn: { ...p.spawn, height: p.spawn.height + up } }; };
let trim = APPROACH.guess.trim;
const fly = ([speed, pitch, throttle]) => { const r = flySettle(core, place(speed), { pitch, throttle, trim }); return { r, e: [r.speed - APPROACH.kias * KT, r.angle + 3 * DEG, r.slowing] }; };
function inverse(m) {
  const [[a, b, c], [d, e, f], [g, h, i]] = m, D = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
  return [[e * i - f * h, c * h - b * i, b * f - c * e], [f * g - d * i, a * i - c * g, c * d - a * f], [d * h - e * g, b * g - a * h, a * e - b * d]].map((r) => r.map((v) => v / D));
}
let x = [APPROACH.guess.speed, APPROACH.guess.pitch, APPROACH.guess.throttle], correct = null, last = null;
for (let k = 0; k < 6; k++) {
  const h = [0.5, 0.2 * DEG, 0.01], J = [[], [], []];
  h.forEach((s, j) => { const [p, m] = [1, -1].map((d) => fly(x.map((v, i) => v + (i === j ? d * s : 0))).e); for (let i = 0; i < 3; i++) J[i][j] = (p[i] - m[i]) / 2 / s; });
  correct = inverse(J); last = fly(x);
  if (Math.hypot(last.e[0], last.e[1] * 30, last.e[2]) < 1e-3) break;
  x = x.map((v, i) => v - correct[i].reduce((s, c, j) => s + c * last.e[j], 0)); trim = last.r.trim;
}
console.log(`guess: { speed: ${(x[0] / KT).toFixed(2)} * KT, pitch: ${(x[1] / DEG).toFixed(3)} * DEG, throttle: ${x[2].toFixed(3)}, trim: ${trim.toFixed(2)} }`);
console.log(`correct: ${JSON.stringify(correct.map((r) => r.map((v) => +v.toPrecision(4))))}`);
console.log(`left over: ${last.e.map((v) => v.toExponential(1)).join(", ")}`);
