// The checkride's score, native against WebAssembly: fly the air work pilot and the keyboard pilot's circuit in the
// WebAssembly core, replay each log natively (simrun export, every tick's snapshot), score both snapshot streams with
// the same scorer, and compare the digests. Run by check.sh after the native build:
//   node test/checkride/native.mjs <simrun> <out dir> <tile>...
import { readFileSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { loadCore } from "../../web/sim-host.js";
import { loadWorld } from "../../web/world.js";
import { createScorer, digest, SAMPLE_FIELDS } from "../../web/checkride/scorer.js";
import { replayAndScore } from "../../web/checkride/flight.js";
import { MISSIONS } from "../../web/checkride/missions.js";
import { flyAirwork } from "./airwork-pilot.mjs";
import { flyKeyCircuit } from "./keyflight.mjs";

const [simrun, outDir, ...tiles] = process.argv.slice(2);
const at = (p) => new URL(p, import.meta.url);
const bytes = async (path) => { const b = readFileSync(path); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const world = await loadWorld(at("../../web/world/").pathname, bytes, async (p) => JSON.parse(readFileSync(p, "utf8")));
const core = await loadCore(readFileSync(at("../../web/sim.wasm")));
core.setTerrainTile(world.tileBytes);
const wheels = core.schema.c172_wheels ?? [];

/** The native snapshots of a log, every tick, as the scorer's samples. */
function native(logPath, dir) {
  execFileSync(simrun, ["export", logPath, ...tiles.flatMap((t) => ["--tile", t]), "--stride", "1", "--out", dir], { stdio: "pipe" });
  const manifest = JSON.parse(readFileSync(`${dir}/manifest.json`, "utf8"));
  const cols = manifest.columns.map((c) => c.name), width = cols.length;
  const b = readFileSync(`${dir}/${manifest.data.file}`), data = new Float64Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
  const col = Object.fromEntries(cols.map((n, i) => [n, i]));
  const samples = [];
  for (let r = 0; r < data.length / width; r++) {
    const s = {};
    for (const k of SAMPLE_FIELDS) s[k] = data[r * width + col[k === "tick" ? "tick" : "obs." + k]];
    s.first = s.touchdown === 1 ? (wheels[data[r * width + col["obs.touchdown_wheel"]]] ?? "") : "";
    samples.push(s);
  }
  return { samples, verdict: manifest.source?.verdict ?? manifest.episodes?.[0]?.verdict };
}

let bad = 0;
mkdirSync(outDir, { recursive: true });
for (const [name, mission, fly] of [
  ["air work", MISSIONS.airwork, () => flyAirwork(core, MISSIONS.airwork).text],
  ["first solo (keyboard pilot)", MISSIONS["first-solo"], () => flyKeyCircuit(core, world, { assistOn: true }).text],
]) {
  const text = fly(), file = `${outDir}/checkride-${mission.id}.simlog`;
  writeFileSync(file, text);
  const wasm = await replayAndScore(core, text, mission, { yieldEvery: 0 });
  const { samples } = native(file, `${outDir}/checkride-${mission.id}-native`);
  const sc = createScorer(mission);
  for (const s of samples) sc.push(s);
  const nat = await digest(sc.result());
  const same = nat === wasm.digest && wasm.verdict === "match";
  if (!same) bad++;
  console.log(`checkride ${name}: ${samples.length} native snapshots scored; digest native ${nat.slice(0, 16)}, WebAssembly ${wasm.digest.slice(0, 16)}: ${same ? "same score" : "DIFFERENT"}`);
}
rmSync(outDir, { recursive: true, force: true }); // the snapshots are large; the logs and digests are what matter
process.exit(bad ? 1 : 0);
