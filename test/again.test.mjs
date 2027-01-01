// The graphics stop (an iPhone, 31 December 2026): the page starts them again, the flight in its address, and never for ever.
import { test } from "node:test";
import assert from "node:assert/strict";
import { partOf, planAgain, watchGraphics, SAID, GAVE_UP } from "../web/again.js";
import { PARTS, SMALLER_KEY, WITHOUT_KEY } from "../web/lab/hero/fit.js";
import { createFlight, createWitness } from "../web/lab/hero/gpu.js";

const MIN = 60000, memory = (m = new Map()) => ({ m, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => { m.set(k, v); } });
/** A page: what it saved, said and how often it started again. Each has its own ears, as each load has. */
function page(store, { phone = true, at = 0, hidden = false } = {}) {
  const heard = {}, was = globalThis.addEventListener; globalThis.addEventListener = (t, f) => { heard[t] = f; };
  const doc = Object.assign(new EventTarget(), { visibilityState: hidden ? "hidden" : "visible" }), p = { log: [], fire: (t, detail) => heard[t]({ detail }), doc };
  p.first = watchGraphics({ save: () => p.log.push("save"), say: (t) => p.log.push(t), reload: () => p.log.push("reload"), release: () => p.log.push("release"), wait: 0, phone, store, doc, now: () => at });
  globalThis.addEventListener = was;
  return p;
}

test("a lost chip: the flight goes into the address, the graphics are let go of, the page starts again, a size down on a phone, and says so once", () => {
  const store = memory(), one = page(store);
  assert.equal(one.first, null);
  one.fire("sim:gpulost"); one.fire("sim:gpulost");
  assert.deepEqual(one.log, ["save", "release", "reload"]);
  assert.equal(store.getItem(SMALLER_KEY), "1");
  assert.equal(page(store).first, SAID);
  assert.equal(page(store).first, null, "a reload by hand is not a failure");
});

test("a phone that keeps failing: each start asks for less than the one before, then the page says that it stops", () => {
  const store = memory(), left = [];
  for (const at of ["clouds", "start", "flight", "flight"]) {
    const p = page(store, { at: left.length * MIN }); p.fire("sim:gpulost", `unknown; at=${at} start=1 size=phone`);
    left.push([p.log.at(-1), store.getItem(SMALLER_KEY), store.getItem(WITHOUT_KEY)]);
  }
  assert.deepEqual(left, [["reload", "", "clouds"], ["reload", "1", "clouds"], ["reload", "1", PARTS.join()], [GAVE_UP, "1", PARTS.join()]]);
  assert.equal(page(store, { at: 5 * MIN }).first, null, "what it said stands: no new line on top of it");
  const later = page(store, { at: 30 * MIN }); later.fire("sim:gpulost");
  assert.deepEqual(later.log, ["save", "release", "reload"], "it held for half an hour: once more");
});

test("a part costs itself, not the size of the rest; two at once can't be told apart", () => {
  const plan = (part, o = {}) => planAgain([], 0, { phone: true, part, ...o });
  assert.deepEqual(plan("vegetation"), { start: true, past: [0], smaller: false, without: ["vegetation"] });
  assert.deepEqual(plan("vegetation", { without: ["vegetation"] }), { start: true, past: [0], smaller: true, without: ["vegetation"] });
  assert.deepEqual(plan("clouds+occlusion"), { start: true, past: [0], smaller: true, without: [] });
  assert.equal(partOf("destroyed; at=objects start=2 size=phone"), "objects"); assert.equal(partOf("no light; at=clouds start=1"), ""); assert.equal(partOf(undefined), "");
});

test("a computer: as it was the first time, then as a phone", () => {
  const store = memory(), seen = [];
  for (const at of [0, MIN, 2 * MIN]) { const p = page(store, { at, phone: false }); p.fire("sim:gpudropped", "1 of 9 done once; at=surface"); seen.push([store.getItem(SMALLER_KEY), store.getItem(WITHOUT_KEY)]); }
  assert.deepEqual(seen, [["", ""], ["", "surface"], ["1", "surface"]]);
});

test("the messages tell nobody to close an app", () => { for (const t of [SAID, GAVE_UP]) { assert.doesNotMatch(t, /close|tab|app/i); assert.ok(t.length < 120); } });

test("lost in the background: started again when it is looked at, and held against nobody", () => {
  const store = memory();
  for (let k = 0; k < 5; k++) {
    const p = page(store, { hidden: true }); p.fire("sim:gpulost");
    assert.deepEqual(p.log, [], "not while nobody looks");
    p.doc.visibilityState = "visible"; p.doc.dispatchEvent(new Event("visibilitychange"));
    assert.deepEqual(p.log, ["save", "release", "reload"]);
  }
  assert.ok(!store.getItem(SMALLER_KEY)); assert.ok(!store.getItem(WITHOUT_KEY));
});

test("refused in the background and noticed on coming back: the same size again, and held against nobody", () => {
  const store = memory();
  for (let k = 0; k < 4; k++) {
    const p = page(store, { at: k * MIN }); p.doc.dispatchEvent(new Event("visibilitychange")); p.fire("sim:gpudropped");
    assert.deepEqual(p.log, ["save", "release", "reload"]);
  }
  assert.ok(!store.getItem(SMALLER_KEY)); assert.ok(!store.getItem(WITHOUT_KEY));
});

test("a look that goes missing accuses nobody, and the next one still tells", async () => {
  const a = chip(new Set([3])); a.send(); assert.equal(await a.witness.look(), null); a.send();   // the third is lost: a bake
  assert.equal((await a.witness.look()).once, 1);
  const b = chip(new Set([5, 7])); b.send(); b.send("frame"); assert.equal(await b.witness.look(), null); b.send();   // the fifth is the look itself
  assert.equal(await b.witness.look(), null); assert.deepEqual(b.events, [], "old numbers, and everything was done");
  b.device.queue.writeTexture(); b.send(); assert.equal(await b.witness.look(), null, "its own look lost again");
  assert.equal(await b.witness.look(), null); assert.deepEqual(b.events, []);
});

test("without storage it does not go round for ever", () => {
  const p = page({ getItem() { throw new Error("no"); }, setItem() { throw new Error("no"); } }); p.fire("sim:gpulost");
  assert.deepEqual(p.log, ["save", "release", GAVE_UP]);
});

/** A chip that does what it is sent, but for the submissions `drop` names (from 1), and says nothing about it. */
function chip(drop, errors) {
  Object.assign(globalThis, { GPUBufferUsage: { STORAGE: 1, COPY_SRC: 2, COPY_DST: 4, MAP_READ: 8 } });
  const events = []; globalThis.dispatchEvent = (e) => events.push(`${e.type} ${e.detail}`);
  const n = [0, 0, 0]; let k = 0;
  const device = { createBuffer: () => ({ data: new Uint32Array(3), async mapAsync() {}, getMappedRange() { return this.data.buffer.slice(0); }, unmap() {} }),
    createShaderModule: () => ({}), createComputePipeline: () => ({ getBindGroupLayout: () => ({}) }), createBindGroup: () => ({}),
    createCommandEncoder() { const does = []; return { beginComputePass: () => ({ setPipeline() {}, setBindGroup() {}, dispatchWorkgroups: (w) => does.push(() => { n[w - 1]++; }), end() {} }), copyBufferToBuffer: (a, _, b) => does.push(() => { b.data.set(n); }), finish: () => does }; },
    queue: { submit(list) { k++; if (!drop.has(k)) for (const does of list) for (const f of does) f(); }, writeTexture() {}, copyExternalImageToTexture() {} } };
  const witness = createWitness(device, errors), send = (label) => device.queue.submit([device.createCommandEncoder(label && { label }).finish()]);
  return { events, witness, send, device };
}

test("work done once and thrown away is noticed; a thrown away frame is drawn again anyway", async () => {
  const a = chip(new Set([2])); a.send("frame"); a.send(); a.send("frame");
  assert.deepEqual(await a.witness.look(), { frames: 0, once: 1, written: false }); assert.deepEqual(a.events, ["sim:gpudropped 1 of 1 done once, 0 of 2 frames"]);
  assert.equal(await a.witness.look(), null, "said once");
  const b = chip(new Set([4])); b.send(); b.send("frame"); assert.equal(await b.witness.look(), null);   // (the look is the third)
  b.send("frame"); b.send(); assert.equal((await b.witness.look()).frames, 1); assert.deepEqual(b.events, [], "a frame, beside work that was done");
  const c = chip(new Set([3])); c.send("frame"); assert.equal(await c.witness.look(), null);
  c.device.queue.writeTexture(); c.send("frame"); assert.equal((await c.witness.look()).written, true); assert.equal(c.events.length, 1, "a picture on its way to the chip");
});

test("a sound chip is never accused", async () => {
  const a = chip(new Set());
  for (let k = 0; k < 90; k++) { a.send(k % 3 ? "frame" : undefined); if (k % 7 === 0) assert.equal(await a.witness.look(), null); }
  assert.deepEqual(a.events, []);
  const errors = [], b = chip(new Set([1]), errors); b.send(); b.send(); errors.push("a refused command buffer"); assert.equal(await b.witness.look(), null, "an error of ours is told as one");
  assert.deepEqual(b.events, []);
});

test("waiting for the chip: for what was sent until now, though frames keep coming, and never for ever", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const ends = [], queue = { submit() {}, onSubmittedWorkDone: () => new Promise((r) => ends.push(r)) }, flight = createFlight({ queue });
  await flight.caughtUp(); await flight.idle();
  queue.submit([]); queue.submit([]); let caught = false, idle = false;
  flight.caughtUp().then(() => { caught = true; }); flight.idle().then(() => { idle = true; }); queue.submit([]);
  ends[0](); ends[1](); ends[2](); await new Promise(setImmediate);
  assert.ok(caught); assert.ok(!idle, "one came after"); assert.match(flight.story(), /^jobs=1\/\d+ms longest=\d+ms$/);
  t.mock.timers.tick(8000); await new Promise(setImmediate); assert.ok(idle, "gives up");
});
