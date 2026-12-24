// The launcher: gradsim as a physics simulator, with one card per mode. A scene URL never comes here.
// Previews are a single WebGL2 shader each (no world, no wasm). Reduced motion draws one still frame.

import { usageSwitch } from "./usage.js";

const PREVIEW_FS = `#version 300 es
precision highp float;
uniform vec2 u_res;
uniform float u_t;
uniform int u_mode;
uniform float u_light;
out vec4 o;
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
void main() {
  vec2 p = (gl_FragCoord.xy - 0.5 * u_res) / u_res.y;
  vec3 col;
  if (u_mode == 0) {
    float h = p.y + 0.15;
    vec3 zen = mix(vec3(0.05, 0.10, 0.18), vec3(0.55, 0.72, 0.86), u_light);
    vec3 hor = mix(vec3(0.55, 0.32, 0.18), vec3(0.85, 0.90, 0.93), u_light);
    col = mix(hor, zen, smoothstep(-0.2, 0.55, h));
    float rw = smoothstep(0.08, 0.0, abs(p.x) - (-p.y) * 0.35);
    if (p.y < -0.05) col = mix(col, mix(vec3(0.12), vec3(0.55), u_light), rw);
    vec2 q = p - vec2(0.0, 0.02 + 0.012 * sin(u_t * 0.7));
    float wing = smoothstep(0.02, 0.0, abs(q.y) - 0.012) * smoothstep(0.22, 0.0, abs(q.x));
    float fuse = smoothstep(0.018, 0.0, length(q * vec2(0.45, 1.6)));
    col = mix(col, vec3(0.93, 0.95, 0.97), clamp(wing + fuse, 0.0, 1.0));
  } else if (u_mode == 1) {
    float h = p.y;
    col = mix(vec3(0.10, 0.05, 0.08), vec3(0.02, 0.03, 0.08), smoothstep(-0.4, 0.6, h));
    col += vec3(0.85, 0.45, 0.25) * exp(-8.0 * max(h + 0.35, 0.0));
    for (int i = 0; i < 40; i++) {
      vec2 s = vec2(hash(vec2(float(i), 1.3)), hash(vec2(float(i), 2.7))) * 2.0 - 1.0;
      s.x *= u_res.x / u_res.y;
      float d = length(p - s * 0.85);
      col += vec3(0.9) * smoothstep(0.012, 0.0, d) * (0.4 + 0.6 * hash(s));
    }
    vec2 m = p - vec2(0.28, 0.22);
    float disc = smoothstep(0.09, 0.07, length(m));
    float phase = smoothstep(0.0, 0.02, m.x + 0.02);
    col = mix(col, vec3(0.93, 0.92, 0.88), disc * phase);
  } else {
    col = mix(vec3(0.02, 0.03, 0.06), vec3(0.01, 0.01, 0.02), length(p));
    float planet = length(p);
    vec3 ground = mix(vec3(0.05, 0.18, 0.28), vec3(0.02, 0.05, 0.10), smoothstep(-0.1, 0.35, p.x * 0.6 + p.y));
    col = mix(col, ground, smoothstep(0.20, 0.185, planet));
    float ring = abs(length(p) - 0.42);
    col += vec3(0.25, 0.75, 0.95) * smoothstep(0.012, 0.0, ring) * 0.85;
    float a = u_t * 0.6;
    vec2 craft = vec2(cos(a), sin(a)) * 0.42;
    col += vec3(0.95, 0.97, 1.0) * smoothstep(0.025, 0.0, length(p - craft));
    vec2 trail = vec2(cos(a - 0.35), sin(a - 0.35)) * 0.42;
    col += vec3(0.25, 0.75, 0.95) * smoothstep(0.02, 0.0, length(p - trail)) * 0.5;
  }
  o = vec4(col, 1.0);
}`;

const PREVIEW_VS = `#version 300 es
void main() {
  // One triangle larger than the clip square (the same construction as web/layers/sky.js).
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

function preview(canvas, mode, light) {
  const gl = canvas.getContext("webgl2", { antialias: false, alpha: false, powerPreference: "low-power" });
  if (!gl) return null;
  const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; };
  const p = gl.createProgram();
  gl.attachShader(p, sh(gl.VERTEX_SHADER, PREVIEW_VS));
  gl.attachShader(p, sh(gl.FRAGMENT_SHADER, PREVIEW_FS));
  gl.linkProgram(p);
  const loc = { res: gl.getUniformLocation(p, "u_res"), t: gl.getUniformLocation(p, "u_t"), mode: gl.getUniformLocation(p, "u_mode"), light: gl.getUniformLocation(p, "u_light") };
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  let raf = 0;
  const draw = (now) => {
    const dpr = Math.min(2, devicePixelRatio || 1);
    const w = Math.max(2, Math.round(canvas.clientWidth * dpr)), h = Math.max(2, Math.round(canvas.clientHeight * dpr));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    gl.viewport(0, 0, w, h);
    gl.useProgram(p);
    gl.uniform2f(loc.res, w, h);
    gl.uniform1f(loc.t, reduce ? 0 : now / 1000);
    gl.uniform1i(loc.mode, mode);
    gl.uniform1f(loc.light, light);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (!reduce) raf = requestAnimationFrame(draw);
  };
  raf = requestAnimationFrame(draw);
  return () => cancelAnimationFrame(raf);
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
  const ohio = "?mode=observe&place=conus&lat=41.4993&lon=-81.6944&h=200&bearing=222&el=48.5&fov=2&t=2024-04-08T19:12:00Z&rate=20";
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
      text: "An eye, a bearing, a clock. New York from One World Trade Center, or the 8 April 2024 eclipse over Ohio.",
      chips: [["?place=nyc", "New York"], ["?place=hpn", "Westchester"], [ohio, "Ohio eclipse"]] },
    { mode: 2, light: 0, kicker: "Orbit", title: "Coast", href: "?mode=orbit",
      text: "Place a craft, set a velocity, watch the orbit. A Hohmann burn raises the far side. Replay is bit-exact.",
      chips: [["?mode=orbit", "400 km"], ["?mode=orbit&setup=hohmann", "Hohmann"]] },
  ];
  const grid = root.querySelector(".cards");
  const stops = [];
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
    const stop = preview(canvas, c.mode, c.light);
    if (stop) stops.push(stop);
  }
  document.body.append(root);
  const links = [...root.querySelectorAll("a.hit")];
  const keys = { Digit1: cards[0].href, Digit2: cards[1].href, Digit3: cards[2].href };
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
  if (error.hint) row.append(chip(error.hint, "Open the sky instead"));
  root.append(h, p, row);
  document.body.append(root);
  window.sim = { launcher: true, error: error.code };
  window.gradsimBoot?.frame();
}
