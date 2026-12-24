// The browser's drawing half for test/support/page.mjs's stub DOM, in node: WebGL 2 on the system's OpenGL ES driver (gles.mjs),
// real 2D canvases and image decoding (npm "@napi-rs/canvas"), and a fetch that serves web/. With it the REAL flight page, with the
// real WebGL renderer, draws real pictures at any screen size and density: a phone's, for one.
//   GL_NODE=<dir with koffi and @napi-rs/canvas>
import { createRequire } from "node:module";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { WebGL2RenderingContext } from "./gles.mjs";

const WEB = new URL("../../web/", import.meta.url);
const req = createRequire(pathToFileURL(resolve(process.env.GL_NODE ?? ".") + "/"));
const { createCanvas, loadImage, GlobalFonts } = req("@napi-rs/canvas");
export { createCanvas, loadImage };

const pathOf = (url) => { const u = new URL(String(url?.href ?? url?.url ?? url), "http://localhost/"); return u.protocol === "file:" ? fileURLToPath(u) : fileURLToPath(new URL("." + u.pathname, WEB)); };
/** Requests that found no file, by path. */
export const missing = new Map();
async function fetchFile(url, options = {}) {
  const path = pathOf(url);
  let b;
  try { b = readFileSync(path); } catch { missing.set(path, (missing.get(path) ?? 0) + 1); return new Response(null, { status: 404 }); }
  // The page reads parts of packed files (imagery packs) by Range, as from a static host.
  const range = /bytes=(\d+)-(\d+)?/.exec(options.headers?.range ?? options.headers?.Range ?? "");
  if (range) { const from = Number(range[1]), to = range[2] === undefined ? b.length - 1 : Number(range[2]); return new Response(b.subarray(from, to + 1), { status: 206, headers: { "content-range": `bytes ${from}-${to}/${b.length}` } }); }
  return new Response(b, { status: 200, headers: path.endsWith(".wasm") ? { "content-type": "application/wasm" } : {} });
}
async function bitmap(source, ...rest) {
  const crop = typeof rest[0] === "number" ? rest.slice(0, 4) : null;
  const img = source instanceof Blob ? await loadImage(Buffer.from(await source.arrayBuffer())) : source.real ?? source;
  const [sx, sy, sw, sh] = crop ?? [0, 0, img.width, img.height], c = createCanvas(sw, sh);
  c.getContext("2d").drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
  c.close = () => {};
  return c;
}
/** Write { width, height, data } as a PNG, with `over` (canvases) drawn on it. */
export function writePng(path, { width, height, data }, over = []) {
  const c = createCanvas(width, height), g = c.getContext("2d"), im = g.createImageData(width, height);
  im.data.set(data); g.putImageData(im, 0, 0);
  for (const o of over) if (o) g.drawImage(o, 0, 0, width, height);
  writeFileSync(path, c.toBuffer("image/png"));
}

/** page.mjs boot()'s `setup`: the stub browser given WebGL 2 and 2D canvases; `dpr`: device pixels a CSS pixel; `agent`: the user agent. */
export const installWebgl = ({ dpr = 1, agent = null } = {}) => () => {
  const set = (name, value) => Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
  set("WebGL2RenderingContext", WebGL2RenderingContext);
  set("devicePixelRatio", dpr);
  if (agent) navigator.userAgent = agent;
  set("fetch", fetchFile);
  set("createImageBitmap", bitmap);
  set("OffscreenCanvas", function OffscreenCanvas(w, h) { return createCanvas(w, h); });
  Element.prototype.getContext = function (kind, options) {
    if (kind === "webgl2") return (this.gl ??= new globalThis.WebGL2RenderingContext(this, options));
    if (kind !== "2d") return null;
    if (!this.real) this.real = createCanvas(this.width, this.height);
    const el = this;
    return (this.ctx2 ??= new Proxy({}, {
      get(_, k) {
        if (el.real.width !== el.width || el.real.height !== el.height) { el.real.width = el.width; el.real.height = el.height; }
        const g = el.real.getContext("2d"), v = g[k];
        if (typeof v !== "function") return v;
        return (...a) => v.apply(g, k === "drawImage" ? [a[0].real ?? a[0], ...a.slice(1)] : a);
      },
      set(_, k, v) { el.real.getContext("2d")[k] = v; return true; },
    }));
  };
  // Canvases are as large as the window, as index.html's style sheet makes them.
  for (const [k, of] of [["clientWidth", () => innerWidth], ["clientHeight", () => innerHeight]]) Object.defineProperty(Element.prototype, k, { configurable: true, get: of });
  Object.defineProperty(Element.prototype, "ownerDocument", { configurable: true, get: () => document });
};
void GlobalFonts;
