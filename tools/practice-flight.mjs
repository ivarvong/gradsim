// Fly the page, including its real WASM physics and analog control path. Only
// the frame clock, renderer and browser I/O are replaced by the page harness.
// node tools/practice-flight.mjs [runway|power180|ils]
import { practicePilot } from "./practice-pilot.mjs";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { boot, frames, drawn } from "../test/support/page.mjs";
import { parseLog, Replay } from "../web/sim-host.js";

const starts = ["runway", "power180", "ils"];
const scenario = process.argv[2];
if (!scenario) {
  // Each flight page owns a window for its lifetime.
  for (const start of starts) {
    const result = spawnSync(process.execPath, [import.meta.filename, start], { stdio: "inherit" });
    if (result.status !== 0) process.exitCode = 1;
  }
} else {
  assert.ok(starts.includes(scenario), "Expected runway, power180 or ils");
  await fly(scenario);
}

async function fly(start) {
  const ils = start === "ils", idle = start === "power180";
  const url = "?mode=flight&pilot=dual&t=2026-12-20T18:54:52Z&start=" + start + (ils ? "&place=kjac&wx=marine-layer" : "");
  const layers = "approach,energy,pattern" + (ils ? ",ils" : "");
  const sim = await boot(url + "&show=" + layers);
  frames(2);
  const deck = window.flightDeck, pilot = practicePilot(ils, idle);
  const commands = [], phases = new Set();
  let minTrim = Infinity, maxTrim = -Infinity, pressure = 0;
  const first = sim.core.get("tick");
  let maxLoc = 0, maxGs = 0, maxTurn = 0, hornHeight = 0;
  for (let n = 0; n < 4200; n++) {
    const obs = deck.read();
    assert.equal(obs.mode, "live", sim.message());
    assert.equal(obs.autopilot, false);
    const { pattern: r, ils: receiver } = obs.training;
    const { phase, hold, tap, axes } = pilot(obs, n / 10);
    phases.add(phase);
    minTrim = Math.min(minTrim, obs.controls.trim);
    maxTrim = Math.max(maxTrim, obs.controls.trim);
    pressure += Math.abs(obs.controls.pitch);
    assert.ok(![...hold, ...tap].some(id => /^(pitch|roll|throttle|trim)\./.test(id)));
    if (phase === "rollout" || phase === "flare" || parseInt(obs.hud.height) <= 50) assert.equal(axes.trim, 0);
    assert.ok(Math.abs(axes.pitch - obs.controls.pitch) <= 0.180001, "pitch travel in 100 ms");
    assert.ok(Math.abs(axes.roll - obs.controls.roll) <= 0.100001, "roll travel in 100 ms");
    if (idle) assert.equal(obs.hud.throttlePct, 0);
    if (obs.stallHorn) hornHeight = Math.max(hornHeight, parseInt(obs.hud.height) || 0);
    if (ils && phase === "final" && r.heightFt > 200) {
      assert.ok(Number.isFinite(receiver.localizer) && Number.isFinite(receiver.glideslope));
      maxLoc = Math.max(maxLoc, Math.abs(receiver.localizer));
      maxGs = Math.max(maxGs, Math.abs(receiver.glideslope));
    }
    if (ils && phase === "rollout") assert.equal(receiver.glideslope, null, "no GS behind the aim point");
    if (ils && r.heightFt < 300 && !r.landings) maxTurn = Math.max(maxTurn, Math.abs(obs.panel.turnDegSec));
    if (phase === "rollout" && obs.panel.kias < 4) break;
    const cmd = { ms: 100, hold, tap, axes };
    commands.push(cmd);
    const pending = deck.step(cmd);
    frames(8, 1000 / 30);
    assert.equal((await pending).elapsedMs, 100);
    drawn.length = 0;
  }
  const last = deck.read(), r = last.training.pattern, text = sim.log();
  const path = resolve("out/flights");
  mkdirSync(path, { recursive: true });
  writeFileSync(resolve(path, start + ".simlog"), text);
  const log = parseLog(text), touchdown = r.history[0];
  const report = { start, url, layers, first, seconds: commands.length / 10, phases: [...phases],
    trimRange: [minTrim, maxTrim], meanAbsPitch: pressure / (commands.length + 1),
    touchdown, hornHeight, ...(ils ? { maxLoc, maxGs, maxTurn } : {}), fingerprint: log.end.fingerprint };
  console.log(report);
  writeFileSync(resolve(path, start + ".json"), JSON.stringify({ ...report, commands }));
  assert.ok(maxTrim - minTrim > 0.03, "sustained yoke pressure was trimmed out");
  assert.ok(report.meanAbsPitch < 0.06, "pilot is fighting the trim");
  assert.equal(log.end.tick, first + commands.length * 12);
  assert.equal(r.landings, 1);
  assert.equal(last.hud.height, "ON GROUND");
  assert.ok(last.panel.kias < 4 && Math.abs(r.rightFt) < 30 && r.alongFt < r.lengthFt);
  assert.ok(touchdown.onRunway && touchdown.first !== "nose");
  assert.ok(Math.abs(touchdown.acrossFt) < 15 && Math.abs(touchdown.crabDeg) < 5);
  assert.ok(touchdown.sinkFpm < 350 && hornHeight < 30);
  // Simulator regression budgets, not real-world grading standards.
  assert.ok(touchdown.targetErrorFt >= 0 && touchdown.targetErrorFt < (idle ? 200 : 350));
  if (idle) assert.ok(log.rows.every(row => row.tick < first || row.controls[4] === 0));
  if (ils) assert.ok(maxLoc < 0.15 && maxGs < 0.4 && maxTurn < 10);
  if (!ils && !idle) assert.deepEqual([...phases], ["takeoff", "climb", "cross", "downwind", "abeam", "base", "final", "flare", "rollout"]);
  assert.equal(new Replay(sim.core, log).finish(), "match");
}
