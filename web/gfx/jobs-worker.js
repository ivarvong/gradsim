// The page's worker (gfx/jobs.js): makes what gfx/jobkinds.js lists and moves the result back without a copy.
import { KINDS, buffersOf } from "./jobkinds.js";

self.onmessage = async ({ data: { id, kind, args } }) => {
  try { const value = await KINDS[kind](...args); self.postMessage({ id, value }, [...buffersOf(value)]); }
  catch (err) { self.postMessage({ id, error: String(err?.stack ?? err) }); }
};
