// Work done off the page's main thread, in module workers (gfx/jobs-worker.js), so it does not hold the frame loop
// or the boot: the procedural textures (the pavement's micro-texture was 260 to 450 ms of the boot's 1.6 s task, the
// clouds' shape noise 180 to 240 ms in 12 ms slices across the first frames) and the airport's geometry (350 ms) and
// runway tone (180 ms) (gradsim-pacing-2026-12-12). `job(kind, args)` is a promise of the result; with `key`, one job
// for the same key, shared (the textures, which the page starts at boot while it waits for the network). `transfer`:
// the arguments' buffers to move to the worker instead of copying (the caller gives them up). Where there is no module
// worker (node, an old browser), or it fails, the result is made here, a turn of the event loop later.
import { KINDS } from "./jobkinds.js";
import { FIT, FITS, FIT_NAME } from "../lab/hero/fit.js";

// A worker can't see the screen or the page's address, so it is told the sizes the page chose (fit.js reads its own address): left to
// itself it would make a tablet's maps at a computer's size.
const FITTED = "?fit=" + FIT_NAME + (FIT === FITS[FIT_NAME] ? "" : "&smaller");

const shared = new Map();
// A few workers, each job to the one with the fewest waiting (CHOSEN: up to 3, one core left to the page): with one,
// the airport's geometry queued behind the boot's textures and the renderer waited 1.9 s for it.
let pool, seq = 0;
function start() {
  if (pool !== undefined) return pool;
  pool = [];
  try {
    if (typeof Worker === "function" && typeof location !== "undefined") {
      const n = Math.min(3, Math.max(1, (globalThis.navigator?.hardwareConcurrency ?? 2) - 1));
      for (let k = 0; k < n; k++) {
        const w = { worker: new Worker(new URL("./jobs-worker.js" + FITTED, import.meta.url), { type: "module" }), waiting: new Map() };
        w.worker.onmessage = ({ data }) => { const j = w.waiting.get(data.id); w.waiting.delete(data.id); if (j) data.error ? j.reject(new Error(data.error)) : j.resolve(data.value); };
        w.worker.onerror = () => { for (const [, j] of w.waiting) j.fallback(); w.waiting.clear(); pool = pool.filter((x) => x !== w); };
        pool.push(w);
      }
    }
  } catch { pool = []; }
  return pool;
}
const local = (kind, args) => new Promise((r) => setTimeout(r, 0)).then(() => KINDS[kind](...args));
/** The result of `kind` (gfx/jobkinds.js) for `args`, made off the main thread. */
export function job(kind, args, { key = null, transfer = [] } = {}) {
  if (key !== null && shared.has(key)) return shared.get(key);
  const workers = start(), w = workers.length ? workers.reduce((a, b) => (b.waiting.size < a.waiting.size ? b : a)) : null;
  // Arguments moved to the worker are gone from here: if it fails after taking them, the job fails rather than
  // running here on emptied buffers.
  const p = w ? new Promise((resolve, reject) => {
    const id = ++seq;
    w.waiting.set(id, { resolve, reject, fallback: () => (transfer.length ? reject(new Error(kind + ": worker failed")) : local(kind, args).then(resolve, reject)) });
    w.worker.postMessage({ id, kind, args }, transfer);
  }) : local(kind, args);
  if (key !== null) shared.set(key, p);
  return p;
}

// Startup jobs have large, temporary working sets (notably the aircraft's
// cross-section tables). Use the same protocol, but release each worker as
// soon as it transfers the result. null leaves the caller's local path intact.
// No more of them at once than `limitWorkers` says (lab/hero/fit.js: each holds its own copy of what it works on), nor
// than the cores there are beside the page's: more would only slow each other, and the one the first picture waits for.
// `patient`: a job others should not wait behind leaves one place free, for whoever comes while it works.
let limit = 3, running = 0;
const queue = [];
export const limitWorkers = (n) => { limit = n; };
const places = () => Math.max(2, Math.min(limit, (globalThis.navigator?.hardwareConcurrency ?? 4) - 1));
const next = () => { const k = queue.findIndex((q) => running + (q.patient ? 1 : 0) < places()); if (k >= 0) { running++; queue.splice(k, 1)[0].go(); next(); } };
const place = (patient) => new Promise((go) => { queue.push({ go, patient }); next(); });
export async function prepareAsset(kind, input, name = kind, { patient = false } = {}) {
  if (typeof Worker === "undefined") return null;
  await place(patient);
  let worker, timer;
  const start = performance.now();
  try {
    worker = new Worker(import.meta.resolve("./jobs-worker.js") + FITTED, { type: "module", name });
    return await new Promise((resolve, reject) => {
      worker.onmessage = ({ data }) => data.error ? reject(new Error(data.error)) : resolve(data.value);
      worker.onerror = e => { e.preventDefault(); reject(new Error(e.message || "worker failed")); };
      worker.onmessageerror = () => reject(new Error("unreadable response"));
      timer = setTimeout(() => reject(new Error("worker timeout")), 30000);
      worker.postMessage({ id: 1, kind, args: [input] });
    });
  } catch (e) {
    console.warn("Preparing " + name + " locally:", e);
    return null;
  } finally {
    clearTimeout(timer);
    worker?.terminate();
    running--; next();
    performance.measure("sim:prepare-" + name, { start });
  }
}
