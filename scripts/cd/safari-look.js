// Put into the page by safari.py, before the page's own scripts: makes the page take a phone's sizes when asked, looks at the picture as a
// visitor would see it, and sends what it saw, and what went wrong, to the server that served the page.
(() => {
  const u = new URL(location.href), asked = u.searchParams.get("look");
  if (asked) { sessionStorage.look = asked; u.searchParams.delete("look"); history.replaceState(null, "", u); }   // kept for the page's own reloads
  const { name, phone, plant } = JSON.parse(sessionStorage.look ?? "{}"), T0 = performance.now();
  if (!name) return;
  const starts = sessionStorage.starts = Number(sessionStorage.starts ?? 0) + 1, wrong = [], pictures = [];
  const tell = (kind, more = {}) => fetch("/look", { method: "POST", body: JSON.stringify({ name, kind, at: +((performance.now() - T0) / 1000).toFixed(1), start: +starts, ...more }) }).catch(() => {});
  const fault = (what) => { wrong.push(what); tell("fault", { what }); };
  // What the page reads of its device (lab/hero/fit.js, gfx/quality.js): an iPhone's, with its number of pixels in this window.
  if (phone) {
    const media = window.matchMedia.bind(window), say = (o, k, v) => Object.defineProperty(o, k, { get: () => v, configurable: true });
    window.matchMedia = (q) => (/pointer: *coarse|hover: *none/.test(q) ? Object.assign(new EventTarget(), { matches: true, media: q, addListener() {}, removeListener() {} }) : media(q));
    say(Navigator.prototype, "maxTouchPoints", 5); say(Screen.prototype, "width", 400); say(Screen.prototype, "height", 800);
    say(window, "devicePixelRatio", Math.sqrt(3 * 3 * 400 * 800 / Math.max(1, innerWidth * innerHeight)));
  }
  for (const n of ["sim:gpulost", "sim:gpudropped", "sim:fatal"]) addEventListener(n, (e) => fault(n + " " + String(e.detail?.message ?? e.detail ?? "").slice(0, 300)));
  addEventListener("error", (e) => fault("error " + e.message + " " + e.filename + ":" + e.lineno));
  if (!navigator.gpu) return fault("no WebGPU");
  const ask = GPUAdapter.prototype.requestDevice;
  GPUAdapter.prototype.requestDevice = async function (d) {
    const device = await ask.call(this, d);
    device.addEventListener("uncapturederror", (e) => fault("GPU error " + e.error.message.slice(0, 300)));
    device.lost.then((i) => fault(`the graphics stopped (${i.reason}) ${i.message}`));
    // Taken away once, a moment after the first picture: the page has to start itself again, and then draw.
    if (plant === "lost once" && +starts === 1) { const t = setInterval(() => { if (passed("frame1")) { clearInterval(t); setTimeout(() => device.destroy(), 1500); } }, 100); }
    return device;
  };
  // A planted fault: the light's tables are never drawn. The world is black, and nothing reports an error: the check has to see it.
  if (plant === "no light") {
    const names = new WeakMap(), dark = new WeakSet(), make = GPUDevice.prototype.createRenderPipeline, set = GPURenderPassEncoder.prototype.setPipeline, draw = GPURenderPassEncoder.prototype.draw;
    GPUDevice.prototype.createRenderPipeline = function (d) { const p = make.call(this, d); names.set(p, d.label ?? ""); return p; };
    GPURenderPassEncoder.prototype.setPipeline = function (p) { if (/^(transmittance|multiscatter)/.test(names.get(p) ?? "")) dark.add(this); else dark.delete(this); return set.call(this, p); };
    GPURenderPassEncoder.prototype.draw = function (...a) { if (!dark.has(this)) return draw.apply(this, a); };
  }
  /** The canvas now: the share of it that is lit (over 48 of 255), how far its brightness varies, and a small copy. */
  const picture = () => new Promise((done) => requestAnimationFrame(() => {
    const s = document.getElementById("scene"), k = 240 / Math.max(s.width, s.height), c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(s.width * k)); c.height = Math.max(1, Math.round(s.height * k));
    try {
      const x = c.getContext("2d", { willReadFrequently: true }); x.drawImage(s, 0, 0, c.width, c.height);
      const d = x.getImageData(0, 0, c.width, c.height).data, n = d.length / 4; let lit = 0, sum = 0, squares = 0;
      for (let i = 0; i < d.length; i += 4) { const v = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]; sum += v; squares += v * v; if (v > 48) lit++; }
      done({ lit: +(lit / n).toFixed(3), spread: +Math.sqrt(Math.max(0, squares / n - (sum / n) ** 2)).toFixed(1), jpg: c.toDataURL("image/jpeg", 0.6).slice(23) });
    } catch (e) { done({ lit: 0, spread: 0, jpg: "", why: String(e) }); }
  }));
  function passed(mark) { return performance.getEntriesByName("sim:" + mark).length > 0; }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const look = async (when) => { const p = await picture(); pictures.push(p); await tell("picture", { when, ...p }); };
  // How far the start has come, for a view that never gets to its end.
  let last = ""; setInterval(() => { const m = performance.getEntriesByType("mark").at(-1)?.name.replace("sim:", ""); if (m && m !== last) tell("stage", { stage: last = m }); }, 1000);
  // Every five seconds what the page still waits for, and, if the browser draws at all, how long it took to get a frame: for a view that stops without a word.
  const land = () => window.sim?.inspect?.("hero")?.ground?.made ?? null;
  setInterval(() => { const t = performance.now(); tell("beat", { waits: window.sim?.unsettled?.() ?? null, land: land() }); requestAnimationFrame(() => tell("frame", { ms: Math.round(performance.now() - t) })); }, 5000);
  (async () => {
    while (!passed("frame1")) await sleep(50);
    await tell("first");
    await sleep(1000); await look("1 s after the first picture"); await sleep(3000); await look("4 s after the first picture");
    while (!passed("ready")) await sleep(200);
    for (const t = performance.now(); performance.now() - t < 30000 && !passed("world");) await sleep(200);   // the ground's photograph may still be coming; by the clock: Safari stretches a still page's sleeps
    await sleep(3000); await look("3 s after everything is in");
    const story = (mark) => performance.getEntriesByName("sim:hero-" + mark).at(-1)?.detail ?? "";
    await tell("done", { wrong, first: story("frame1-gpu"), end: story("finished"), land: land(), at: ["lat", "lon"].map((k) => (window.sim?.core?.get(k) ?? 0) * 180 / Math.PI), waits: window.sim?.unsettled?.() ?? null });
  })();
})();
