// The flight page (web/flight-page.js) under node: a stub of the browser around it, enough to evaluate the module,
// start a flight on the real core and world, and drive frames, keys, pointers and controllers by hand. No browser.
//
// What is real: every module of the page but the renderer, the core (web/sim.wasm), the world's files (read from
// disk through a `fetch` that serves web/), the page's own handlers, input code, HUD drawing calls and debug API.
// What is not: the DOM (elements are records with a class list, a style and listeners; index.html is not parsed),
// the 2D canvas (calls are accepted and text is recorded), WebGPU (lab/hero/renderer.js and its scenery are replaced by
// support/render-stub.mjs for the page alone), time (frames are stepped by hand, 1/60 s each).
//
// One page per process: the page keeps its flight in module state, as it does in a tab. `node --test` runs each test
// file in its own process.
import { readFileSync } from "node:fs";
import * as nodeModule from "node:module";

const WEB = new URL("../../web/", import.meta.url), STUB = new URL("./render-stub.mjs", import.meta.url).href;

const PAGES = new Set(["flight-page.js", "observer-page.js"].map((f) => new URL(f, WEB).href)), DRAWN = new Set(["renderer.js", "world/index.js", "veg/index.js"].map((f) => new URL("lab/hero/" + f, WEB).href));

/** Set `real` before boot() to have the page's own renderer and not the stub (scripts/webgpu-node: a real device in node). */
export const drawing = { real: false };

/** False where this node cannot replace a module (module.registerHooks, node 22.15 and later): the tests then skip. */
export const supported = typeof nodeModule.registerHooks === "function";
if (supported) {
  nodeModule.registerHooks({
    resolve(specifier, context, next) {
      const r = next(specifier, context);
      return !drawing.real && DRAWN.has(r.url) && PAGES.has(context.parentURL) ? { ...r, url: STUB } : r;
    },
  });
}

const handlers = { window: {}, document: {} };
const listen = (bag) => (type, f) => { (bag[type] ??= []).push(f); };
const event = (e) => { const ev = { defaultPrevented: false, preventDefault() { ev.defaultPrevented = true; }, target: null, ...e }; return ev; };
const fire = (bag, type, e) => { const ev = event(e); for (const f of bag[type] ?? []) f(ev); return ev; };

/** Text the page drew on its 2D canvas since this was last emptied (`drawn.length = 0`). */
export const drawn = [];
const gradient = () => ({ addColorStop() {} });
const context2d = () => new Proxy({ measureText: (t) => ({ width: String(t).length * 6 }), createLinearGradient: gradient, createRadialGradient: gradient }, {
  get: (t, k) => (k in t ? t[k] : (...a) => { if (k === "fillText") drawn.push(String(a[0])); }),
  set: (t, k, v) => { t[k] = v; return true; },
});

class Element {
  constructor(id) {
    this.id = id; this.style = {}; this.dataset = {}; this.children = []; this.handlers = {}; this.textContent = ""; this.hidden = false; this.width = 300; this.height = 150;
    const set = new Set();
    this.classList = { add: (c) => set.add(c), remove: (c) => set.delete(c), contains: (c) => set.has(c), toggle: (c, on) => { if (on ?? !set.has(c)) set.add(c); else set.delete(c); } };
  }
  addEventListener(type, f) { (this.handlers[type] ??= []).push(f); }
  /** Call this element's listeners, as a click or a pointer event would. */
  fire(type, e = {}) { const ev = event({ target: this, ...e }); for (const f of this.handlers[type] ?? []) f(ev); return ev; }
  setAttribute() {} getAttribute() { return null; }
  append(...c) { this.children.push(...c); } appendChild(c) { this.children.push(c); return c; }
  replaceChildren(...c) { this.children = c; }
  querySelectorAll(what) { return what === "button" ? ROWS.get(this.id) ?? [] : []; } querySelector() { return null; } closest() { return null; }
  getBoundingClientRect() { return { x: 0, y: 0, width: 100, height: 44 }; }
  setPointerCapture() {} remove() {} focus() {} select() {}
  /** Pointer lock is granted at once, as after a click in a browser. */
  requestPointerLock() { document.pointerLockElement = this; fire(handlers.document, "pointerlockchange", {}); return Promise.resolve(); }
  getContext(kind) { return kind === "2d" ? (this.ctx ??= context2d()) : null; }
  toDataURL() { return "data:,"; }
  get previousElementSibling() { return new Element("previous"); }
  /** All text under this element, in order. */
  get text() { return [this.textContent, ...this.children.map((c) => (typeof c === "string" ? c : c.text))].filter(Boolean).join("\n"); }
}
// Of index.html, only the rows of choices are read (a `.seg` and its buttons, with what each is for): the page finds those by asking for a row's buttons.
const ROWS = new Map([...readFileSync(new URL("index.html", WEB), "utf8").matchAll(/<div (?:id="(\w+)" class="seg"|class="seg" id="(\w+)")[^>]*>([\s\S]*?)<\/div>/g)].map(([, a, b, inside]) => [a ?? b,
  [...inside.matchAll(/<button([^>]*)>([^<]*)</g)].map(([, attributes, text]) => { const e = new Element(/id="(\w+)"/.exec(attributes)?.[1] ?? ""); e.textContent = text; for (const [, k, v] of attributes.matchAll(/data-(\w+)="([^"]*)"/g)) e.dataset[k] = v; return e; })]));
const elements = new Map([...ROWS.values()].flat().filter((e) => e.id).map((e) => [e.id, e]));
/** The element with this id (made on first use: the page's elements all exist). */
export const $ = (id) => { if (!elements.has(id)) elements.set(id, new Element(id)); return elements.get(id); };

/** What `localStorage` holds, and the controllers `navigator.getGamepads()` returns (push pads here). */
export const stored = new Map(), pads = [];
/** A W3C standard gamepad at rest; `axes` and `down` (button indices held) set it. */
export const standardPad = ({ axes = [0, 0, 0, 0], down = [], id = "Standard Pad (STANDARD GAMEPAD)" } = {}) =>
  ({ id, index: 0, connected: true, mapping: "standard", axes, buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: down.includes(i), value: down.includes(i) ? 1 : 0 })) });

let raf = [], now = 1000;
const realTimeout = setTimeout;
const quiet = (real) => (...a) => { const t = real(...a); t.unref?.(); return t; };
export function install(width, height, coarse) {
  const set = (name, value) => Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
  set("window", globalThis);
  set("Element", Element); set("HTMLTextAreaElement", class extends Element {}); set("HTMLInputElement", class extends Element {});
  set("document", { getElementById: $, createElement: (tag) => new Element(tag), addEventListener: listen(handlers.document), querySelectorAll: (what) => ROWS.get(/^#(\w+) button$/.exec(what)?.[1]) ?? [],
    head: new Element("head"), body: new Element("body"), documentElement: new Element("html"), visibilityState: "visible", pointerLockElement: null, title: "",
    exitPointerLock() { document.pointerLockElement = null; fire(handlers.document, "pointerlockchange", {}); } });
  set("addEventListener", listen(handlers.window)); set("dispatchEvent", () => true);
  set("CustomEvent", class { constructor(type, init) { this.type = type; Object.assign(this, init); } });
  set("innerWidth", width); set("innerHeight", height); set("devicePixelRatio", 1);
  set("screen", { width, height }); set("visualViewport", undefined);
  set("matchMedia", (q) => ({ matches: coarse && /coarse/.test(q) }));
  set("getComputedStyle", () => ({ paddingTop: "0px", paddingRight: "0px", paddingBottom: "0px", paddingLeft: "0px", display: "block" }));
  set("location", { search: "", hash: "", href: "http://localhost/", pathname: "/", origin: "http://localhost", assign() {}, reload() {} });
  set("history", { replaceState(_, __, url) { location.href = location.origin + location.pathname + url; const i = url.indexOf("#"); location.search = i < 0 ? url : url.slice(0, i); location.hash = i < 0 ? "" : url.slice(i); } });
  set("localStorage", { getItem: (k) => stored.get(k) ?? null, setItem: (k, v) => { stored.set(k, String(v)); }, removeItem: (k) => { stored.delete(k); } });
  set("navigator", { userAgent: "node", maxTouchPoints: coarse ? 5 : 0, getGamepads: () => pads, clipboard: { writeText: async () => {} } });
  const online = globalThis.fetch;      // (the land between the airports is on a host of its own: files.js COUNTRY.far. No test asks it; tools/cross-country do.)
  set("fetch", async (url, o) => {
    if (/^https:/.test(url)) return online(url, o);
    try {
      const b = readFileSync(new URL(String(url), WEB));
      return { ok: true, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength), json: async () => JSON.parse(b.toString("utf8")) };
    } catch { return { ok: false, arrayBuffer: async () => { throw new Error("not found: " + url); }, json: async () => { throw new Error("not found: " + url); } }; }
  });
  set("requestAnimationFrame", (f) => { raf.push(f); return raf.length; });
  // The page's clock is the frames' clock, so a flight here is the same flight on every run.
  set("performance", { now: () => now, mark() {}, measure() {}, getEntriesByName: () => [] });
  // The page's own timers (a message that clears, the menu's lists) must not keep a finished test's process alive.
  set("setTimeout", quiet(setTimeout)); set("setInterval", quiet(setInterval));
}

/** Start the sky page (web/observer-page.js) on an address and return its debug API (`window.sim`). `setup`: as boot's. */
export async function observe(address, { width = 1280, height = 800, coarse = false, setup = null } = {}) {
  install(width, height, coarse);
  await setup?.($);
  location.search = address; location.href = location.origin + location.pathname + address;
  const { catalogFromWorld, parseScene } = await import(new URL("scene.js", WEB).href), json = async (f) => (await fetch(f)).json();
  const parsed = parseScene(address, catalogFromWorld(await json("world/regions.json"), (await json("world/world.json")).ephemeris), "");
  if (!parsed.ok) throw new Error("not a scene: " + JSON.stringify(parsed.error));
  await (await import(new URL("observer-page.js", WEB).href)).runObserver({ params: new URLSearchParams(address), scene: parsed.scene, sceneCanvas: $("scene"), touch: $("c"), showMsg: () => {} });
  return window.sim;
}

/**
 * Start the page on `search` (a flight address, e.g. "?mode=flight") and return its debug API (`window.sim`).
 * `coarse`: a touch device (`(pointer: coarse)` matches). `setup`: called once the stub browser stands and before any of
 * the page runs (scripts/webgpu-node/host.mjs puts a real WebGPU device and real 2D canvases in it).
 * `extra`: renderer tuning ("&acaodirs=16") its modules read from the address and the page's own parser refuses.
 */
export async function boot(address = "?mode=flight", { width = 1280, height = 800, coarse = false, setup = null, extra = "" } = {}) {
  install(width, height, coarse);
  await setup?.($);
  // The address may carry a flight's state in its fragment (`#s=...`), as a link to an instant does.
  const cut = address.indexOf("#"), search = cut < 0 ? address : address.slice(0, cut), hash = cut < 0 ? "" : address.slice(cut);
  location.search = search; location.hash = hash; location.href = location.origin + location.pathname + address;
  const { catalogFromWorld, parseScene } = await import(new URL("scene.js", WEB).href);
  const regions = await (await fetch("world/regions.json")).json(), world = await (await fetch("world/world.json")).json();
  const catalog = catalogFromWorld(regions, world.ephemeris), parsed = parseScene(search, catalog, hash);
  if (!parsed.ok) throw new Error("not a scene: " + JSON.stringify(parsed.error));
  location.search += extra;
  const page = await import(new URL("flight-page.js", WEB).href);
  await page.bootFlight(parsed.scene, catalog);
  if (!globalThis.sim) throw new Error("the page did not start: " + $("msg").textContent);
  return globalThis.sim;
}

/** Run up to `n` frames of `ms` each (1/60 s unless given); returns how many ran (a paused page stops asking for frames). */
export function frames(n = 1, ms = 1000 / 60) {
  for (let i = 0; i < n; i++) { const due = raf; raf = []; if (!due.length) return i; now += ms; for (const f of due) f(now); }
  return n;
}
/** Move the page's clock on by `ms` with no frame and no waiting (to place a key event between two frames). */
export function clock(ms) { now += ms; }
/** Let `ms` of real time pass with no frame drawn (a paused page's own timers run), and the page's clock with it. */
export async function idle(ms) { now += ms; await new Promise((done) => realTimeout(done, ms)); }
/** Frames for `seconds` of flight. */
export const fly = (seconds) => frames(Math.round(seconds * 60));

const keyEvent = (code, extra) => ({ code, shiftKey: false, repeat: false, ctrlKey: false, metaKey: false, altKey: false, ...extra });
/** A key going down (as a `keydown` on the window) and up; `press` is both with no frame between. */
export const keyDown = (code, extra = {}) => fire(handlers.window, "keydown", keyEvent(code, extra));
export const keyUp = (code, extra = {}) => fire(handlers.window, "keyup", keyEvent(code, extra));
export const press = (code, extra = {}) => { const e = keyDown(code, extra); keyUp(code, extra); return e; };
/** Hold a key for `seconds` of frames. */
export const hold = (code, seconds, extra = {}) => { keyDown(code, extra); fly(seconds); keyUp(code, extra); };
/** An event on the window or the document (e.g. "gamepadconnected", "mousemove"). */
export const windowEvent = (type, e = {}) => fire(handlers.window, type, e);
export const documentEvent = (type, e = {}) => fire(handlers.document, type, e);
