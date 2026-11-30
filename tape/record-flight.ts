// Fly the simulator in WebAssembly, record the flight through the Tape recorder the way an unreliable client
// would (repeats, out of order, early end), read the log back, and check it is the flight that was flown.
// Usage: TAPE_DIR=… node record-flight.ts <sim.wasm> <world dir> <log out>
import { readFileSync, writeFileSync } from 'node:fs';
import { loadCore, quantise, Recorder } from '../web/sim-host.js';
import { loadWorld, runwayEnd } from '../web/world.js';
import { service } from './tape-host.ts';

const [wasmPath, worldDir, logPath] = process.argv.slice(2) as [string, string, string];
const KT = 0.514444;
const bytes = async (p: string) => { const b = readFileSync(p); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const world = await loadWorld(worldDir + '/', bytes, async (p: string) => JSON.parse(readFileSync(p, 'utf8')));
const core = await loadCore(readFileSync(wasmPath));
core.setTerrainTile(world.tileBytes);
const { end } = runwayEnd(world.manifest, 'HPN', '16');
const place = { lat: end.lat, lon: end.lon, heading: end.true_heading };

// The flight: take off from runway 16 and climb straight ahead for 60 seconds.
core.init(place);
const rec = new Recorder(core, place, new Date('2026-11-25T17:00:00Z'));
for (let tick = 0; tick < 7200; tick += 4) {
  const s = core.snapshot();
  const pitch = s.contacts > 0 ? (s.indicated_airspeed > 55 * KT ? 0.35 : 0) : Math.max(-0.5, Math.min(0.6, (0.14 - s.pitch) * 4 + 0.1));
  const controls = quantise(core, [pitch, s.contacts > 0 ? 0 : Math.max(-0.4, Math.min(0.4, -s.roll * 1.5)), 0, 0, 1, 0]);
  rec.note(tick, controls);
  core.step(4, controls);
}
rec.seal(core.get('tick'), core.fingerprint());
const flown = rec.text();

// Split the log the way a streaming client would: the header, numbered chunks of rows, the end.
const lines = flown.trimEnd().split('\n');
const header = lines.filter(l => !l.startsWith('row ') && !l.startsWith('end ')).join('\n') + '\n';
const rows = lines.filter(l => l.startsWith('row '));
const chunks: string[] = [];
for (let i = 0; i < rows.length; i += 40) chunks.push(rows.slice(i, i + 40).join('\n') + '\n');
const [, endTick, print] = lines.at(-1)!.split(' ') as [string, string, string];

const recorder = service(new URL('./recorder.tape', import.meta.url).pathname);
const id = 'hpn-16-departure';
const post = (path: string, body: unknown) => recorder.request('POST', path, JSON.stringify(body));
const seen: string[] = [];
const expect = async (what: string, got: Promise<{ status: number; body: string; steps: number }>, status: number) => {
  const a = await got;
  if (a.status !== status) throw new Error(`${what}: expected ${status}, got ${a.status} ${a.body}`);
  seen.push(`${what}: ${a.status}`);
  return a;
};

await expect('begin', post('/flights', { id, header }), 201);
await expect('begin again (a retry)', post('/flights', { id, header }), 200);
await expect('a chunk for a flight never begun', post('/flights/nope/chunks', { seq: 0, rows: 'row 0 0 0 0 0 0 0\n' }), 404);
await expect('read the log before the end', recorder.request('GET', `/flights/${id}/log`), 409);
// Chunks arrive last first, and every one is sent twice.
let steps = 0;
for (let seq = chunks.length - 1; seq >= 0; seq--) {
  if (seq === 1) await expect('end with a chunk still missing', post(`/flights/${id}/end`, { tick: Number(endTick), fingerprint: print, chunks: chunks.length }), 409);
  const first = await post(`/flights/${id}/chunks`, { seq, rows: chunks[seq] });
  const again = await post(`/flights/${id}/chunks`, { seq, rows: chunks[seq] });
  if (first.status !== 201 || again.status !== 200) throw new Error(`chunk ${seq}: ${first.status} then ${again.status}`);
  steps += first.steps;
}
seen.push(`${chunks.length} chunks, each sent twice, last first: 201 then 200 every time`);
await expect('a malformed chunk', post(`/flights/${id}/chunks`, { seq: -1, rows: '' }), 400);
await expect('end', post(`/flights/${id}/end`, { tick: Number(endTick), fingerprint: print, chunks: chunks.length }), 201);
await expect('end again (a retry)', post(`/flights/${id}/end`, { tick: Number(endTick), fingerprint: print, chunks: chunks.length }), 200);
await expect('a chunk after the end', post(`/flights/${id}/chunks`, { seq: 999, rows: 'row 9 0 0 0 0 0 0\n' }), 409);
const read = await expect('read the log', recorder.request('GET', `/flights/${id}/log`), 200);

writeFileSync(logPath, read.body);
const broken = recorder.broken();
console.log(`recorder.tape: ${recorder.wasmBytes} bytes of Wasm, build ${recorder.build}`);
for (const line of seen) console.log(`  ${line}`);
console.log(`flight: ${rows.length} rows to tick ${endTick}; stored in ${chunks.length} chunks; a chunk costs about ${Math.round(steps / chunks.length)} steps; reading the log back cost ${read.steps} steps`);
console.log(`log read back is ${read.body === flown ? 'byte-identical to' : 'DIFFERENT from'} the log the simulator wrote (${flown.length} bytes)`);
console.log(`invariants: ${broken.length === 0 ? 'both hold' : 'BROKEN: ' + broken.map(b => b.name).join('; ')}`);
if (read.body !== flown || broken.length > 0) process.exit(1);
