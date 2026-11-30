// Fly the simulator with an autopilot written in Tape. The simulator calls the Tape program for stick positions
// and records what it flew, so the flight replays without the autopilot present.
// Usage: TAPE_DIR=… node autopilot-flight.ts <sim.wasm> <world dir> <log out>
import { readFileSync, writeFileSync } from 'node:fs';
import { loadCore, quantise, Recorder, Replay, parseLog } from '../web/sim-host.js';
import { loadWorld, runwayEnd } from '../web/world.js';
import { tool } from './tape-host.ts';

const [wasmPath, worldDir, logPath] = process.argv.slice(2) as [string, string, string];
const KT = 0.514444, FT = 0.3048, DEG = Math.PI / 180;
const bytes = async (p: string) => { const b = readFileSync(p); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const world = await loadWorld(worldDir + '/', bytes, async (p: string) => JSON.parse(readFileSync(p, 'utf8')));
const core = await loadCore(readFileSync(wasmPath));
core.setTerrainTile(world.tileBytes);
const { end } = runwayEnd(world.manifest, 'HPN', '16');
const place = { lat: end.lat, lon: end.lon, heading: end.true_heading };
const autopilot = tool(new URL('./autopilot.tape', import.meta.url).pathname);

// The same law in JavaScript, to check the Tape program computes the same integers.
const twin = (m: { roll: number; pitch: number; heading: number; target_heading: number; target_pitch: number }) => {
  const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));
  const round = (x: number) => (x >= 0 ? Math.trunc(x + 0.5) : Math.trunc(x - 0.5));
  let d = (m.target_heading - m.heading) % (2 * Math.PI);
  d = d > Math.PI ? d - 2 * Math.PI : d < -Math.PI ? d + 2 * Math.PI : d;
  const bank = Math.max(-0.35, Math.min(0.35, d * 1.2));
  return { pitch: round(clamp((m.target_pitch - m.pitch) * 4 + 0.1, -0.5, 0.6) * 1000), roll: round(clamp((bank - m.roll) * 1.5, -0.4, 0.4) * 1000) };
};

core.init(place);
const rec = new Recorder(core, place, new Date('2026-11-25T17:00:00Z'));
const STEP = 4;                               // the autopilot is asked 30 times a second
const targets = [{ from: 0, heading: 150 }, { from: 45, heading: 110 }, { from: 100, heading: 200 }];
let calls = 0, spent = 0, agree = 0, worstBank = 0, engagedAt = -1;
const trace: { t: number; heading: number; target: number }[] = [];
for (let tick = 0; tick < 120 * 170; tick += STEP) {
  const s = core.snapshot(), t = tick / 120;
  const target = targets.findLast(x => t >= x.from)!.heading;
  let pitch = s.indicated_airspeed > 55 * KT ? 350 : 0, roll = 0;
  // Hand-flown rotation; the Tape autopilot takes both axes once the wheels are off the ground.
  if (s.contacts === 0) {
    if (engagedAt < 0) engagedAt = t;
    const message = { roll: s.roll, pitch: s.pitch, heading: s.heading, target_heading: target * DEG, target_pitch: 0.14 };
    const t0 = performance.now();
    const answer = await autopilot.call('steer', message);
    spent += performance.now() - t0; calls++;
    if (!answer.ok) throw new Error(`autopilot disengaged at ${t.toFixed(1)} s: ${answer.error}`);
    ({ pitch, roll } = answer.value);
    const js = twin(message);
    if (js.pitch === pitch && js.roll === roll) agree++;
    worstBank = Math.max(worstBank, Math.abs(s.roll) / DEG);
  }
  const controls = [pitch, roll, Math.round(roll * 0.4), 0, 1000, 0];
  rec.note(tick, controls);
  core.step(STEP, controls);
  if (tick % (120 * 5) === 0) trace.push({ t, heading: s.heading / DEG, target });
}
rec.seal(core.get('tick'), core.fingerprint());
const flown = core.snapshot();
writeFileSync(logPath, rec.text());

const at = (t: number) => trace.find(x => x.t >= t)!;
const error = (x: { heading: number; target: number }) => Math.abs(((x.heading - x.target + 540) % 360) - 180);
const refused = await autopilot.call('steer', { roll: 1.2, pitch: 0, heading: 0, target_heading: 0, target_pitch: 0 });
const verdict = new Replay(core, parseLog(rec.text())).finish();

console.log(`autopilot.tape: ${autopilot.wasmBytes} bytes of Wasm, methods ${autopilot.methods.join(', ')}, no capabilities`);
console.log(`engaged at ${engagedAt.toFixed(1)} s; heading error ${error(at(40)).toFixed(1)} deg before the first turn, ${error(at(95)).toFixed(1)} deg after turning to 110, ${error(at(165)).toFixed(1)} deg after turning to 200`);
console.log(`steepest bank ${worstBank.toFixed(1)} deg; ended at ${(flown.altitude_msl / FT).toFixed(0)} ft MSL, ${(flown.indicated_airspeed / KT).toFixed(0)} kt, ${core.statusLabel(flown.status)}`);
console.log(`${calls} calls, ${(spent / calls * 1000).toFixed(0)} microseconds each (JSON in, Wasm, JSON out); at 30 calls a second that is ${(spent / calls * 30 / 10).toFixed(2)}% of real time`);
console.log(`same integers as the JavaScript twin on ${agree} of ${calls} calls`);
console.log(`past 60 degrees of bank it ${refused.ok ? 'still answers a stick position (WRONG)' : 'refuses, with its own error value ' + refused.error}`);
console.log(`replay in WebAssembly without the autopilot: ${verdict}`);
// The two-axis autopilot has no rudder and a proportional heading law: at full power the propeller's left-turning
// tendencies (no longer absent since the engine and propeller model) need right rudder, so it holds heading with a
// small steady bank and about 3 degrees of heading error. Accepted up to 4 degrees.
const ok = verdict === 'match' && agree === calls && !refused.ok && flown.status === 0 && error(at(95)) < 4 && error(at(165)) < 4 && worstBank < 30;
if (!ok) process.exit(1);
