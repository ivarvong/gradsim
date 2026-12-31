// Fly the SR-71 with its SAS and autopilot written in Tape (tape/sr71.tape). The simulator asks the program for
// surface commands 30 times a second and records what it flew, so the flight replays without the program.
// A JavaScript twin of the law checks the Tape program's integers call for call, and the committed vectors in
// tape/sr71-law.json (which the Rust tests replay through their own twin) are checked against the program too.
// Usage: TAPE_DIR=… node sr71-flight.ts <sim.wasm> <world dir> <log out> [--write-vectors]
import { readFileSync, writeFileSync } from 'node:fs';
import { loadCore, quantise, Recorder, Replay, parseLog } from '../web/sim-host.js';
import { loadWorld, runwayEnd } from '../web/world.js';
import { tool } from './tape-host.ts';

const [wasmPath, worldDir, logPath, flag] = process.argv.slice(2) as [string, string, string, string?];
const KT = 0.514444, FT = 0.3048, DEG = Math.PI / 180;
const bytes = async (p: string) => { const b = readFileSync(p); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const world = await loadWorld(worldDir + '/', bytes, async (p: string) => JSON.parse(readFileSync(p, 'utf8')));
const core = await loadCore(readFileSync(wasmPath));
core.setTerrainTile(world.tileBytes);
const { end } = runwayEnd(world.manifest, 'HPN', '16');
core.setVehicle('sr71');
core.setTerrainOutside(0);
const program = tool(new URL('./sr71.tape', import.meta.url).pathname);

type Memory = { q_in: number; q_washed: number; q_lagged: number; pitch_integral: number; pitch_ref: number; holding: boolean };
type Flying = {
  p: number; q: number; r: number; ay: number; roll: number; pitch: number; heading: number; tas: number; mach: number; keas: number;
  stick_pitch: number; stick_roll: number; pedal: number; sas: boolean; mode: string; heading_hold: boolean;
  target_heading: number; target_pitch: number; target_mach: number; memory: Memory;
};

// The same law in JavaScript, operation for operation (see tape/sr71.tape for what each line is).
const twin = (m: Flying) => {
  const dt = 1 / 30, deg = 57.29577951308232, g = 9.80665;
  const clamp = (x: number, lo: number, hi: number) => (x < lo ? lo : x > hi ? hi : x);
  const sine = (x: number) => { const x2 = x * x; return x * (1 - x2 / 6 * (1 - x2 / 20 * (1 - x2 / 42 * (1 - x2 / 72)))); };
  const stick = (p: number) => { const x = clamp(p, -1, 1) * 1000; return x >= 0 ? Math.trunc(x + 0.5) : Math.trunc(x - 0.5); };
  const turn = (from: number, to: number) => { const d = (to - from) % 6.283185307179586; return d > 3.141592653589793 ? d - 6.283185307179586 : d < -3.141592653589793 ? d + 6.283185307179586 : d; };
  const k = clamp(150 / clamp(m.keas, 50, 400), 0.4, 2.5);
  const washed = 1.5 / (1.5 + dt) * (m.memory.q_washed + m.q - m.memory.q_in);
  const lagged = m.memory.q_lagged + dt / (2 + dt) * (m.q - m.memory.q_lagged);
  const elevon = m.sas ? clamp(k * (1.6 * washed + 0.25 * lagged) * deg, -6.5, 2.5) : 0;
  const aileron = m.sas ? clamp(-k * 0.15 * m.p * deg, -4, 4) : 0;
  const coordinated = g * sine(m.roll) / clamp(m.tas, 50, 2000);
  const rudder = m.sas ? clamp(k * 2.2 * (m.r - coordinated) * deg + 30 * m.ay / g, -8, 8) : 0;
  const bank = m.heading_hold ? clamp(turn(m.heading, m.target_heading) * clamp(m.tas, 50, 2000) / 196.133, -0.5236, 0.5236) : 0;
  const apRoll = m.heading_hold ? clamp(2 * (bank - m.roll) - 2 * m.p, -0.4, 0.4) : 0;
  const climbKeas = (mach: number) => (mach <= 2.6 ? 450 : 450 - 100 * (mach - 2.6)) * 0.5144444444444444;
  const engaged = m.mode !== 'off';
  const start = m.memory.holding ? m.memory.pitch_ref : m.pitch;
  const machHold = () => { const e = m.mach - m.target_mach; const r = clamp(start + 0.1 * e * dt, -0.1, 0.35); return [r, r + clamp(2 * e, -0.04, 0.04)]; };
  const [reference, command] = m.mode === 'off' ? [m.pitch, m.pitch] : m.mode === 'attitude' ? [m.target_pitch, m.target_pitch]
    : m.mode === 'mach_hold' || m.mach >= m.target_mach ? machHold()
    : (() => { const e = m.keas - climbKeas(m.mach); const r = clamp(start + 0.0004 * e * dt, -0.1, 0.35); return [r, r + clamp(0.002 * e, -0.05, 0.05)]; })();
  const error = command - m.pitch;
  const integral = engaged ? clamp(m.memory.pitch_integral + 0.3 * error * dt, -0.5, 0.5) : 0;
  const apPitch = engaged ? clamp(3 * error + integral, -0.6, 0.6) : 0;
  return {
    pitch: stick(m.stick_pitch + apPitch - elevon / 24), roll: stick(m.stick_roll + apRoll + aileron / 14), yaw: stick(m.pedal - rudder / 20),
    memory: { q_in: m.q, q_washed: washed, q_lagged: lagged, pitch_integral: integral, pitch_ref: reference, holding: engaged },
  };
};

// Cruise at Mach 3.0 and 74 000 ft, 100 000 lb. The pilot engages SAS and Mach hold, turns 30 degrees left on
// the heading hold (at 30 degrees of bank and Mach 3 that takes about 85 s), and at 40 s an unstart of the left
// inlet is commanded. 130 s in all.
const caps: number[] = core.schema.sr71_tank_capacity_kg;
const total = caps.reduce((a, b) => a + b, 0);
core.setSr71Start({ fuel: caps.map((c) => c * 17972 / total), power: 0.71 });
const place = { lat: end.lat, lon: end.lon, heading: end.true_heading, spawn: { kind: 'airborne', height: 74000 * FT, speed: 3.0 * 297.6 } };
core.init(place);
// The core trims an airborne start (pitch for the lift, trim for the moment): fly with that trim.
const trim = core.snapshot().trim;
const rec = new Recorder(core, place, new Date('2026-11-25T17:00:00Z'));
const STEP = 4;
let memory: Memory = { q_in: 0, q_washed: 0, q_lagged: 0, pitch_integral: 0, pitch_ref: 0, holding: false };
let calls = 0, spent = 0, agree = 0, worstBeta = 0, worstBank = 0, unstartAt = -1, peakYaw = 0, peakRoll = 0;
const vectors: { message: Flying; answer: unknown }[] = [];
const heading0 = place.heading * DEG;
for (let tick = 0; tick < 120 * 130; tick += STEP) {
  const s = core.snapshot(), t = tick / 120;
  const message: Flying = {
    p: s.roll_rate, q: s.pitch_rate, r: s.yaw_rate, ay: s.specific_force_y, roll: s.roll, pitch: s.pitch, heading: s.heading,
    tas: s.true_airspeed, mach: s.mach, keas: s.equivalent_airspeed,
    stick_pitch: 0, stick_roll: 0, pedal: 0, sas: true, mode: 'mach_hold', heading_hold: true,
    target_heading: t < 10 ? heading0 : heading0 - 30 * DEG, target_pitch: 0, target_mach: 3.0, memory,
  };
  const t0 = performance.now();
  const answer = await program.call('fly', message);
  spent += performance.now() - t0; calls++;
  if (!answer.ok) throw new Error(`the SR-71 law disengaged at ${t.toFixed(1)} s: ${answer.error}`);
  const js = twin(message);
  if (js.pitch === answer.value.pitch && js.roll === answer.value.roll && js.yaw === answer.value.yaw) agree++;
  if (calls % 7 === 1 && vectors.length < 300) vectors.push({ message, answer: answer.value });
  memory = answer.value.memory;
  const unstart = t >= 40 && t < 41 ? 1 : 0;
  if (unstart && unstartAt < 0) unstartAt = t;
  const controls = quantise(core, [answer.value.pitch / 1000, answer.value.roll / 1000, answer.value.yaw / 1000, trim, 0.71, 0.71, 0, 0, 0, unstart, 0, 1]);
  rec.note(tick, controls);
  core.step(STEP, controls);
  worstBeta = Math.max(worstBeta, Math.abs(s.beta) / DEG);
  worstBank = Math.max(worstBank, Math.abs(s.roll) / DEG);
  if (t > 40 && t < 50) { peakYaw = Math.max(peakYaw, Math.abs(s.yaw_rate) / DEG); peakRoll = Math.max(peakRoll, Math.abs(s.roll_rate) / DEG); }
}
rec.seal(core.get('tick'), core.fingerprint());
const flown = core.snapshot();
writeFileSync(logPath, rec.text());
if (flag === '--write-vectors') writeFileSync(new URL('./sr71-law.json', import.meta.url).pathname, JSON.stringify(vectors, null, 0) + '\n');

// The committed vectors: the Tape program must still answer each as recorded.
const committed: { message: Flying; answer: { pitch: number; roll: number; yaw: number; memory: Memory } }[] =
  JSON.parse(readFileSync(new URL('./sr71-law.json', import.meta.url).pathname, 'utf8'));
let vectorsOk = 0;
for (const v of committed) {
  const a = await program.call('fly', v.message);
  if (a.ok && JSON.stringify(a.value) === JSON.stringify(v.answer)) vectorsOk++;
}
const verdict = new Replay(core, parseLog(rec.text())).finish();
const headingError = Math.abs((((flown.heading - (heading0 - 30 * DEG)) / DEG + 540) % 360) - 180);
// The tests hold programs/sr71.rs to test/fixtures/tape/sr71.wasm (tape/build.sh): it must be this program, byte for byte.
const shipped = new Uint8Array(readFileSync(new URL('../test/fixtures/tape/sr71.wasm', import.meta.url)));
const sameShipped = shipped.length === program.wasm.length && shipped.every((b, i) => b === program.wasm[i]);
console.log(`sr71.tape: ${program.wasmBytes} bytes of Wasm, methods ${program.methods.join(', ')}, no capabilities; test/fixtures/tape/sr71.wasm ${sameShipped ? 'is' : 'is NOT'} this build`);
console.log(`Mach hold ${flown.mach.toFixed(3)} (target 3.000) at ${(flown.altitude_msl / FT).toFixed(0)} ft; heading error after the 30 deg turn ${headingError.toFixed(1)} deg; steepest bank ${worstBank.toFixed(1)} deg; largest sideslip ${worstBeta.toFixed(2)} deg`);
console.log(`left inlet unstart commanded at ${unstartAt.toFixed(1)} s: peak yaw rate ${peakYaw.toFixed(1)} deg/s, roll rate ${peakRoll.toFixed(1)} deg/s with SAS on; ended ${core.statusLabel(flown.status)}`);
console.log(`${calls} calls, ${(spent / calls * 1000).toFixed(0)} microseconds each (JSON in, Wasm, JSON out); at 30 calls a second that is ${(spent / calls * 30 / 10).toFixed(2)}% of real time`);
console.log(`same integers as the JavaScript twin on ${agree} of ${calls} calls; committed law vectors reproduced ${vectorsOk} of ${committed.length}`);
console.log(`replay in WebAssembly without the extension: ${verdict} (${core.fingerprint()})`);
const ok = sameShipped && verdict === 'match' && agree === calls && vectorsOk === committed.length && flown.status === 0 && headingError < 3 && worstBank < 33 && Math.abs(flown.mach - 3.0) < 0.05;
if (!ok) process.exit(1);
