// The WebGPU renderer (web/lab/hero/) in Node, with no browser and no GPU: Dawn (npm `webgpu`) on whatever Vulkan
// device there is, which in a container is Mesa's llvmpipe. For checking what a renderer DOES (shaders compile, which
// passes run, how many bytes each feature allocates, what it draws), never how long a frame takes on a GPU: llvmpipe
// runs shaders on the CPU, so its GPU times say nothing about a real one and must never be reported as frame times.
//
// Needs two packages that are not in package.json (the site itself has no use for them); give the directory they are
// installed in as GRADSIM_WEBGPU_MODULES, or install them anywhere Node finds them:
// GRADSIM names another checkout to run (this file can live outside it).
//   npm i webgpu@0.6.2 @napi-rs/canvas      and on Debian/Ubuntu: apt-get install mesa-vulkan-drivers
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const ROOT = process.env.GRADSIM ? pathToFileURL(process.env.GRADSIM.replace(/\/?$/, "/")) : new URL("../../", import.meta.url);
const set = (name, value) => Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });

async function load(name) {
  const dir = process.env.GRADSIM_WEBGPU_MODULES;
  if (!dir) return import(name);
  const require = createRequire(pathToFileURL(dir.replace(/\/?$/, "/") + "x.js"));
  try { return await import(pathToFileURL(require.resolve(name)).href); } catch { return import(pathToFileURL(`${dir}/node_modules/${name}/index.js`).href); }
}

/** Install the browser names the renderer uses. `search`: the page's query ("?q=high&veg=0"). Returns false where the packages are missing. */
export async function install({ search = "?q=high" } = {}) {
  let gpuModule, canvas;
  try { gpuModule = await load("webgpu"); canvas = await load("@napi-rs/canvas"); } catch (e) { return { ok: false, why: e.message }; }
  const { create, globals } = gpuModule, { createCanvas, loadImage } = canvas.createCanvas ? canvas : canvas.default;
  Object.assign(globalThis, globals);
  const gpu = create([]);
  const probe = await gpu.requestAdapter();
  if (!probe) return { ok: false, why: "no Vulkan device" };
  // The renderer refuses a software adapter (a visitor is better off with WebGL there); here that is the point.
  const requestAdapter = async (...a) => { const ad = await gpu.requestAdapter(...a); return new Proxy(ad, { get(t, k) { if (k === "info") return { vendor: t.info?.vendor, architecture: t.info?.architecture, device: t.info?.device, description: t.info?.description, isFallbackAdapter: false }; const v = t[k]; return typeof v === "function" ? v.bind(t) : v; } }); };
  set("navigator", { gpu: { requestAdapter, getPreferredCanvasFormat: () => "bgra8unorm" }, userAgent: "node", hardwareConcurrency: 4 });
  set("location", { search, href: "http://localhost/lab/hero/index.html" + search, pathname: "/lab/hero/index.html", hash: "", hostname: "localhost" });
  set("window", globalThis);
  const realFetch = globalThis.fetch;
  set("fetch", async (url, ...rest) => {
    // The page's own origin is web/.
    const u = new URL(String(url).replace(/^http:\/\/localhost\//, new URL("web/", ROOT).href), ROOT);
    if (u.protocol !== "file:") return realFetch(url, ...rest);
    try { return new Response(await readFile(u), { status: 200 }); } catch { return new Response(null, { status: 404 }); }
  });
  set("OffscreenCanvas", class { constructor(w, h) { return createCanvas(w, h); } });
  set("createImageBitmap", async (src, ...a) => {
    const img = await loadImage(Buffer.from(await src.arrayBuffer()));
    const [sx, sy, sw, sh] = typeof a[0] === "number" ? a : [0, 0, img.width, img.height];
    const c = createCanvas(sw, sh); c.getContext("2d").drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh); c.close = () => {};
    return c;
  });
  // A browser converts a pipeline constant's boolean to a number; the binding refuses it.
  const numbers = (stage) => (stage?.constants ? { ...stage, constants: Object.fromEntries(Object.entries(stage.constants).map(([k, v]) => [k, Number(v)])) } : stage);
  for (const name of ["createComputePipeline", "createComputePipelineAsync", "createRenderPipeline", "createRenderPipelineAsync"]) {
    const f = GPUDevice.prototype[name];
    GPUDevice.prototype[name] = function (d) { const o = { ...d }; for (const k of ["compute", "vertex", "fragment"]) if (o[k]) o[k] = numbers(o[k]); return f.call(this, o); };
  }
  // Node 22 has no Float16Array: the half floats' bits in a Uint16Array, converted by set().
  if (!globalThis.Float16Array) {
    const f = new Float32Array(1), u = new Uint32Array(f.buffer);
    const half = (x) => { f[0] = x; const b = u[0], s = b >>> 16 & 0x8000, e = (b >>> 23 & 255) - 112, m = b & 0x7fffff; return x !== x ? 0x7e00 : e >= 31 ? s | 0x7c00 : e <= 0 ? (e < -10 ? s : s | (m | 0x800000) >> 14 - e) : s | e << 10 | m >> 13; };
    set("Float16Array", class extends Uint16Array { set(src, at = 0) { for (let i = 0; i < src.length; i++) this[at + i] = half(src[i]); } });
  }
  // Dawn's Node binding has no copyExternalImageToTexture: the canvas's pixels through writeTexture.
  GPUQueue.prototype.copyExternalImageToTexture = function ({ source, origin: from = [0, 0] }, to, size) {
    const [w, h = 1] = Array.isArray(size) ? size : [size.width, size.height], [x = 0, y = 0] = Array.isArray(from) ? from : [from.x, from.y];
    const d = source.getContext("2d").getImageData(x, y, w, h).data;
    if (/^bgra/.test(to.texture.format)) for (let i = 0; i < d.length; i += 4) { const r = d[i]; d[i] = d[i + 2]; d[i + 2] = r; }
    this.writeTexture({ texture: to.texture, mipLevel: to.mipLevel ?? 0, origin: to.origin ?? [0, 0, 0] }, d, { bytesPerRow: w * 4 }, [w, h]);
  };
  return { ok: true, adapter: probe.info?.description ?? "", software: /llvmpipe|swiftshader/i.test(probe.info?.description ?? "") };
}

/** A canvas whose WebGPU context hands out one offscreen texture. */
export function headlessCanvas(width, height) {
  let texture = null, device = null, format = null;
  const context = {
    configure(c) { device = c.device; format = c.format; },
    getCurrentTexture() {
      if (!texture || texture.width !== cv.width || texture.height !== cv.height) { texture?.destroy(); texture = device.createTexture({ label: "canvas", format, size: [cv.width, cv.height], usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST | GPUTextureUsage.TEXTURE_BINDING }); }
      return texture;
    },
  };
  const cv = { width, height, clientWidth: width, clientHeight: height, getContext: (kind) => (kind === "webgpu" ? context : null),
    /** The last frame as RGBA bytes. */
    async pixels() {
      const row = Math.ceil(cv.width * 4 / 256) * 256, buf = device.createBuffer({ size: row * cv.height, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      const enc = device.createCommandEncoder(); enc.copyTextureToBuffer({ texture }, { buffer: buf, bytesPerRow: row }, [cv.width, cv.height]); device.queue.submit([enc.finish()]);
      await buf.mapAsync(GPUMapMode.READ);
      const src = new Uint8Array(buf.getMappedRange()), out = new Uint8ClampedArray(cv.width * cv.height * 4);
      for (let y = 0; y < cv.height; y++) for (let x = 0; x < cv.width; x++) { const a = y * row + x * 4, b = (y * cv.width + x) * 4, swap = /^bgra/.test(format); out[b] = src[a + (swap ? 2 : 0)]; out[b + 1] = src[a + 1]; out[b + 2] = src[a + (swap ? 0 : 2)]; out[b + 3] = 255; }
      buf.unmap(); buf.destroy();
      return out;
    } };
  return cv;
}

/** The lab page's set-up without its page (main.js): the renderer, its modules, and a flight state on final. */
export async function labRenderer({ width = 640, height = 400, search = location.search, options = {} } = {}) {
  const [{ createHeroRenderer }, { worldModule }, { createVegetation }] = await Promise.all([
    import(new URL("web/lab/hero/renderer.js", ROOT).href), import(new URL("web/lab/hero/world/index.js", ROOT).href), import(new URL("web/lab/hero/veg/index.js", ROOT).href)]);
  const Q = new URLSearchParams(search), canvas = headlessCanvas(width, height);
  const R = await createHeroRenderer(canvas, {
    base: new URL("web/world/", ROOT).href, width, height, scale: Number(Q.get("scale") ?? 1), month: 10,
    modules: [...(Q.get("world") === "0" ? [] : [worldModule]), ...(Q.get("veg") === "0" ? [] : [createVegetation])], vegetationModule: Q.get("veg") !== "0",
    skip: new Set((Q.get("skip") ?? "").split(",")), imagery: Q.get("imagery") !== "0",
    clouds: { weather: Q.get("wx") ?? "scattered", quality: {} },
    state: { sunAz: 108.91, sunEl: 6.59, sunTime: "2026-10-18T11:50:00Z" },
    ...options,
  });
  return { R, canvas };
}

/** The C172 on final to HPN 16, `metres` out, and the chase camera of the lab page. */
export async function onFinal(R, { metres = 3219, chase = {} } = {}) {
  const { createFlight } = await import(new URL("web/lab/hero/data/aircraft.js", ROOT).href);
  const flight = await createFlight(new URL("web/sim.wasm", ROOT).href, new URL("web/world/", ROOT).href, { distance: metres, hold: "hands-off" });
  const c = { back: 13.5, right: 5.2, up: 1.6, ahead: 60, lright: -9, lup: -3.5, fov: 40, ...chase };
  const norm = (a) => { const l = Math.hypot(...a); return a.map((x) => x / l); };
  return { flight, view(st = flight.state()) {
    const B = st.bodyToW, P = st.posW, f = norm([B[0], 0, B[6]]), r = [-f[2], 0, f[0]];
    const at = (a, b, u) => [P[0] + f[0] * a + r[0] * b, P[1] + u, P[2] + f[2] * a + r[2] * b];
    const eye = at(-c.back, c.right, c.up), to = at(c.ahead, c.lright, c.lup);
    return { cam: { eye, dir: norm(to.map((x, i) => x - eye[i])), up: [0, 1, 0], fov: c.fov * Math.PI / 180, near: 0.3 }, fs: st, mode: "chase" };
  } };
}
