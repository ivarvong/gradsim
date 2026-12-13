// Procedural textures made in a worker (gfx/texgen-worker.js), so building them does not hold the page's main
// thread: the pavement's micro-texture was 260 to 450 ms of the boot's 1.6 s task, and the clouds' shape noise 180 to
// 240 ms in 12 ms slices across the first frames of flight (gradsim-pacing-2026-12-12). `texgen(kind, ...args)` is a
// promise of the bytes, the same for the same arguments (one job each, shared); the page starts them at boot, while
// it waits for the network, and the renderer waits for them (render.js warm) before its first frame. Where there is no
// module worker (node, an old browser) the bytes are made here, a turn of the event loop later.
import { microTexture } from "./pavement.js";
import { shapeNoise } from "./cloudnoise.js";

const LOCAL = { micro: (size) => microTexture(size), shape: (n, cells, seed) => shapeNoise(n, cells, seed) };
const jobs = new Map(), waiting = new Map();
let worker, seq = 0;
function start() {
  if (worker !== undefined) return worker;
  worker = null;
  try {
    if (typeof Worker === "function" && typeof location !== "undefined") {
      worker = new Worker(new URL("./texgen-worker.js", import.meta.url), { type: "module" });
      worker.onmessage = ({ data }) => { const w = waiting.get(data.id); waiting.delete(data.id); if (w) data.error ? w.reject(new Error(data.error)) : w.resolve(data.bytes); };
      worker.onerror = () => { for (const [, w] of waiting) w.fallback(); waiting.clear(); worker = null; };
    }
  } catch { worker = null; }
  return worker;
}
/** The bytes of procedural texture `kind` ("micro": size; "shape": n, cells, seed), made off the main thread. */
export function texgen(kind, ...args) {
  const key = kind + ":" + args.join(",");
  if (!jobs.has(key)) {
    const local = () => new Promise((r) => setTimeout(r, 0)).then(() => LOCAL[kind](...args));
    const w = start();
    jobs.set(key, w ? new Promise((resolve, reject) => {
      const id = ++seq;
      waiting.set(id, { resolve, reject, fallback: () => local().then(resolve, reject) });
      w.postMessage({ id, kind, args });
    }) : local());
  }
  return jobs.get(key);
}
/** Every job asked for so far, settled (for the renderer's warm-up). */
export const texgenSettled = () => Promise.allSettled([...jobs.values()]);
