// The parts of the world that several workers make at once, or that are made in pieces between frames, are what one go would have made.
import test from "node:test";
import assert from "node:assert/strict";
import { buffersOf, KINDS } from "../web/gfx/jobkinds.js";
import { limitWorkers, prepareAsset } from "../web/gfx/jobs.js";
import { fitName, FIT_NAME } from "../web/lab/hero/fit.js";
import { turns, NEVER } from "../web/gfx/turns.js";
import { attachModel, build, HALVES, joinHalves, MODULES } from "../web/lab/hero/aircraft/c172/build.js";
import { formsFor, joinShares } from "../web/lab/hero/veg/forest.js";
import { growTree, supports } from "../web/lab/hero/veg/grow.js";
import { SPECIES } from "../web/lab/hero/veg/species.js";

const cross = (data) => structuredClone(data, { transfer: [...buffersOf(data)] }), timeless = ({ timing, ...s }) => s;

test("the Cessna's two halves, made apart, are the whole airplane to the last bit", async () => {
  for (const name of Object.keys(MODULES)) assert.equal(HALVES.filter((h) => new RegExp(h).test(name)).length, 1, `${name} is in one half`);
  const halves = await Promise.all(HALVES.map(async (only) => cross(await KINDS.c172([{ detail: 0.05, only }]))[0]));
  const joined = attachModel(joinHalves(halves)), whole = build({ detail: 0.05 });
  assert.deepEqual(joined.parts, whole.parts); assert.deepEqual(joined.materials, whole.materials); assert.deepEqual(joined.charts, whole.charts);
  assert.deepEqual(joined.lights, whole.lights); assert.deepEqual(timeless(joined.stats), timeless(whole.stats));
  assert.deepEqual(joined.pose({ controls: { pitch: 0.2 } }), whole.pose({ controls: { pitch: 0.2 } }));
});

test("the trees grown in shares are the trees grown one after another", async () => {
  const o = { biome: "ne-oak-hardwood", clump: 1, size: 64, views: 6 }, whole = formsFor(o.biome);
  for (const f of whole) { f.mesh = growTree(SPECIES[f.species], f.seed, { open: f.open, clump: o.clump }); f.mesh.supports = supports(f.mesh, o.views); }
  const grown = await Promise.all([0, 1].map(async (share) => cross(await KINDS.vegetation({ ...o, share, of: 3 }))));
  assert.deepEqual(joinShares([...grown, { atlas: "painted by the third", ms: 0 }]).forms, whole);
});

test("long work stops for a frame when its slice is used up, and not before", async () => {
  let paused = 0, ms = 5; const turn = turns(async () => { paused++; }, () => ms);
  const work = (d) => { const t = performance.now(); while (performance.now() - t < d); };
  assert.equal(turn(), null); work(6);
  const w = turn(); assert.ok(w); await w; assert.equal(paused, 1);
  assert.equal(turn(), null, "a new slice");
  ms = 50; work(8); assert.equal(turn(), null, "the slice is asked for each time: longer in a pause");
  assert.equal(NEVER(), null);
});

test("start-up's workers: no more at once than asked for, and a patient job leaves a place for the next", async (t) => {
  const was = globalThis.Worker, running = new Map(), order = [];
  const urls = []; globalThis.Worker = class { constructor(url, { name }) { this.name = name; urls.push(String(url)); } postMessage() { order.push(this.name); running.set(this.name, () => this.onmessage({ data: { value: this.name } })); } terminate() { running.delete(this.name); } };
  Object.defineProperty(globalThis, "navigator", { value: { hardwareConcurrency: 16 }, configurable: true }); t.after(() => { globalThis.Worker = was; limitWorkers(3); });
  const settle = () => new Promise((r) => setImmediate(r)), end = async (name) => { running.get(name)(); await settle(); };
  limitWorkers(3);
  const all = ["frame", "cabin"].map((n) => prepareAsset("x", 0, n)); all.push(prepareAsset("x", 0, "lods", { patient: true }), prepareAsset("x", 0, "ground"), prepareAsset("x", 0, "airport")); await settle();
  assert.deepEqual(order, ["frame", "cabin", "ground"], "the one the picture waits for goes past the patient one");
  await end("frame"); assert.deepEqual(order.slice(3), ["airport"]);
  await end("cabin"); assert.equal(order.length, 4, "two run: the third place stays free");
  await end("ground"); assert.deepEqual(order.slice(4), ["lods"]);
  await end("airport"); await end("lods");
  assert.deepEqual(await Promise.all(all), ["frame", "cabin", "lods", "ground", "airport"]);
  // A worker sees neither the screen nor the page's address: the sizes the page chose go with it, and fit.js reads them there.
  for (const u of urls) assert.equal(fitName({ search: new URL(u).search }), FIT_NAME); assert.match(urls[0], /\?fit=(full|phone)$/);
});
