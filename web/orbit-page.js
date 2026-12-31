// Orbit mode. The page holds an explicit phase and asks the wasm sandbox to step.
// phase: "live" the burn is whatever the controls say; "replay" the log is played back and the controls do not apply.
// A frame takes `warp` steps of 1 s. The trail is a drawing of positions, not part of the fingerprint.

import { loadOrbit, circularSpeed, hohmannThrust, ORBIT_RADIUS } from "./orbit-host.js";
import { buildUrl } from "./scene.js";
import { buildId } from "./sim-host.js";
import { encodeOrbit, decodeOrbit, orbitSummary, playOrbit } from "./orbit-link.js";
import { corePath } from "./core-archive.js";
import { usageSwitch } from "./usage.js";
import { contextOf, fit, simpleDevice } from "./gfx/simple-gpu.js";

const WGSL = /* wgsl */`
struct View { mvp: mat4x4f, color: vec4f, eye: vec4f, res: vec4f }
@group(0) @binding(0) var<uniform> u: View;
struct Out { @builtin(position) at: vec4f, @location(0) p: vec3f }
@vertex fn vs(@location(0) p: vec3f) -> Out { return Out(u.mvp * vec4f(p, 1.0), p); }
/** The planet: its lit side towards the upper left of the view, and a thin bright limb. */
@fragment fn globe(v: Out) -> @location(0) vec4f {
  let n = normalize(v.p); let e = normalize(u.eye.xyz - v.p);
  let side = normalize(cross(vec3f(0.0, 1.0, 0.0), u.eye.xyz)); let sun = normalize(normalize(u.eye.xyz) - side * 0.9 + vec3f(0.0, 0.7, 0.0));
  let day = 0.12 + 0.88 * smoothstep(-0.15, 0.75, dot(n, sun)); let limb = pow(1.0 - max(dot(n, e), 0.0), 3.0);
  return vec4f(u.color.rgb * day + vec3f(0.25, 0.55, 0.75) * limb * day, 1.0);
}
@fragment fn flat(v: Out) -> @location(0) vec4f { return u.color; }
// The craft: a disc 8 pixels across (WebGPU's own points are one).
@vertex fn dot8(@builtin(vertex_index) i: u32, @location(0) p: vec3f) -> Out {
  let corner = vec2f(f32(i & 1u), f32(i >> 1u)) * 2.0 - 1.0; let c = u.mvp * vec4f(p, 1.0);
  return Out(vec4f(c.xy + corner * 4.0 * u.res.z / u.res.xy * 2.0 * c.w, c.zw), vec3f(corner, 0.0));
}
@fragment fn disc(v: Out) -> @location(0) vec4f { if (length(v.p.xy) > 1.0) { discard; } return u.color; }`;

const STYLE = `
  #orbHud, #orbBar { position: fixed; z-index: 6; display: flex; gap: 8px; align-items: center; }
  #orbHud { left: calc(env(safe-area-inset-left, 0px) + 12px); right: calc(env(safe-area-inset-right, 0px) + 12px);
    top: calc(env(safe-area-inset-top, 0px) + 12px); justify-content: space-between; pointer-events: none; }
  #orbHud .read { background: var(--surface); border: 1px solid var(--hair); border-radius: 12px; padding: 8px 12px;
    -webkit-backdrop-filter: blur(16px) saturate(1.3); backdrop-filter: blur(16px) saturate(1.3); pointer-events: auto;
    font: 600 13px/1.35 var(--font); font-variant-numeric: tabular-nums; }
  #orbHud a, #orbBar button { pointer-events: auto; }
  #orbBar { left: calc(env(safe-area-inset-left, 0px) + 12px); right: calc(env(safe-area-inset-right, 0px) + 12px);
    bottom: calc(env(safe-area-inset-bottom, 0px) + 12px); flex-wrap: wrap; }
  #orbBar button, #orbHud a { min-width: 44px; min-height: 44px; display: inline-flex; align-items: center; justify-content: center; text-decoration: none; }
  #orbBar .seg { display: flex; }
  #orbUsage.on { color: var(--ink); background: var(--surface); border-color: var(--hair); }
  #fp { font: 600 12px/1.3 var(--mono); color: var(--dim); }
  #orbNote { color: var(--green); }
`;

function mul(a, b) {
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
    o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
  }
  return o;
}
function lookAt(eye, target) {
  const f = norm(sub(target, eye)), s = norm(cross(f, [0, 1, 0])), u = cross(s, f);
  return new Float32Array([s[0], u[0], -f[0], 0, s[1], u[1], -f[1], 0, s[2], u[2], -f[2], 0, -dot(s, eye), -dot(u, eye), dot(f, eye), 1]);
}
function perspective(fovy, aspect, near, far) {
  const t = 1 / Math.tan(fovy / 2), nf = 1 / (near - far);
  return new Float32Array([t / aspect, 0, 0, 0, 0, t, 0, 0, 0, 0, far * nf, -1, 0, 0, far * near * nf, 0]);   // depth 0 to 1
}
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
function norm(a) { const n = Math.hypot(...a) || 1; return a.map((v) => v / n); }

const TRAIL = 6000, SAMPLES = 4, BLOCK = 256;
/** The orbit's drawing: draw({ mvp, eye, trail (positions, km), craft }) on the canvas. */
export async function orbitScene(canvas) {
  const device = await simpleDevice(), { context, format } = contextOf(canvas, device), module = device.createShaderModule({ code: WGSL });
  const layout = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { hasDynamicOffset: true, minBindingSize: 112 } }] });
  const make = (vertex, fragment, topology, stepMode = "vertex") => device.createRenderPipelineAsync({
    layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }), primitive: { topology }, multisample: { count: SAMPLES },
    vertex: { module, entryPoint: vertex, buffers: [{ arrayStride: 12, stepMode, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }] }] },
    fragment: { module, entryPoint: fragment, targets: [{ format }] }, depthStencil: { format: "depth24plus", depthCompare: "less", depthWriteEnabled: true } });
  const [globe, path, craftDisc] = await Promise.all([make("vs", "globe", "triangle-list"), make("vs", "flat", "line-strip"), make("dot8", "disc", "triangle-strip", "instance")]);
  const { VERTEX, UNIFORM, COPY_DST } = GPUBufferUsage, buffer = (size, usage) => device.createBuffer({ size, usage: usage | COPY_DST });
  const planet = sphere(), shape = buffer(planet.byteLength, VERTEX), line = buffer((TRAIL + 1) * 12, VERTEX), blocks = buffer(BLOCK * 3, UNIFORM);
  device.queue.writeBuffer(shape, 0, planet);
  const group = device.createBindGroup({ layout, entries: [{ binding: 0, resource: { buffer: blocks, size: 112 } }] });
  let targets = null;
  return function draw({ mvp, eye, trail, craft }) {
    const [w, h] = fit(canvas), texture = (f) => device.createTexture({ size: [w, h], format: f, sampleCount: SAMPLES, usage: GPUTextureUsage.RENDER_ATTACHMENT });
    if (targets?.w !== w || targets?.h !== h) { targets?.colour.destroy(); targets?.depth.destroy(); targets = { w, h, colour: texture(format), depth: texture("depth24plus") }; }
    [[0.16, 0.45, 0.58, 1], [0.25, 0.78, 0.95, 1], [0.96, 0.97, 1, 1]].forEach((colour, k) => device.queue.writeBuffer(blocks, k * BLOCK, new Float32Array([...mvp, ...colour, ...eye, 0, w, h, w / canvas.clientWidth, 0])));
    device.queue.writeBuffer(line, 0, new Float32Array([...craft, ...trail]));
    const encoder = device.createCommandEncoder(), pass = encoder.beginRenderPass({
      colorAttachments: [{ view: targets.colour.createView(), resolveTarget: context.getCurrentTexture().createView(), loadOp: "clear", storeOp: "discard", clearValue: [0.015, 0.02, 0.035, 1] }],
      depthStencilAttachment: { view: targets.depth.createView(), depthLoadOp: "clear", depthStoreOp: "discard", depthClearValue: 1 } });
    const part = (k, pipeline, vertices, offset, ...count) => { pass.setPipeline(pipeline); pass.setBindGroup(0, group, [k * BLOCK]); pass.setVertexBuffer(0, vertices, offset); pass.draw(...count); };
    part(0, globe, shape, 0, planet.length / 3);
    if (trail.length > 3) part(1, path, line, 12, trail.length / 3);
    part(2, craftDisc, line, 0, 4, 1);
    pass.end(); device.queue.submit([encoder.finish()]);
  };
}

/** What orbitScene draws, seen from `cam` (azimuth, elevation) far enough out to hold the trail. The kernel's axes in metres, its z up here in kilometres. */
export function orbitView(cam, aspect, trail, craft) {
  const km = (p) => [p[0] / 1000, p[2] / 1000, p[1] / 1000];
  const reach = trail.reduce((far, p) => Math.max(far, Math.hypot(...p)), ORBIT_RADIUS * 1.15) * 2.4 / 1000;
  const eye = [Math.cos(cam.el) * Math.sin(cam.az) * reach, Math.sin(cam.el) * reach, Math.cos(cam.el) * Math.cos(cam.az) * reach];
  return { mvp: mul(perspective(0.9, aspect, reach / 100, reach * 8), lookAt(eye, [0, 0, 0])), eye, trail: trail.flatMap(km), craft: km(craft) };
}

export async function runOrbit({ scene, sceneCanvas, touch }) {
  window.gradsimBoot?.mark("modules");
  for (const id of ["quick", "topright", "thumbs", "trims", "menu", "inst", "systems", "brief", "cockpit"]) {
    const el = document.getElementById(id); if (el) el.style.display = "none";
  }
  document.documentElement.dataset.theme = "dark";
  document.title = "Orbit";
  const style = document.createElement("style"); style.textContent = STYLE; document.head.append(style);
  const hud = document.createElement("div"); hud.id = "orbHud";
  hud.innerHTML = `<a href="?" aria-label="Fly the airplane">Fly</a><div class="read"><div id="orbLine"></div><div id="fp"></div><div id="orbNote"></div></div>`;
  const bar = document.createElement("div"); bar.id = "orbBar";
  const axes = [["Coast", 0], ["Prograde", 1], ["Retrograde", 2], ["Out", 3], ["Normal", 4]];
  bar.innerHTML = `
    <button id="orbPause" aria-label="Pause">Pause</button>
    <div class="seg" role="group" aria-label="Time warp">${[1, 10, 60, 600].map((w) => `<button data-warp="${w}">${w}×</button>`).join("")}</div>
    <div class="seg" role="group" aria-label="Thrust axis">${axes.map(([n, a]) => `<button data-axis="${a}">${n}</button>`).join("")}</div>
    <button id="orbHohmann">Hohmann</button>
    <button id="orbReplay">Replay</button>
    <button id="orbCopy">Copy link</button>
    <button id="orbUsage">Usage data</button>`;
  document.body.append(hud, bar);
  usageSwitch(document.getElementById("orbUsage"));
  const $ = (id) => document.getElementById(id);

  const bytes = await (await fetch("sim.wasm")).arrayBuffer();
  let orbit = await loadOrbit(bytes), build = buildId(bytes);
  // A link to an instant (`#o=`) names the core that flew it. Another build is flown from the archive when it is
  // there (core-archive.js); the fingerprint the link names then decides whether what arrives is that orbit.
  const linked = scene.orbit?.ok ? decodeOrbit(scene.orbit.text) : null;
  if (linked?.ok && linked.orbit.build !== build) {
    try {
      const res = await fetch(corePath(linked.orbit.build)), old = res.ok ? await res.arrayBuffer() : null;
      if (old && buildId(old) === linked.orbit.build) { orbit = await loadOrbit(old); build = linked.orbit.build; }
    } catch { /* not archived, or not an orbit core: the current one plays the log */ }
  }
  const alt = scene.alt, prop = scene.prop, fpa = scene.fpa;
  const speed = scene.spd ?? circularSpeed(alt);
  let burn = { thrust: 0, axis: 0 };
  let hohmannUntil = 0;
  let setup = scene.setup;
  if (setup === "hohmann") {
    burn = { thrust: hohmannThrust(400000, 800000, prop, 20), axis: 1 };
    hohmannUntil = 20;
  }
  // phase is "live" or "replay". replay plays a copy of `log` from the spawn and ignores the buttons.
  let phase = "live";
  let paused = matchMedia("(prefers-reduced-motion: reduce)").matches;
  let warp = scene.warp;
  let log = [];
  let cursor = 0;
  let playedFp = null;
  let note = "";
  const trail = [];
  const spawnNow = () => { trail.length = 0; return orbit.spawn(alt, speed, fpa, prop); };
  let state = spawnNow();
  trail.push(state.pos.slice());
  // The linked instant: play its burns from the spawn. On the fingerprint it names, this is that orbit, bit for bit.
  let restored = null;
  if (scene.orbit && !scene.orbit.ok) note = scene.orbit.error.message;
  else if (linked?.ok) {
    try {
      const played = playOrbit(orbit, { alt, speed, fpa, prop }, linked.orbit);
      state = played.state; log = linked.orbit.log.map((seg) => ({ ...seg }));
      trail.length = 0; trail.push(...played.trail.slice(-TRAIL));
      if (!hohmannUntil) burn = { ...linked.orbit.held };
      paused = true; restored = played.exact ? "exact" : "approximate";
      note = played.exact ? `The linked orbit, ${state.tick} s after its spawn. Bit-exact. Paused.`
        : `The linked orbit was flown by core build ${linked.orbit.build}. Build ${build} plays its burns to another state, so this is approximate. Paused.`;
    } catch (err) { state = spawnNow(); trail.push(state.pos.slice()); note = `The orbit in this link could not be played (${err.message}). The starting orbit was opened.`; restored = "refused"; }
  }

  const drawScene = await orbitScene(sceneCanvas);
  let cam = { az: 0.5, el: 0.4, dragging: null };
  touch.addEventListener("pointerdown", (e) => { if (e.target.closest("button, a")) return; cam.dragging = { x: e.clientX, y: e.clientY, az: cam.az, el: cam.el }; });
  touch.addEventListener("pointermove", (e) => { if (!cam.dragging) return; cam.az = cam.dragging.az - (e.clientX - cam.dragging.x) * 0.005; cam.el = Math.max(-1.2, Math.min(1.2, cam.dragging.el + (e.clientY - cam.dragging.y) * 0.005)); });
  const up = () => { cam.dragging = null; };
  touch.addEventListener("pointerup", up); touch.addEventListener("pointercancel", up);

  function pushLog(ticks, b) {
    const last = log[log.length - 1];
    if (last && last.thrust === b.thrust && last.axis === b.axis) last.ticks += ticks;
    else log.push({ ticks, thrust: b.thrust, axis: b.axis });
  }
  function heldBurn() {
    if (hohmannUntil && state.tick < hohmannUntil) return { thrust: burn.thrust, axis: 1 };
    if (hohmannUntil) return { thrust: 0, axis: 0 };
    return burn;
  }
  function stepLive() {
    let left = Math.min(warp, 100000);
    while (left > 0) {
      const b = heldBurn();
      const room = hohmannUntil && state.tick < hohmannUntil ? hohmannUntil - state.tick : left;
      const n = Math.min(left, room);
      state = orbit.step(n, b.thrust, b.axis);
      pushLog(n, b);
      left -= n;
    }
    trail.push(state.pos.slice());
    if (trail.length > TRAIL) trail.shift();
  }
  function locate(tick) {
    let n = 0;
    for (const seg of log) {
      if (tick < n + seg.ticks) return { seg, left: n + seg.ticks - tick };
      n += seg.ticks;
    }
    return null;
  }
  function startReplay() {
    if (!log.length || phase === "replay") return;
    playedFp = state.fingerprint;
    phase = "replay"; cursor = 0; note = "";
    state = spawnNow();
    trail.push(state.pos.slice());
  }
  function stepReplay() {
    const total = log.reduce((a, s) => a + s.ticks, 0);
    let left = Math.min(warp, total - cursor);
    while (left > 0) {
      const at = locate(cursor);
      const n = Math.min(left, at.left);
      state = orbit.step(n, at.seg.thrust, at.seg.axis);
      cursor += n; left -= n;
    }
    trail.push(state.pos.slice());
    if (cursor >= total) {
      note = state.fingerprint === playedFp ? "Bit-exact." : "Replay did not match.";
      phase = "live";
    }
  }

  const paintHud = () => {
    const altKm = (state.radius - ORBIT_RADIUS) / 1000;
    $("orbLine").textContent = `t ${state.tick} s   ${altKm.toFixed(1)} km   ${state.speed.toFixed(0)} m/s   warp ${warp}`;
    $("fp").textContent = state.fingerprint;
    $("orbNote").textContent = note;
    $("orbPause").textContent = paused ? "Run" : "Pause";
    $("orbPause").classList.toggle("on", paused);
    for (const b of bar.querySelectorAll("[data-warp]")) b.classList.toggle("on", Number(b.dataset.warp) === warp);
    for (const b of bar.querySelectorAll("[data-axis]")) b.classList.toggle("on", Number(b.dataset.axis) === (hohmannUntil && state.tick < hohmannUntil ? 1 : burn.axis));
  };
  /** `instant`: write the orbit itself (its burn log) into the fragment. On pause, Copy link and when the tab is hidden. */
  const publish = (instant = paused) => {
    let link = null;
    if (instant && phase === "live" && state.tick > 0) {
      const text = encodeOrbit({ build, tick: state.tick, propellant: state.propellant, fingerprint: state.fingerprint, paused, held: heldBurn(), log });
      if (text) link = orbitSummary(text, decodeOrbit(text).orbit);
      else note = "Too many burn changes for a link: it opens the starting orbit.";
    }
    const next = buildUrl({ ...scene, warp, setup, orbit: link });
    if (next !== location.pathname + location.search && next !== location.search) history.replaceState(null, "", next);
  };
  const setPaused = (on) => { paused = on; publish(); };
  $("orbPause").addEventListener("click", () => setPaused(!paused));
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") publish(true); });
  $("orbReplay").addEventListener("click", () => { if (log.length) startReplay(); });
  $("orbCopy").addEventListener("click", async () => {
    publish(true);
    try { await navigator.clipboard.writeText(location.href); note = "Link copied."; } catch { note = location.href; }
  });
  $("orbHohmann").addEventListener("click", () => { location.search = "?mode=orbit&setup=hohmann"; });
  for (const b of bar.querySelectorAll("[data-warp]")) b.addEventListener("click", () => { warp = Number(b.dataset.warp); publish(); });
  for (const b of bar.querySelectorAll("[data-axis]")) b.addEventListener("click", () => {
    if (phase === "replay") return;
    hohmannUntil = 0; setup = "leo"; burn = { thrust: Number(b.dataset.axis) === 0 ? 0 : 2000, axis: Number(b.dataset.axis) };
    publish();
  });
  addEventListener("keydown", (e) => {
    if (e.target.closest("input, textarea")) return;
    if (e.code === "Space") { setPaused(!paused); e.preventDefault(); }
    if (e.code === "BracketLeft") warp = [1, 10, 60, 600].filter((w) => w < warp).pop() ?? 1;
    if (e.code === "BracketRight") warp = [1, 10, 60, 600].find((w) => w > warp) ?? 600;
    if (e.code === "KeyR") { if (log.length) startReplay(); }
  });

  const draw = () => drawScene(orbitView(cam, sceneCanvas.clientWidth / Math.max(1, sceneCanvas.clientHeight), trail, state.pos));
  let drew = false;
  function frame() {
    if (!paused) { if (phase === "replay") stepReplay(); else stepLive(); }
    paintHud();
    draw();
    if (!drew) { drew = true; window.gradsimBoot?.frame(); }
    requestAnimationFrame(frame);
  }
  paintHud();
  publish();
  requestAnimationFrame(frame);
  window.sim = {
    orbit: true,
    state: () => state,
    mode: () => phase,
    pause: (on) => setPaused(on),
    /** The address of this instant, written now; what became of the link this page was opened with; one frame's stepping by hand. */
    link: () => { publish(true); return location.href; },
    restored: () => restored, build: () => build, log: () => log.map((seg) => ({ ...seg })), note: () => note,
    burn: (thrust, axis) => { hohmannUntil = 0; burn = { thrust, axis }; },
    advance: (ticks) => { const b = heldBurn(); state = orbit.step(ticks, b.thrust, b.axis); pushLog(ticks, b); return state; },
    fingerprint: () => state.fingerprint,
  };
}

function sphere() {
  const lat = 48, lon = 72, r = ORBIT_RADIUS / 1000, out = [];
  for (let i = 0; i < lat; i++) for (let j = 0; j < lon; j++) {
    const v = (a, b) => {
      const th = a / lat * Math.PI, ph = b / lon * Math.PI * 2;
      return [r * Math.sin(th) * Math.cos(ph), r * Math.cos(th), r * Math.sin(th) * Math.sin(ph)];
    };
    const p00 = v(i, j), p10 = v(i + 1, j), p01 = v(i, j + 1), p11 = v(i + 1, j + 1);
    for (const v of [p00, p10, p11, p00, p11, p01]) out.push(...v);
  }
  return new Float32Array(out);
}
