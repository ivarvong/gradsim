// The launcher: gradsim as a physics simulator, with one card per mode. A scene URL never comes here.
// Previews are one WebGPU shader (no world, no wasm). Reduced motion draws one still frame.

import { usageSwitch } from "./usage.js";
import { contextOf, fit, simpleDevice, smoothstep } from "./gfx/simple-gpu.js";

const PREVIEW = /* wgsl */`${smoothstep}
struct Card { res: vec2f, t: f32, light: f32, mode: f32 }
@group(0) @binding(0) var<uniform> c: Card;
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  return vec4f(vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0, 0.0, 1.0);   // one triangle larger than the picture
}
fn fly(p: vec2f) -> vec3f {
  let zen = mix(vec3f(0.05, 0.10, 0.18), vec3f(0.55, 0.72, 0.86), c.light);
  let hor = mix(vec3f(0.55, 0.32, 0.18), vec3f(0.85, 0.90, 0.93), c.light);
  var col = mix(hor, zen, ramp(-0.2, 0.55, p.y + 0.15));
  let runway = ramp(0.08, 0.0, abs(p.x) + p.y * 0.35);
  if (p.y < -0.05) { col = mix(col, mix(vec3f(0.12), vec3f(0.55), c.light), runway); }
  let q = p - vec2f(0.0, 0.02 + 0.012 * sin(c.t * 0.7));
  let wing = ramp(0.02, 0.0, abs(q.y) - 0.012) * ramp(0.22, 0.0, abs(q.x));
  let body = ramp(0.018, 0.0, length(q * vec2f(0.45, 1.6)));
  return mix(col, vec3f(0.93, 0.95, 0.97), clamp(wing + body, 0.0, 1.0));
}
fn hash(p: vec2f) -> f32 { return fract(sin(dot(p, vec2f(127.1, 311.7))) * 43758.5453); }
fn watch(p: vec2f) -> vec3f {
  var col = mix(vec3f(0.10, 0.05, 0.08), vec3f(0.02, 0.03, 0.08), ramp(-0.4, 0.6, p.y)) + vec3f(0.55, 0.28, 0.15) * exp(-8.0 * max(p.y + 0.35, 0.0));
  for (var i = 0; i < 40; i++) {
    let s = (vec2f(hash(vec2f(f32(i), 1.3)), hash(vec2f(f32(i), 2.7))) * 2.0 - 1.0) * vec2f(c.res.x / c.res.y, 1.0);
    col += vec3f(0.9) * ramp(0.012, 0.0, length(p - s * 0.85)) * (0.4 + 0.6 * hash(s));
  }
  let m = length(p - vec2f(0.28, 0.12)); col = mix(col, vec3f(0.95, 0.86, 0.70), ramp(0.09, 0.075, m)) + vec3f(0.25, 0.18, 0.10) * exp(-9.0 * m);
  // Towers against it, a window lit here and there.
  let k = floor((p.x + 2.0) * 13.0); let h = -0.42 + 0.34 * hash(vec2f(k, 7.0)) * hash(vec2f(k, 3.0));
  if (p.y < h) {
    let w = floor(p * vec2f(78.0, 60.0));
    col = vec3f(0.015, 0.017, 0.03) + vec3f(1.0, 0.72, 0.38) * 0.75 * step(0.78, hash(w)) * step(0.3, fract((p.x + 2.0) * 78.0)) * step(0.4, fract((p.y + 2.0) * 60.0));
  }
  return col;
}
fn coast(p: vec2f) -> vec3f {
  let r = length(p);
  let ground = mix(vec3f(0.05, 0.18, 0.28), vec3f(0.02, 0.05, 0.10), ramp(-0.1, 0.35, p.x * 0.6 + p.y));
  var col = mix(mix(vec3f(0.02, 0.03, 0.06), vec3f(0.01, 0.01, 0.02), r), ground, ramp(0.20, 0.185, r));
  col += vec3f(0.25, 0.75, 0.95) * ramp(0.012, 0.0, abs(r - 0.42)) * 0.85;
  let a = c.t * 0.6;
  col += vec3f(0.95, 0.97, 1.0) * ramp(0.025, 0.0, length(p - vec2f(cos(a), sin(a)) * 0.42));
  return col + vec3f(0.25, 0.75, 0.95) * ramp(0.02, 0.0, length(p - vec2f(cos(a - 0.35), sin(a - 0.35)) * 0.42)) * 0.5;
}
@fragment fn fs(@builtin(position) at: vec4f) -> @location(0) vec4f {
  let p = (vec2f(at.x, c.res.y - at.y) - 0.5 * c.res) / c.res.y;
  if (c.mode < 0.5) { return vec4f(fly(p), 1.0); }
  if (c.mode < 1.5) { return vec4f(watch(p), 1.0); }
  return vec4f(coast(p), 1.0);
}`;

/** Draw the cards' pictures, [{ canvas, mode, light }], until the page goes; still, where the visitor asks for less motion. */
export async function drawCards(cards) {
  const device = await simpleDevice(), still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const module = device.createShaderModule({ code: PREVIEW });
  const views = cards.map(({ canvas, mode, light }) => ({ canvas, mode, light, ...contextOf(canvas, device), uniform: device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }) }));
  const pipeline = await device.createRenderPipelineAsync({ layout: "auto", vertex: { module }, fragment: { module, targets: [{ format: views[0].format }] } });
  for (const v of views) v.group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: v.uniform } }] });
  const draw = (now) => {
    const encoder = device.createCommandEncoder();
    for (const v of views) {
      device.queue.writeBuffer(v.uniform, 0, new Float32Array([...fit(v.canvas), still ? 0 : now / 1000, v.light, v.mode]));
      const pass = encoder.beginRenderPass({ colorAttachments: [{ view: v.context.getCurrentTexture().createView(), loadOp: "clear", storeOp: "store" }] });
      pass.setPipeline(pipeline); pass.setBindGroup(0, v.group); pass.draw(3); pass.end();
    }
    device.queue.submit([encoder.finish()]);
    if (!still) requestAnimationFrame(draw);
  };
  requestAnimationFrame(draw);
}

const STYLE = `
  #launcher { position: fixed; inset: 0; z-index: 20; display: flex; flex-direction: column; gap: 20px; overflow: auto;
    padding: calc(env(safe-area-inset-top, 0px) + 28px) calc(env(safe-area-inset-right, 0px) + 20px) calc(env(safe-area-inset-bottom, 0px) + 24px) calc(env(safe-area-inset-left, 0px) + 20px);
    background: var(--bg, #0b1016); color: var(--ink); touch-action: pan-y; }
  #launcher header { max-width: 1080px; width: 100%; margin: 0 auto; display: flex; flex-direction: column; gap: 8px; }
  #launcher .mark { display: flex; align-items: center; gap: 10px; font: 700 13px/1 var(--font); letter-spacing: .14em; text-transform: uppercase; color: var(--dim); }
  #launcher h1 { font: 700 40px/1.05 var(--font); margin: 0; letter-spacing: -0.03em; }
  #launcher .lede { margin: 0; max-width: 38em; color: var(--dim); font: 500 17px/1.45 var(--font); }
  #launcher .cards { max-width: 1080px; width: 100%; margin: 0 auto; display: grid; grid-template-columns: repeat(3, 1fr); gap: 14px; }
  #launcher article.card { display: flex; flex-direction: column; gap: 12px; min-height: 44px;
    background: var(--surface); border: 1px solid var(--hair); border-radius: 18px; padding: 10px; overflow: hidden;
    -webkit-backdrop-filter: blur(18px) saturate(1.3); backdrop-filter: blur(18px) saturate(1.3);
    transition: transform .18s ease, border-color .18s ease; }
  #launcher article.card:hover { transform: translateY(-2px); border-color: var(--cyan); }
  #launcher a.hit { display: flex; flex-direction: column; gap: 12px; text-decoration: none; color: inherit; }
  #launcher a.hit:focus-visible { outline: 2px solid var(--cyan); outline-offset: 3px; }
  /* The flight page pins every canvas to the viewport. A preview sits in its card. */
  #launcher canvas { position: relative; inset: auto; width: 100%; height: 168px; border-radius: 12px; display: block; background: #070b10; }
  #launcher .kicker { font: 700 11px/1 var(--font); letter-spacing: .12em; text-transform: uppercase; color: var(--cyan); }
  #launcher h2 { font: 700 22px/1.15 var(--font); margin: 0; letter-spacing: -0.02em; }
  #launcher .card p { margin: 0; color: var(--dim); font: 500 14px/1.4 var(--font); }
  #launcher .chips { display: flex; flex-wrap: wrap; gap: 6px; }
  #launcher .chips a { min-height: 44px; display: inline-flex; align-items: center; padding: 0 12px; border-radius: 999px;
    border: 1px solid var(--hair); color: var(--ink); text-decoration: none; font: 600 13px/1 var(--font); background: transparent; }
  #launcher .chips a:focus-visible { outline: 2px solid var(--cyan); outline-offset: 2px; }
  #launcher footer { max-width: 1080px; width: 100%; margin: 0 auto; color: var(--faint); font: 600 12px/1.4 var(--font); }
  #launcher footer .usage { display: flex; align-items: center; gap: 12px; margin-top: 12px; color: var(--dim); }
  #launcher footer .usage button { flex: 0 0 auto; font-size: 13px; }
  #launcher footer .usage button.on { color: var(--ink); background: var(--surface); border-color: var(--hair); }
  @media (max-width: 860px) { #launcher .cards { grid-template-columns: 1fr; } #launcher h1 { font-size: 34px; } #launcher canvas { height: 200px; } }
  @media (prefers-reduced-motion: reduce) { #launcher article.card { transition: none; } #launcher article.card:hover { transform: none; } }
`;

const ICON = `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><circle cx="12" cy="12" r="3.2" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M12 2.5a9.5 9.5 0 0 1 0 19" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M16.5 5.2a8 3.2 40 1 1-9 13.6" fill="none" stroke="currentColor" stroke-width="1.7"/></svg>`;

function chip(href, text) {
  const a = document.createElement("a");
  a.href = href; a.textContent = text;
  a.addEventListener("click", (e) => e.stopPropagation());
  return a;
}

export async function runLauncher({ catalog }) {
  document.documentElement.dataset.theme = matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
  document.title = "gradsim";
  const style = document.createElement("style");
  style.textContent = STYLE;
  document.head.append(style);
  const root = document.createElement("div");
  root.id = "launcher";
  root.innerHTML = `
    <header>
      <div class="mark">${ICON}<span>gradsim</span></div>
      <h1>A physics simulator.</h1>
      <p class="lede">One deterministic kernel. Airplane mode is a vehicle on it. The sky is a place and a time. Orbit is the kernel with nothing else in the way.</p>
    </header>
    <div class="cards"></div>
    <footer>Integer ticks. The same inputs, the same bits. Ephemeris ${catalog.ephemeris.usable[0].slice(0, 10)} to ${catalog.ephemeris.usable[1].slice(0, 10)}. Public data.
      <div class="usage"><button type="button"></button><span></span></div></footer>`;
  usageSwitch(root.querySelector(".usage button"), root.querySelector(".usage span"));
  const cards = [
    { mode: 0, light: 0.15, kicker: "Airplane", title: "Fly", href: "?mode=flight",
      text: "Cessna 172P at Westchester, or the SR-71A at Beale. The flight model is unchanged.",
      chips: [["?mode=flight&place=hpn", "Westchester"], ["?mode=flight&place=kbab", "Beale"], ["?mode=flight&vehicle=sr71&place=kbab", "SR-71A"]] },
    { mode: 1, light: 0, kicker: "Sky", title: "Watch", href: "?place=nyc",
      text: "An eye, a bearing, a clock. New York from One World Trade Center, or the sky over an airport.",
      chips: [["?place=nyc", "New York"], ["?preset=wtc-moonrise-2026-12-23", "A moonrise"], ["?place=kjac", "Jackson Hole"]] },
    { mode: 2, light: 0, kicker: "Orbit", title: "Coast", href: "?mode=orbit",
      text: "Place a craft, set a velocity, watch the orbit. A Hohmann burn raises the far side. Replay is bit-exact.",
      chips: [["?mode=orbit", "400 km"], ["?mode=orbit&setup=hohmann", "Hohmann"]] },
  ];
  const grid = root.querySelector(".cards");
  const pictures = [];
  for (const c of cards) {
    const card = document.createElement("article");
    card.className = "card";
    const a = document.createElement("a");
    a.className = "hit"; a.href = c.href;
    const canvas = document.createElement("canvas");
    canvas.setAttribute("aria-hidden", "true");
    const body = document.createElement("div");
    body.innerHTML = `<div class="kicker"></div><h2></h2><p></p>`;
    body.querySelector(".kicker").textContent = c.kicker;
    body.querySelector("h2").textContent = c.title;
    body.querySelector("p").textContent = c.text;
    a.append(canvas, body);
    const chips = document.createElement("div");
    chips.className = "chips";
    for (const [href, text] of c.chips) chips.append(chip(href, text));
    card.append(a, chips);
    grid.append(card);
    pictures.push({ canvas, mode: c.mode, light: c.light });
  }
  document.body.append(root);
  drawCards(pictures).catch((err) => console.warn("The cards' pictures were not drawn:", err));   // the cards work without
  const links = [...root.querySelectorAll("a.hit")];
  const keys = Object.fromEntries(cards.map((c, k) => [`Digit${k + 1}`, c.href]));
  // On the document, not the launcher's own element: a key works before anything has been clicked or focused.
  document.addEventListener("keydown", (e) => {
    if (!root.isConnected || e.metaKey || e.ctrlKey || e.altKey) return;
    if (keys[e.code]) { location.href = keys[e.code]; return; }
    const i = links.indexOf(document.activeElement);
    if (e.key === "ArrowRight" || e.key === "ArrowDown") { links[Math.min(links.length - 1, Math.max(0, i) + 1)]?.focus(); e.preventDefault(); }
    if (e.key === "ArrowLeft" || e.key === "ArrowUp") { links[Math.max(0, i < 0 ? 0 : i - 1)]?.focus(); e.preventDefault(); }
  });
  window.sim = { launcher: true, catalog: () => catalog };
  window.gradsimBoot?.frame();
}

export function showRejection(error) {
  document.title = "gradsim";
  const style = document.createElement("style");
  style.textContent = STYLE + `#launcher .sheet { max-width: 640px; } #launcher a.go { align-self: flex-start; }`;
  document.head.append(style);
  const root = document.createElement("div");
  root.id = "launcher";
  const h = document.createElement("h1");
  h.textContent = "This link can't be opened.";
  const p = document.createElement("p");
  p.className = "lede";
  p.textContent = error.message;
  const row = document.createElement("div");
  row.className = "chips";
  row.append(chip("?", "All modes"));
  root.append(h, p, row);
  document.body.append(root);
  window.sim = { launcher: true, error: error.code };
  window.gradsimBoot?.frame();
}
