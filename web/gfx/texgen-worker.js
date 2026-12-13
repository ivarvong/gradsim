// The procedural textures, made off the page's main thread (gfx/texgen.js): the pavement's micro-texture and the
// clouds' shape noise. Pure functions of their arguments, so the worker gives the same bytes the page would.
import { microTexture } from "./pavement.js";
import { shapeNoise } from "./cloudnoise.js";

const MAKE = { micro: (size) => microTexture(size), shape: (n, cells, seed) => shapeNoise(n, cells, seed) };
self.onmessage = ({ data: { id, kind, args } }) => {
  try { const bytes = MAKE[kind](...args); self.postMessage({ id, bytes }, [bytes.buffer]); }
  catch (err) { self.postMessage({ id, error: String(err) }); }
};
