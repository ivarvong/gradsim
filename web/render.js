// WebGL2 renderer for the baked world. It reads snapshots and owns no truth.
// Scene coordinates: the scene anchor's local frame as x east, y up, z south, in metres.
// The scene is a stack of layers (layers/*.js). Each one draws one kind of thing from one source and can be
// switched off without affecting the others. A layer is { id, label, source, draw(f) }, where `f` is the
// per-frame state built here: camera, matrices, light and time. Layers allocate at creation, not per frame.
import { createGpuTimer } from "./gfx/gputime.js";
import { localFrame, gl3 } from "./world.js";
import { airportGeometry } from "./airport.js";
import { groundArgs } from "./objectgeom.js";
import { drawnTile, meshWindow } from "./surroundings.js";
import { skyLayer } from "./layers/sky.js";
import { terrainLayerSteps, coverLayer } from "./layers/terrain.js";
import { waterLayer } from "./layers/water.js";
import { roadLayer } from "./layers/roads.js";
import { nightLayer } from "./layers/night.js";
import { airportLayers, airportMaxTexels, pavementMicro } from "./layers/airport.js";
import { lightLayer } from "./layers/lights.js";
import { cloudLayer, cloudShape, coverageThreshold } from "./layers/clouds.js";
import { objectLayer } from "./layers/objects.js";
import { imageryLayer } from "./layers/imagery.js";
import { cityLights, NLCD } from "./surroundings.js";
import { glowByAzimuth } from "./gfx/skyglow.js";
import { texturesSettled, job } from "./gfx/jobs.js";
import { program, capabilities, UNITS, FRAME_BINDING, SAMPLER_LIMIT, finishPrograms, warmPrograms } from "./gfx/gl.js";
import { FRAME, FRAME_GLSL, COMMON_GLSL } from "./gfx/shading.js";
import { createPipeline } from "./gfx/pipeline.js";
import { createSkyLuts } from "./gfx/sky-luts.js";
import { createLightModel } from "./gfx/light.js";
import { skyTables, atmosphere } from "./gfx/atmosphere.js";
import { UMBRA_HORIZONTAL } from "./gfx/eclipse.js";
import { adapt, exposureFor, SCENE_REFLECTANCE } from "./gfx/tone.js";
import { detailTexture } from "./gfx/noise.js";
import { season } from "./gfx/season.js";
import { TIERS, chooseTier, effectiveTier } from "./gfx/quality.js";
import { CLOUD_DEFAULTS } from "./gfx/cloudnoise.js";
import { createShadows, eyeAboveGround } from "./gfx/shadow.js";
import { createAircraft } from "./layers/aircraft.js";
import { horizonLayer } from "./layers/horizon.js";
import { parseHeights, heightTexture } from "./gfx/cityshadow.js";
import { skylineLayer } from "./layers/skyline.js";
// The continental base world and its streaming (layers/globe.js, world/*.js).
import { globeLayer, GLOBE_TIERS, GLOBE_REGION } from "./layers/globe.js";
import { createTileArray } from "./world/texpool.js";
import * as streamModule from "./world/stream.js";
import { createFrameChooser, sceneToEcef, localAxes, modelHorizon, aerialRange } from "./world/frame.js";
import { createSr71 } from "./aircraft/sr71.js";
import { createPatches } from "./gfx/report.js";

const RAD = Math.PI / 180;
/** The Moon is drawn this many times its true angular size, so its phase reads on a phone (as before this slice). */
export const MOON_SCALE = 3.0;
/**
 * The scene's density in device pixels a CSS pixel, at most (the canvas itself is at the screen's own density, up to 3):
 * 2, so a 3x phone draws its scene at 2x with MSAA and the composite upscales it (gfx/pipeline.js upscaled). README,
 * "The phone's picture", has the counted trade against 3x without MSAA.
 */
export const SCENE_DENSITY = 2;
export const STRIDE = 11;                                  // floats per lit-surface vertex: position, colour, normal, grid cell

export const normalize = (v) => { const l = Math.hypot(...v); return v.map((x) => x / l); };
export { gl3 };

export { program };

/** Upload interleaved [x y z, r g b, nx ny nz, col row] vertices and indices as one drawable. */
export function mesh(gl, prog, vertices, indices) {
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
  [["a_pos", 3, 0], ["a_col", 3, 12], ["a_normal", 3, 24], ["a_cell", 2, 36]].forEach(([name, size, at]) => {
    const loc = gl.getAttribLocation(prog.p, name);
    if (loc < 0) return;
    gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, gl.FLOAT, false, STRIDE * 4, at);
  });
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
  gl.bindVertexArray(null);
  return { vao, count: indices.length, vertices: vertices.length / STRIDE };
}

// The lit-surface shader shared by pavement and paint: a material albedo per vertex (linear), lit by the frame's
// Sun, Moon and sky with terrain and cloud shadows, seen through the aerial perspective (gfx/shading.js).
export const SURFACE_VS = `#version 300 es
in vec3 a_pos; in vec3 a_col; in vec3 a_normal; in vec2 a_cell;
${FRAME_GLSL}
out vec3 v_col; out vec3 v_pos; out vec3 v_normal; out vec2 v_cell;
void main() { v_col = a_col; v_pos = a_pos; v_normal = a_normal; v_cell = a_cell; gl_Position = viewProj * vec4(a_pos, 1.0); }`;
export const SURFACE_FS = `#version 300 es
precision highp float;
in vec3 v_col; in vec3 v_pos; in vec3 v_normal; in vec2 v_cell;
${COMMON_GLSL}
uniform float u_wear;
out vec4 o;
void main() {
  vec3 n = normalize(v_normal);
  // Pavement wear and patching: detail, not data (CHOSEN contrast), faded by the texture's own mipmaps.
  float wear = u_wear * (texture(u_detail, v_pos.xz / 97.0).r - 0.5) * 1.6 + u_wear * (texture(u_detail, v_pos.xz / 11.0).g - 0.5)
             + u_wear * 0.8 * (texture(u_detail, v_pos.xz / 2.3).r - 0.5);
  vec3 albedo = v_col * (1.0 + wear);
  vec3 E = irradiance(n, v_pos, terrainShadow(v_pos), 1.0);
  o = finish(applyAerial(albedo / M_PI * E * exposure(), v_pos), 1.0);
}`;

/** Use the surface program for this frame (its lighting comes from the frame block). */
export function useSurface(gl, prog) {
  gl.useProgram(prog.p);
}

/**
 * Places points of one runway on the ground in scene coordinates. Runway-frame (s, c) metres, as in aids.js:
 * s along the runway from its first end, c to the right facing along s. Returns (s, c, lift) -> [x, y, z].
 */
export function runwayPlacer(tile, frame, runway, modelLength) {
  const [a, b] = runway.ends.map((e) => frame.toNed(e.lat, e.lon, 0));
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]), un = (b[0] - a[0]) / len, ue = (b[1] - a[1]) / len;
  const k = modelLength ? len / modelLength : 1;
  return {
    length: len,
    /** Unit vector from the first end to the second, in scene coordinates. */
    axis: [ue, 0, -un],
    /** Latitude and longitude of a runway-frame point. */
    latLon(s, c) { return frame.toGeodetic(a[0] + un * s * k - ue * c, a[1] + ue * s * k + un * c); },
    at(s, c, lift) {
      const [lat, lon] = this.latLon(s, c);
      return gl3(frame.toNed(lat, lon, tile.ground(lat, lon).height + lift));
    },
  };
}

/**
 * Convex polygons in the runway frame, draped on the ground as one mesh in the surface shader's layout.
 * Long quads are cut into pieces no longer than `piece` metres so they follow the terrain.
 * `polys` is [{ points: [[s, c], ...], colour: [r, g, b] }].
 */
export function drape(placer, polys, lift, piece = 20) {
  const verts = [], idx = [];
  const vertex = (s, c, colour) => { verts.push(...placer.at(s, c, lift), ...colour, 0, 1, 0, -1, -1); return verts.length / STRIDE - 1; };
  const lerp = (p, q, t) => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
  for (const { points: p, colour } of polys) {
    if (p.length === 4) {
      // Cut along the longer pair of opposite sides.
      const long01 = Math.hypot(p[1][0] - p[0][0], p[1][1] - p[0][1]) >= Math.hypot(p[2][0] - p[1][0], p[2][1] - p[1][1]);
      const [a0, a1, b0, b1] = long01 ? [p[0], p[1], p[3], p[2]] : [p[1], p[2], p[0], p[3]];
      const n = Math.max(1, Math.ceil(Math.hypot(a1[0] - a0[0], a1[1] - a0[1]) / piece));
      const first = verts.length / STRIDE;
      for (let k = 0; k <= n; k++) { vertex(...lerp(a0, a1, k / n), colour); vertex(...lerp(b0, b1, k / n), colour); }
      for (let k = 0; k < n; k++) { const v = first + 2 * k; idx.push(v, v + 1, v + 2, v + 1, v + 3, v + 2); }
    } else {
      const first = verts.length / STRIDE;
      for (const [s, c] of p) vertex(s, c, colour);
      for (let k = 1; k + 1 < p.length; k++) idx.push(first, first + k, first + k + 1);
    }
  }
  return [new Float32Array(verts), new Uint32Array(idx)];
}

export const smooth = (lo, hi, x) => { const t = Math.min(1, Math.max(0, (x - lo) / (hi - lo))); return t * t * (3 - 2 * t); };

/**
 * The camera in the scene's north-east-down frame from a snapshot. `rel` relates the core's anchor frame to the
 * scene frame (world.js `relate`). Writes into `out` = { eye, fwd, right, down }, each a Float64Array(3).
 */
export function cameraFromSnapshot(s, rel, out) {
  const w = s.view_w, x = s.view_x, y = s.view_y, z = s.view_z, m = rel.rotation;
  // Columns of the body-to-anchor rotation are the body axes in the anchor frame.
  rotateInto(out.fwd, m, 1 - 2 * (y * y + z * z), 2 * (x * y + w * z), 2 * (x * z - w * y));
  rotateInto(out.right, m, 2 * (x * y - w * z), 1 - 2 * (x * x + z * z), 2 * (y * z + w * x));
  rotateInto(out.down, m, 2 * (x * z + w * y), 2 * (y * z - w * x), 1 - 2 * (x * x + y * y));
  rotateInto(out.eye, m, s.eye_north, s.eye_east, s.eye_down);
  for (let i = 0; i < 3; i++) out.eye[i] += rel.offset[i];
  return out;
}
function rotateInto(target, m, c0, c1, c2) {
  for (let i = 0; i < 3; i++) target[i] = m[i * 3] * c0 + m[i * 3 + 1] * c1 + m[i * 3 + 2] * c2;
}
export const newCamera = () => ({ eye: new Float64Array(3), fwd: new Float64Array(3), right: new Float64Array(3), down: new Float64Array(3) });


/**
 * A quadratic map from scene (x, z) to terrain grid (column, row), fitted by least squares to the grid's nodes:
 * the scene is a tangent plane and the grid is latitude and longitude, so the map is close to but not exactly
 * affine. Returns { coef: [c0..c5, r0..r5], error } with the largest error in grid cells at the fitted nodes.
 */
export function gridFit(tile, frame) {
  const rowsA = [], cols = [], rows = [];
  for (let a = 0; a <= 12; a++) for (let b = 0; b <= 12; b++) {
    const i = Math.round(a / 12 * (tile.rows - 1)), j = Math.round(b / 12 * (tile.cols - 1));
    const [x, , z] = gl3(frame.toNed(tile.south + i * tile.step, tile.west + j * tile.step, 0));
    rowsA.push([1, x, z, x * x, x * z, z * z]); cols.push(j); rows.push(i);
  }
  const solve = (y) => {
    // Normal equations, scaled for conditioning, by Gaussian elimination with partial pivoting.
    const n = 6, s = [1, 1e-4, 1e-4, 1e-8, 1e-8, 1e-8];
    const M = Array.from({ length: n }, () => new Array(n + 1).fill(0));
    rowsA.forEach((r, k) => { for (let p = 0; p < n; p++) { for (let q = 0; q < n; q++) M[p][q] += r[p] * s[p] * r[q] * s[q]; M[p][n] += r[p] * s[p] * y[k]; } });
    for (let c = 0; c < n; c++) {
      let piv = c;
      for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
      [M[c], M[piv]] = [M[piv], M[c]];
      for (let r = 0; r < n; r++) if (r !== c) { const f = M[r][c] / M[c][c]; for (let q = c; q <= n; q++) M[r][q] -= f * M[c][q]; }
    }
    return M.map((row, p) => row[n] / row[p] * s[p]);
  };
  const c = solve(cols), r = solve(rows);
  const at = (k, coef) => rowsA[k].reduce((sum, v, p) => sum + v * coef[p], 0);
  const error = Math.max(...rowsA.map((_, k) => Math.max(Math.abs(at(k, c) - cols[k]), Math.abs(at(k, r) - rows[k]))));
  return { coef: [...c, ...r], error };
}

// ---- The continental world's frame and projections (world/frame.js, layers/globe.js) ----
const movedCamera = { eye: new Float64Array(3), fwd: new Float64Array(3), right: new Float64Array(3), down: new Float64Array(3) };
/** A camera (north-east-down in frame a) moved into frame b, `rel` = world.js relate(a, b). */
function moveCamera(cam, rel, out) {
  const m = rel.rotation, mul = (target, v, add) => { for (let i = 0; i < 3; i++) target[i] = m[i * 3] * v[0] + m[i * 3 + 1] * v[1] + m[i * 3 + 2] * v[2] + (add ? rel.offset[i] : 0); };
  mul(out.eye, cam.eye, true); mul(out.fwd, cam.fwd, false); mul(out.right, cam.right, false); mul(out.down, cam.down, false);
  return out;
}
/** f.vpRelNear, f.vpRelFar (camera-relative: the view's rotation only) and f.viewProjNear1 (the near-1 m projection). */
function relProjections(f, view, l, r, b, t, near, far, near0) {
  const P = (n, F) => { const p = new Float64Array(16); p[0] = 2 / (r - l); p[5] = 2 / (t - b); p[8] = (r + l) / (r - l); p[9] = (t + b) / (t - b); p[10] = -(F + n) / (F - n); p[11] = -1; p[14] = -2 * F * n / (F - n); return p; };
  const mul = (p, v, out, rot) => { for (let c = 0; c < 4; c++) for (let rr = 0; rr < 4; rr++) { let acc = 0; for (let k = 0; k < 4; k++) acc += p[k * 4 + rr] * (rot && c === 3 ? (k === 3 ? 1 : 0) : view[c * 4 + k]); out[c * 4 + rr] = acc; } return out; };
  f.vpRelNear = mul(P(near, far), view, f.vpRelNear ?? new Float32Array(16), true);
  f.vpRelFar = f.farPass ? mul(P(f.farPass[0], f.farPass[1]), view, f.vpRelFar ?? new Float32Array(16), true) : null;
  f.viewProjNear1 = near > near0 ? mul(P(near0, far), view, f.viewProjNear1 ?? new Float32Array(16), false) : null;
}
/** The aircraft with the near-1 m projection and its depth in front of the world, when the near plane has moved out
 * (the eye is high: nothing of the world is within metres of it). */
function withAircraftDepth(f, draw) {
  if (!f.viewProjNear1) return draw();
  const vp = f.viewProj; f.viewProj = f.viewProjNear1;
  const gl = f.gl; gl.depthRange(0, 0.0005);
  try { draw(); } finally { f.viewProj = vp; gl.depthRange(0, 1); }
}

/** Clouds, CHOSEN until a METAR drives them: scattered fair-weather cumulus (gfx/cloudnoise.js CLOUD_DEFAULTS). */
export const CLOUDS = { ...CLOUD_DEFAULTS };

/**
 * `anchor` is { lat, lon, elevation }: the origin of the scene frame.
 * `detail` is { lat, lon }: where to draw terrain at full resolution.
 * `options.tier`: "low", "medium" or "high" (gfx/quality.js); null chooses automatically.
 * `options.observer` (observer mode, web/observer-page.js): { k: terrestrial refraction, near, far (m), moonAlbedo: { url,
 * near_side_mean }, hide: { lat, lon } (the observer's own building) }. Without it everything is as in flight.
 */
/** The renderer, made at once (checks, the observer, the bench). */
export function createRenderer(canvas, world, anchor, detail, options = {}) {
  const g = buildRenderer(canvas, world, anchor, detail, options, (kind, args, here) => ({ here }));
  for (let r = g.next(); ; r = g.next(r.value?.wait?.here())) if (r.done) return r.value;
}
/**
 * The same renderer, made in pieces with the event loop let run between them (the flight page): building the world's
 * layers was one task of 1.6 to 2.5 s on the main thread at every boot, in which nothing else could run.
 */
export async function createRendererAsync(canvas, world, anchor, detail, options = {}) {
  // Work the build hands off (`offload`) goes to the page's worker (gfx/jobs.js) as soon as it is asked for, and the
  // build waits for it only where it needs the result; if the worker fails, it is made here.
  const offload = (kind, args, here) => ({ here, result: job(kind, args).catch((err) => { console.warn(kind + " in the worker: " + err); return here(); }) });
  const g = buildRenderer(canvas, world, anchor, detail, options, offload);
  // Each piece is a performance measure ("sim:build <piece>"), so a profile shows which one a long task was.
  for (let t = performance.now(), sent; ;) {
    const r = g.next(sent);
    performance.measure("sim:build " + (r.done ? "rest" : r.value.name ?? r.value), { start: t, end: performance.now() });
    if (r.done) return r.value;
    sent = r.value?.wait ? await r.value.wait.result : undefined;
    // scheduler.yield where there is one: a continuation, not a timer, so the build is not held behind timer clamping.
    if (!r.value?.wait) await (globalThis.scheduler?.yield ? globalThis.scheduler.yield() : new Promise((res) => setTimeout(res, 0)));
    t = performance.now();
  }
}
/** The procedural textures the renderer will want, started now in their worker (gfx/jobs.js): the page calls it first thing at boot. */
export function prestartRenderer() { pavementMicro(); cloudShape(); }
// A generator: each `yield` is a point where the async maker lets the event loop run. `offload(kind, args, here)` hands
// work to the page's worker (gfx/jobkinds.js) or keeps it (`here`, a function computing the same result); `yield { wait }`
// on its handle gives the result.
function* buildRenderer(canvas, world, anchor, detail, options = {}, offload = (kind, args, here) => ({ here })) {
  const gl = canvas.getContext("webgl2", { antialias: false, depth: false, alpha: false, powerPreference: "high-performance" });
  if (!gl) throw new Error("this browser has no WebGL2");
  // `?ldr=1`: the path of a device without float render targets (8-bit targets, every pass tone-maps its own output, no
  // bloom, no screen-space occlusion), on one that has them, so it can be looked at and tested.
  const caps = capabilities(gl, new URLSearchParams(globalThis.location?.search ?? "").get("ldr") === "1");
  gl.simDefines = caps.hdr ? "" : "#define LDR 1\n";
  let tierName = chooseTier({ param: options.tier, hdr: caps.hdr, coarsePointer: options.coarsePointer ?? false, device: options.device ?? null });
  // The scene's resolution relative to the tier's own (the frame-rate governor's lever, gfx/governor.js): the tier's
  // object with its scene scale multiplied, made once per change so the pipeline reallocates only then.
  // `govStep` is the frame-rate governor's step (gfx/governor.js ladder): work shed and the scene's scale; null as the tier.
  let govStep = null;
  // `renderScale` is the frame pacer's knob (setRenderScale): the scene target's linear scale on top of the tier's.
  let renderScale = 1;
  const effective = (name) => { const t = effectiveTier(name, govStep); return renderScale === 1 ? t : { ...t, sceneScale: t.sceneScale * renderScale }; };
  const frame = localFrame(anchor.lat, anchor.lon, anchor.elevation);
  const anchorMsl = anchor.elevation - world.tile.geoid(anchor.lat, anchor.lon);
  const emptyVao = gl.createVertexArray();
  // The airport's geometry (airport.js), started first: the worker makes it while the rest is built here.
  const airportArgs = { frame, tile: world.tile, airports: world.manifest.airports, product: world.airportSurfaces ?? null, maxTex: airportMaxTexels(gl) };
  const airportJob = !world.manifest.airports?.length ? null
    : world.tileBytes ? offload("airport", [{ tileBytes: world.tileBytes, anchor, airports: airportArgs.airports, product: airportArgs.product, maxTex: airportArgs.maxTex }], () => airportGeometry(airportArgs))
    : { here: () => airportGeometry(airportArgs) };

  // Shared resources: the frame's uniform block, the detail texture, the sky's tables.
  const ubo = gl.createBuffer(), frameData = new Float32Array(FRAME.size);
  gl.bindBuffer(gl.UNIFORM_BUFFER, ubo);
  gl.bufferData(gl.UNIFORM_BUFFER, frameData.byteLength, gl.DYNAMIC_DRAW);
  gl.bindBufferBase(gl.UNIFORM_BUFFER, FRAME_BINDING, ubo);
  // The sky's tables and the detail noise come from the page's workers (0.1-0.25 s and 80 ms here).
  const detailSize = 256;
  const skyJob = offload("sky", [options.visibility], () => skyTables(atmosphere(options.visibility)));
  const detailJob = offload("detail", [detailSize], () => detailTexture(detailSize));
  const detailBytes = yield { name: "detail", wait: detailJob };
  const detailTex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, detailTex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, detailSize, detailSize, 0, gl.RGBA, gl.UNSIGNED_BYTE, detailBytes);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
  if (caps.anisotropy) gl.texParameterf(gl.TEXTURE_2D, caps.anisotropy.ext.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, caps.anisotropy.max));
  gl.bindTexture(gl.TEXTURE_2D, null);
  const lightModel = createLightModel(options.visibility, yield { name: "sky tables", wait: skyJob });
  const luts = createSkyLuts(gl, lightModel.atmosphere, caps.colour, emptyVao);
  luts.setGlow(glowByAzimuth(world.surroundings?.cover ?? null, world.tile, anchor.lat, anchor.lon, (code) => NLCD.find((c) => c.code === code)?.impervious ?? 0));
  const pipeline = createPipeline(gl, caps, emptyVao);
  pipeline.verify(Object.values(TIERS).map((t) => t.msaa));
  yield "setup";
  const fit = gridFit(world.tile, frame);
  const clouds = { ...CLOUDS, ...options.clouds };
  clouds.threshold = clouds.coverage >= 1 ? -1 : clouds.coverage <= 0 ? 2 : coverageThreshold(detailBytes, detailSize, clouds.coverage);

  // Per-frame state, allocated once.
  const f = {
    eye: new Float32Array(3), right: new Float32Array(3), up: new Float32Array(3), fwd: new Float32Array(3),
    tan: new Float32Array(4), viewProj: new Float32Array(16), light: null, sky: null, seconds: 0, dpr: 1, pixel: 0,
    target: [1, 1], tier: effective(tierName),
    eye64: new Float64Array(3), gl,
  };
  const obs = options.observer ?? null;
  const ctx = { gl, frame, tile: world.tile, manifest: world.manifest, detail, later: world.later, laterEntry: world.laterEntry, hide: obs?.hide ?? null, moonAlbedo: obs?.moonAlbedo ?? null, surface: program(gl, SURFACE_VS, SURFACE_FS), surroundings: world.surroundings ?? null, caps, emptyVao, previous: () => pipeline.previous(), previousBlurred: () => pipeline.previousBlurred() };
  // The ground the layers drape on: the tile with lake and sea beds lowered under the water (surroundings.js).
  const ground = { ...ctx, tile: drawnTile(world.tile, ctx.surroundings?.water, meshWindow(world.tile, detail)) };
  yield "drawn ground";
  // Land cover tints the terrain pass rather than drawing its own; night lights are placed along the roads.
  const cover = coverLayer(ctx), roads = roadLayer(ground);
  yield "roads";
  // One streaming scheduler for everything streamed (world/stream.js), and one photo array (world/texpool.js) shared by
  // the region's NAIP tiles and the continental colour tiles: one bounded cache, the tier's imagery layers less
  // layers/globe.js GLOBE_REGION.color (so that the base's other arrays in a region's frame add no GPU memory: README,
  // "The continental world"); in a region's frame the base holds at most GLOBE_REGION.quota of them (the photos' plan leaves them free), away from regions
  // all of them; least recently used reclaimed across both; made again at a tier change.
  const scheduler = streamModule.createScheduler({ maxInFlight: (GLOBE_TIERS[tierName] ?? GLOBE_TIERS.medium).inFlight, uploadMs: (GLOBE_TIERS[tierName] ?? GLOBE_TIERS.medium).uploadMs });
  const colorArray = createTileArray(gl, { size: 256, mips: 4, internal: gl.SRGB8_ALPHA8, layers: TIERS[tierName].imagery.layers - GLOBE_REGION.color, anisotropy: caps.anisotropy });
  const imagery = imageryLayer({ ...ctx, base: options.base ?? "world/", anchorHeight: anchor.elevation, tier: () => f.tier, shared: () => ({ array: colorArray, scheduler, reserve: GLOBE_REGION.quota }) });
  roads.photo = () => imagery.on;
  // With the 0.6 m ground pyramid in its own compressed array (gfx/ground.js), the shared photo array holds only the
  // continental base's tiles in a region's frame (GLOBE_REGION.quota of them, and the spare the plan always left).
  const photoLayers = () => (imagery.stream?.ground && f.regionLayers !== false ? GLOBE_REGION.quota + GLOBE_REGION.color : f.tier.imagery.layers - GLOBE_REGION.color);
  yield "ground";
  let objects = null;
  const clouds_ = cloudLayer(ctx);
  yield "clouds";
  // The objects are parsed and placed in the page's workers, which get the drawn ground as `groundArgs` describes it.
  objects = objectLayer({ ...ground, later: world.later, imageryScale: imagery.scale, imagery: () => imagery,
    groundJob: () => (ground.tile.heights || world.tileBytes ? groundArgs(ground.tile, world, anchor, detail) : null) });
  yield "objects";
  // Object shadows (gfx/shadow.js): the objects layer casts; drawn into a depth atlas before the scene.
  const shadows = createShadows(gl);
  // The aircraft (layers/aircraft.js): not a world layer; drawn with the opaque layers, its propeller after the clouds.
  const aircraft = createAircraft(gl, options.device === "desktop" ? 1 : 0.5);
  yield "aircraft";
  // Which airframe the frame's vehicle is (f.vehicle.type, web/aircraft/): the SR-71's model is fetched on first use.
  let sr71 = null;
  const airframe = () => (f.vehicle?.type === "sr71" ? (sr71 ??= createSr71(gl, options.aircraftBase ?? "aircraft/")) : aircraft);
  const water = waterLayer(ctx);
  yield "water";
  const night = nightLayer({ ...ground, roads, later: world.later, water: water.maps });
  yield "night";
  const sky_ = skyLayer({ ...ctx, later: world.later });
  yield "sky";
  const lights_ = lightLayer({ ...ctx, water: water.maps });
  yield "lights";
  // The airport and the terrain last: the airport's geometry comes from the worker, which has had the rest to make it.
  // The airport: its ground on the physics surface (drawn by the terrain pass), pavement and paint (layers/airport.js).
  // A place without airports (the base-only "conus" place) has no airport layers to build.
  const noAirport = (id, label) => ({ id, label, source: "no airport in this place", draw() {}, inspect: () => ({ drawCalls: 0 }) });
  const airportGeo = airportJob ? yield { name: "airport geometry", wait: airportJob } : null;
  const airport = airportJob ? airportLayers({ ...ctx, product: world.airportSurfaces ?? null, base: options.base ?? "world/", geometry: airportGeo })
    : { ground: null, runways: noAirport("runways", "Runways"), markings: noAirport("markings", "Markings") };
  yield "airport";
  const terrain = yield* terrainLayerSteps({ ...ground, cover, objects: () => objects, imagery: () => imagery, airport: airport.ground, base: options.base ?? "world/", seamInside: () => globe?.seamInside?.() ?? null });
  roads.fine = () => terrain.fineTerrain;
  yield "terrain";
  const layers = [sky_, terrain, imagery, cover, water, roads, airport.runways, airport.markings, lights_, night, clouds_, objects];
  // The PAPI's housings stand on the airfield whether or not its lights are on: they go with the runways.
  const housings = () => (airport.runways.on && f.regionLayers ? lights_.housings : null);
  // A region's far field and city, when its manifest has them (bake/horizon.py, bake/skyline.py); Westchester has neither.
  if (world.manifest.horizon) layers.splice(2, 0, horizonLayer(ctx));
  if (world.manifest.skyline) layers.push(skylineLayer(ctx));
  // The continental base (layers/globe.js): ground everywhere, under and around the region, in the frame the eye needs
  // (world/frame.js); one streaming scheduler for its tiles (world/stream.js). `?globe=0` leaves it out; `?tiles=<URL>`
  // reads a deeper pyramid from a tile host (docs/serving.md).
  const urlParams = typeof location !== "undefined" ? new URLSearchParams(location.search) : new URLSearchParams();
  if (urlParams.has("wet") && airport.ground?.setWet) {
    const w = Number(urlParams.get("wet"));
    if (Number.isFinite(w)) airport.ground.setWet(w);
  }
  const chooser = createFrameChooser(frame, world.manifest.base_only ? null : { lat: world.tile.south + world.tile.step * (world.tile.rows - 1) / 2, lon: world.tile.west + world.tile.step * (world.tile.cols - 1) / 2 });
  const globe = urlParams.get("globe") === "0" ? null : globeLayer({ gl, caps, scheduler, streamModule, emptyVao, colorArray, conusBase: options.conusBase ?? "world/conus/",
    tiles: urlParams.get("tiles"), debug: urlParams.get("globe"), tierName: () => tierName, month: () => f.month, monthOther: () => f.monthOther,
    hole: () => world.manifest.base_only ? [] : [world.manifest.horizon?.bounds ?? null,
      { south: world.tile.south, west: world.tile.west, north: world.tile.lat(world.tile.rows - 1), east: world.tile.lon(world.tile.cols - 1) }].filter(Boolean) });
  if (globe) layers.splice(1, 0, globe);
  for (const l of layers) l.on = true;

  // The city's surface for its shadows (observer regions with a skyline: bake/skyline.py `cityheight`); a 1 x 1 stand-in.
  let cityTex = null, cityGrid = null;
  const cityStub = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, cityStub); gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16F, 1, 1, 0, gl.RED, gl.HALF_FLOAT, new Uint16Array(1));
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.bindTexture(gl.TEXTURE_2D, null);
  if (obs && world.manifest.cityheight) world.later("cityheight").then(parseHeights).then((g) => { cityGrid = g; cityTex = heightTexture(gl, g); }).catch((err) => console.warn("city heights: " + err));
  const proj = new Float32Array(16), view = new Float32Array(16);
  // Main-thread milliseconds of the last draw by part (layer prepares by layer id), for the frame-time readout.
  const timing = { sky: 0, imagery: 0, objects: 0, terrain: 0, clouds: 0, shadows: 0, scene: 0, post: 0 };
  const meterDirs = Array.from({ length: 35 }, () => [0, 0, 0]);
  const toGl = (out, v) => { out[0] = v[1]; out[1] = -v[2]; out[2] = -v[0]; };
  let exposure = null, lastTime = null, lastEyeMsl = 0, groundLight = null, reportTop = null, patches = null;
  // Last frame's view-projection for what this frame reads from last frame (gfx/occlusion.js); null after a cut.
  const prevViewProj = new Float32Array(16);
  let prevValid = false, classIds = null;
  const put = (at, ...v) => frameData.set(v, at);

  return {
    frame,
    /** The layers in drawing order, for listing and toggling. */
    layers: () => layers.map(({ id, label, source, on }) => ({ id, label, source, on })),
    /** For overlays drawn over the scene: the last frame's state (viewProj, eye, light), or null before the first. */
    frameState: () => (f.light ? f : null),
    /** For checks: a layer's own report of what it last drew, if it keeps one; "pipeline" for the frame's targets. */
    inspect(id) {
      if (id === "shadows") return { ...shadows.stats };
      if (id === "aircraft") return airframe().inspect();
      if (id === "pipeline") return { tier: tierName, ...pipeline.describe(), caps: { hdr: caps.hdr, msaa: caps.msaa, anisotropy: caps.anisotropy?.max ?? 0 }, gridFitError: fit.error, exposure, cityShadows: cityGrid ? { rows: cityGrid.rows, cols: cityGrid.cols } : null, light: f.light && { horizontal: f.light.horizontal, sunE: f.light.sunE, skyE: f.light.skyE, moonE: f.light.moonE, moon: f.light.moon, incidentExposure: f.light.incidentExposure, viewLogAverage: f.light.viewLogAverage, twilight: f.light.twilight } };
      return layers.find((l) => l.id === id)?.inspect?.() ?? null;
    },
    /** For development captures: a layer's own debug output (e.g. the objects layer's impostor atlas as a data URL). */
    /**
     * "pipeline": { view: "ao" | "contact" | "depth" | "normal" | null } draws that buffer over the canvas from the next
     * frame on, { ao: false } turns the occlusion off whatever the tier (true: back on), { classes: false } stops the
     * class ids (they are drawn every frame once "buffers" has been asked for), "samplers" counts every
     * program's samplers against the GPU's limit; "buffers" returns the last frame's ground truth (docs/render-buffers.md): linear depth, world normals and,
     * once a frame has been drawn after the first call, a class id per pixel.
     */
    debug: (id, what) => {
      if (id !== "pipeline") return layers.find((l) => l.id === id)?.debug?.(what) ?? null;
      if (what === "samplers") {
        finishPrograms(gl);
        const all = gl.simSamplers ?? [], most = all.reduce((a, s) => (s.length > a.length ? s : a), []);
        return { limit: SAMPLER_LIMIT, units: gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS), programs: all.length, most: most.length, names: most, over: all.filter((s) => s.length > SAMPLER_LIMIT).map((s) => s.length + ": " + s.join(" ")) };
      }
      if (what && typeof what === "object") {
        if ("ao" in what) pipeline.setOcclusion(!!what.ao);
        if ("view" in what) pipeline.setDebug(what.view ?? null);
        if (what.classes === false) classIds = null;
        return pipeline.describe();
      }
      if (what === "buffers") {
        const b = pipeline.buffers();
        classIds ??= { on: true, data: null, names: null };
        if (!b) return null;
        return { ...b, classId: classIds.data, classes: classIds.names, tan: Array.from(f.tan), near: f.depthPlanes?.[0], far: f.depthPlanes?.[1],
          camera: { eye: Array.from(f.eye), right: Array.from(f.right), up: Array.from(f.up), fwd: Array.from(f.fwd) } };
      }
      return null;
    },
    setLayer(id, on) {
      const layer = layers.find((l) => l.id === id);
      if (!layer) throw new Error("no layer " + id);
      layer.on = !!on;
    },
    tier: () => tierName,
    /** Runway wetness, 0 dry to 1 soaked (layers/airport.js). Omit the argument to read it. */
    wet: (w) => (w === undefined ? airport.runways.inspect?.().wet : airport.ground?.setWet?.(w)),
    /** The meteorological visibility (km) the sky's tables were built for. */
    visibility: () => lightModel.atmosphere.visibility,
    cloudLayer: () => ({ ...clouds }),
    /** The last draw's main-thread time by part (ms), and the streaming counters (tiles uploaded, cells generated). */
    timing: () => timing,
    counters: () => { const st = scheduler.stats(); return { tiles: (imagery.stream?.uploads() ?? 0) + st.uploaded, cells: objects.generated?.() ?? 0, inFlight: st.inFlight, decoded: st.decoded, uploaded: st.uploaded, worstUploadMs: st.worstUploadMs, cache: globe?.inspect?.()?.resident ?? null, region: f.regionLayers ?? true }; },
    /** The streaming scheduler's counters, and forgetting its worst upload (the readout's window). */
    stream: () => ({ ...scheduler.stats(), globe: globe?.inspect?.() ?? null }), resetStreamWorst: () => scheduler.resetWorst(),
    /** Whether streamed data (the imagery tiles) is all in for the current view. */
    /** Which streamed parts are still arriving (for checks): layer ids. */
    unsettled: () => [["imagery", imagery.settled()], ["globe", globe?.settled?.() ?? true], ["objects", objects.settled?.() ?? true], ["clouds", clouds_.settled?.() ?? true], ["night", night.settled()], ["sky", sky_.settled?.() ?? true], ...layers.filter((l) => l.id === "skyline" || l.id === "horizon").map((l) => [l.id, l.settled()])].filter(([, ok]) => !ok).map(([id]) => id),
    settled: () => imagery.settled() && (!globe || !globe.on || globe.settled()) && layers.every((l) => !(l.id === "skyline" || l.id === "horizon") || l.settled()) && (objects.settled?.() ?? true) && (clouds_.settled?.() ?? true) && night.settled() && (sky_.settled?.() ?? true),
    /** Stream for the last frame's view without drawing: up to `uploads` tiles now (checks and screenshots). */
    pump: (uploads) => { if (f.light && globe?.on) { globe.prepare(f); scheduler.pump(); } if (f.light && imagery.on && f.regionLayers !== false) imagery.prepare(f, uploads); if (f.light && objects.on) objects.pump?.(f); if (f.light) for (const l of layers) if (l.on && l.id === "skyline") l.pump(f); },
    tiers: () => Object.keys(TIERS),
    setTier(name, step = govStep) {
      if (!TIERS[name]) throw new Error("no tier " + name);
      tierName = name; govStep = step && step.tier === name ? step : null; f.tier = effective(name);
      colorArray.resize(photoLayers());
    },
    /**
     * Wait, without holding the main thread, for the driver to compile the programs made so far (gfx/gl.js
     * warmPrograms): the page awaits it before its first frame. Resolves with the ms it took.
     */
    /** Before the warm-up: make what the first view will draw (`type` "c172" or "sr71", `view` the camera's mode). */
    prepareView({ type, view, cabin }) { if (type === "c172" && view === "cockpit") aircraft.prepare(cabin); },
    warm: async () => { const t0 = performance.now(); await Promise.all([warmPrograms(gl), texturesSettled()]); return performance.now() - t0; },
    /** The scene target's size in pixels and its scale relative to the tier's (for the frame-time readout). */
    sceneSize: () => ({ size: pipeline.describe()?.scene ?? null, factor: (govStep?.scale ?? 1) * renderScale, step: govStep?.label ?? (renderScale < 1 ? `scene ${Math.round(renderScale * 100)}%` : null) }),
    /**
     * The frame loop's quality knob (flight-page.js, "The loop and the renderer"): draw the scene at `scale` of its
     * linear resolution (0 < scale <= 1; the canvas keeps its size and the composite upscales). The loop's pacer
     * moves it to hold a frame rate; what it costs to change is the renderer's (here: the multisampled scene buffers stay
     * at full size and the scene is drawn into their corner; the single-sample targets after them are allocated again).
     */
    setRenderScale(scale) {
      const s = Math.min(1, Math.max(0.25, Number(scale) || 1));
      if (s === renderScale) return;
      renderScale = s; f.tier = effective(tierName);
    },
    /**
     * A timer of what frames cost on the GPU, for the loop's pacer (gfx/gputime.js: begin() at a frame's start, end()
     * after its last command, poll() every animation frame; `sample(ms)` gets each measurement), or null when the
     * context cannot tell.
     */
    gpuTimer(sample) { const t = createGpuTimer(gl, sample); return t.supported ? t : null; },
    /** The device report's patches: drawn `top` CSS pixels from the top of the screen, or not (null). */
    setReport(top) { reportTop = top; },
    /** Adapt the exposure at once on the next frame (a capture, a reset). */
    snap() { exposure = null; },
    /** The last frame's picture to the canvas again, nothing else drawn (gfx/pipeline.js again): false before the first frame. */
    again() { return pipeline.again(); },
    /** Frames from here on stop short of the canvas, and again() puts them there (gfx/pipeline.js hold). */
    hold(on) { pipeline.hold(on); },
    /** Runway lights by day: on request (true) or by the rule (false, the default). Returns the setting. */
    runwayLightsByDay(on) { return lights_.byDay(on); },
    /** Forget temporal history (the clouds'): the view jumped (a start, a reset). */
    jumped() { clouds_.reset(); water.reset(); pipeline.resetHistory(); prevValid = false; },
    /**
     * camera: from cameraFromSnapshot. focal: focal length in CSS pixels. cy: the boresight's screen y in CSS pixels.
     * sky: { sun, moon } as { azimuth, altitude } in degrees, plus `illuminated` (Moon, 0 to 1) and the true angular radii.
     * seconds: simulation time, for flashing lights and drifting clouds. date: the sky's date, for the season.
     */
    draw(camera, width, height, focal, cy, sky, seconds, date = new Date(), vehicle = null) {
      const T = f.tier;
      f.sky = sky; f.seconds = seconds; f.vehicle = vehicle; f.date = date;
      // The scene's frame (world/frame.js): the region's within 150 km of it, as before; farther, one floating on the
      // ellipsoid under the eye. The camera arrives in the region's frame and is moved into the scene's.
      const pick = chooser.choose(sceneToEcef(frame, [camera.eye[1], -camera.eye[2], -camera.eye[0]]));
      const sf = pick.frame;
      if (sf !== frame) camera = moveCamera(camera, chooser.relate(frame, sf), movedCamera);
      if (pick.changed && !pick.region) { clouds_.reset(); water.reset(); }
      if (pick.changed) { pipeline.resetHistory(); prevValid = false; }
      f.frameInfo = sf; f.regionLayers = pick.region; f.refraction = obs?.k ?? 0; f.geo = pick.geo;
      // The two Blue Marble months around the date (composites stand for mid-month): the globe draws the one published deeper.
      f.month = (date.getUTCMonth() + (date.getUTCDate() >= 16 ? 1 : 0)) % 12 + 1;        // the nearest
      f.monthOther = date.getUTCDate() >= 16 ? date.getUTCMonth() + 1 : (date.getUTCMonth() + 11) % 12 + 1;
      toGl(f.fwd, camera.fwd); toGl(f.right, camera.right); toGl(f.eye, camera.eye); toGl(f.eye64, camera.eye);
      toGl(f.up, camera.down); f.up[0] = -f.up[0]; f.up[1] = -f.up[1]; f.up[2] = -f.up[2];   // up is minus down
      // The eye's height above sea: as before in the region's frame; from its geodetic height elsewhere.
      const sceneMsl = pick.region ? anchorMsl : -(globe?.geoid(sf.lat, sf.lon) ?? 0);
      const eyeMsl = pick.region ? f.eye[1] + anchorMsl + (f.eye[0] * f.eye[0] + f.eye[2] * f.eye[2]) / (2 * 6371000) : pick.geo.h - (globe?.geoid(pick.geo.lat, pick.geo.lon) ?? 0);
      // Observer mode: no airframe near the eye, the scene reaches past the horizon (the far field to 170 km). A near
      // plane of 20 m keeps a 24-bit depth buffer's resolution under 0.1 % of the distance to 5 km, 2.5 % at 60 km.
      // High above the ground (more than 1.5 km over the highest terrain of the tile under the eye) the near plane moves
      // out to 35 % of that height (at most 10 km), so what is far below keeps its depth resolution (world/lod.js
      // depthResolution: 2 cm at 50 km from 85,000 ft instead of 150 m); the aircraft is then drawn in front (below).
      const top = globe?.heightRange(pick.geo.lat, pick.geo.lon)?.[1] ?? null;
      const agl = top === null ? 0 : pick.geo.h - top;
      const near0 = obs?.near ?? 1.0, far = obs?.far ?? 90000;
      const near = agl > 1500 ? Math.min(10000, Math.max(near0, 0.35 * (agl - 600))) : near0;
      f.nearRaised = near > near0 ? near0 : 0;
      // The far pass (the continental base beyond the far plane: render.js below): out to the horizon and the highest
      // terrain past it.
      const reach = Math.sqrt(2 * 6371000 * Math.max(eyeMsl, 0)) + Math.sqrt(2 * 6371000 * 4500) + 30000;
      f.farPass = globe && reach > far ? [far * 0.97, reach] : null;
      const l = -width / 2 / focal, r = width / 2 / focal, t = cy / focal, b = -(height - cy) / focal;
      f.tan[0] = l; f.tan[1] = r; f.tan[2] = b; f.tan[3] = t;
      proj.fill(0);
      proj[0] = 2 / (r - l); proj[5] = 2 / (t - b); proj[8] = (r + l) / (r - l); proj[9] = (t + b) / (t - b);
      proj[10] = -(far + near) / (far - near); proj[11] = -1; proj[14] = -2 * far * near / (far - near);
      const R = f.right, U = f.up, F = f.fwd, E = f.eye;
      view[0] = R[0]; view[1] = U[0]; view[2] = -F[0]; view[3] = 0;
      view[4] = R[1]; view[5] = U[1]; view[6] = -F[1]; view[7] = 0;
      view[8] = R[2]; view[9] = U[2]; view[10] = -F[2]; view[11] = 0;
      view[12] = -(R[0] * E[0] + R[1] * E[1] + R[2] * E[2]); view[13] = -(U[0] * E[0] + U[1] * E[1] + U[2] * E[2]);
      view[14] = F[0] * E[0] + F[1] * E[1] + F[2] * E[2]; view[15] = 1;
      for (let c = 0; c < 4; c++) for (let rr = 0; rr < 4; rr++) {
        f.viewProj[c * 4 + rr] = proj[rr] * view[c * 4] + proj[4 + rr] * view[c * 4 + 1] + proj[8 + rr] * view[c * 4 + 2] + proj[12 + rr] * view[c * 4 + 3];
      }
      // Camera-relative view-projections (no translation: positions relative to the eye) for the continental base, near
      // and far passes, and the near-1 m one the aircraft is drawn with when the near plane has moved out.
      relProjections(f, view, l, r, b, t, near, far, near0);

      // Light, in lux, and the exposure the eye adapts to.
      const lightsOn = cityLights(sky.sun.altitude);
      const L = lightModel.at(sky, eyeMsl, lightsOn);
      // The twilight calibration (gfx/light.js TWILIGHT) is for an eye on the ground. From altitude the Sun sets below the
      // dipped horizon, not the level: above 1 km its factor is taken at the Sun's altitude plus the dip (world/lod.js
      // horizonDip), so a high eye in sunshine is not lit as for dusk on the ground.
      if (eyeMsl > 1000) {
        const dip = Math.acos(6371000 / (6371000 + eyeMsl)) / RAD;
        const Ls = lightModel.at({ ...sky, sun: { ...sky.sun, altitude: sky.sun.altitude + dip } }, eyeMsl, lightsOn);
        const k = Ls.twilight / Math.max(L.twilight, 1e-12);
        if (Math.abs(k - 1) > 1e-6) { L.sunTOA *= k; L.skyE = L.skyE.map((v) => v * k); if (L.skyFull) L.skyFull = L.skyFull.map((v) => v * k); L.twilight = Ls.twilight; L.horizontal = L.horizontal + (k - 1) * (0.2126 * L.skyE[0] + 0.7152 * L.skyE[1] + 0.0722 * L.skyE[2]) / k; }
      }
      // The continental ground's own light (layers/globe.js): sky illuminance at sea level against the Sun's altitude
      // there, the Sun above the atmosphere, and the Moon's and the glow's share of the sky at the eye's Sun.
      {
        const key = [sky.sun.altitude.toFixed(2), sky.moon.altitude.toFixed(1), lightsOn.toFixed(2)].join("|");
        if (!groundLight || groundLight.key !== key) {
          // The globe's table is the uneclipsed sun. light.at reads moon.trueAltitude ahead of altitude, so
        // moving the Moon to -90 does not clear an eclipse, and the whole disc stayed at the umbral sun.
        // Per-point coverage (gfx/eclipse.js eclipseShown) puts the shadow on afterwards. Outside an eclipse
        // the arguments are unchanged.
        const eclipsed = L.eclipse && L.eclipse.covered > 0;
        const at = (alt, moon, on) => lightModel.at({
          ...sky,
          sun: { ...sky.sun, altitude: alt, ...(eclipsed ? { trueAltitude: alt } : {}) },
          moon: moon ? sky.moon : { ...sky.moon, altitude: -90, ...(eclipsed ? { trueAltitude: -90 } : {}) },
        }, 0, on);
          const tab = new Float32Array(96);
          for (let i = 0; i < 32; i++) tab.set(at(-18 + 108 * (i / 31) ** 2, false, 0).skyE, i * 3);
          const own = at(sky.sun.altitude, true, lightsOn).skyE, bare = at(sky.sun.altitude, false, 0).skyE;
          groundLight = { key, sky: tab, solar: at(30, false, 0).sunTOA, extra: own.map((v, i) => Math.max(0, v - bare[i])) };
        }
        f.groundLight = groundLight;
      }
      // The eye's own axes in scene axes (world/frame.js): the light model's directions are in them.
      const ax = localAxes(sf, pick.geo.lat, pick.geo.lon);
      f.localAxes = ax;
      const toScene3 = (v) => [ax[0][0] * v[0] + ax[1][0] * v[1] + ax[2][0] * v[2], ax[0][1] * v[0] + ax[1][1] * v[1] + ax[2][1] * v[2], ax[0][2] * v[0] + ax[1][2] * v[1] + ax[2][2] * v[2]];
      const toLocal3 = (v) => ax.map((a) => a[0] * v[0] + a[1] * v[1] + a[2] * v[2]);
      // Metering: incident, lowered towards the view's own log-average luminance (5 x 7 directions over the frame).
      let n = 0;
      for (let iy = 0; iy < 5; iy++) for (let ix = 0; ix < 7; ix++) {
        const x = l + (r - l) * (ix + 0.5) / 7, y = b + (t - b) * (iy + 0.5) / 5, d = meterDirs[n++];
        d[0] = F[0] + R[0] * x + U[0] * y; d[1] = F[1] + R[1] * x + U[1] * y; d[2] = F[2] + R[2] * x + U[2] * y;
        const k = Math.hypot(d[0], d[1], d[2]); d[0] /= k; d[1] /= k; d[2] /= k;
      }
      // Under a cloud the light that falls on the land below the eye is the shaded beam's: the meter
      // (incident, ISO 2720) reads that, as a hand-held meter under the cloud would, so the exposure opens up in a
      // cloud's shadow and closes again in the sunshine beyond it (adapt, below, takes the eye's time over it).
      if (clouds_.on) {
        const sunScene = toScene3(L.sunDir);
        const beam = eyeMsl > clouds.base ? 1 : clouds_.beamAt(E[0], E[2], sceneMsl, sunScene, [-clouds.wind[0] * seconds, -clouds.wind[1] * seconds], clouds);
        if (beam < 1) {
          const sunH = (0.2126 * L.sunE[0] + 0.7152 * L.sunE[1] + 0.0722 * L.sunE[2]) * Math.max(L.sunDir[1], 0);
          const shaded = Math.max(L.horizontal - sunH * (1 - beam), 1e-9);
          L.exposure *= exposureFor(shaded) / exposureFor(L.horizontal); L.horizontal = shaded; L.cloudBeam = beam;
        }
      }
      const meter = lightModel.viewMeter(L, meterDirs.map(toLocal3), eyeMsl);
      L.incidentExposure = L.exposure; L.exposure = meter.exposure; L.viewLogAverage = meter.logAverage;
      L.sunDir = toScene3(L.sunDir); L.moonDir = toScene3(L.moonDir);
      const now = performance.now();
      exposure = adapt(exposure, L.exposure, lastTime === null ? 0 : (now - lastTime) / 1000, L.horizontal * SCENE_REFLECTANCE / Math.PI);
      lastTime = now; lastEyeMsl = eyeMsl;
      L.day = smooth(-10, 5, sky.sun.altitude); L.lightsOn = lightsOn;
      f.light = L; f.exposure = exposure;
      const seasonNow = season(date);

      // The target's size and the frame block.
      const density = Math.min(canvas.width / width, SCENE_DENSITY);
      const sceneW = width * density * T.sceneScale, sceneH = height * density * T.sceneScale;
      // The size at the full render scale: the pipeline keeps its multisampled buffers at it (setRenderScale is free).
      const sceneFull = [sceneW / renderScale, sceneH / renderScale];
      const scene = pipeline.begin(canvas.width, canvas.height, T, sceneW, sceneH, sceneFull);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      // The C172 has sub-millimetre separations between the printed
      // faces, hands and glass. Give it a full depth buffer at every scale.
      const densityCap = Math.min(density, Math.sqrt(4096000 / (width * height)));
      const cabinScale = options.device === "desktop" ? densityCap : Math.min(densityCap, scene.w / width);
      f.drawCabin = !classIds?.on
        ? draw => pipeline.drawCabin(Math.round(width * cabinScale), Math.round(height * cabinScale), draw, options.device === "desktop") : null;
      f.target = [scene.w, scene.h]; f.dpr = scene.w / width; f.pixel = (r - l) / scene.w;
      frameData.set(f.viewProj, FRAME.viewProj);
      // Last frame for this one's readers (gfx/occlusion.js): its view-projection, occlusion and depth.
      const occ = pipeline.occlusion(), lastV = occ.view;
      frameData.set(prevValid ? prevViewProj : f.viewProj, FRAME.prevViewProj);
      put(FRAME.occl, prevValid && occ.valid ? 1 : 0, lastV?.light.kind ?? 0, 1 / scene.w, 1 / scene.h);
      put(FRAME.depthInfo, lastV?.near ?? 1, lastV?.far ?? 2, 0, prevValid && occ.depthValid ? 1 : 0);
      put(FRAME.depthFront, lastV?.front?.[0] ?? 0, lastV?.front?.[1] ?? 0, 0, 0);
      f.prevViewProj = prevValid ? prevViewProj : null; f.depthPlanes = [near, far];
      put(FRAME.eyeT, E[0], E[1], E[2], seconds);
      put(FRAME.sunDir, ...L.sunDir, sky.sunRadius * RAD);
      put(FRAME.sunE, ...L.sunE, exposure);
      put(FRAME.moonDir, ...L.moonDir, sky.moonRadius * RAD * (obs ? 1 : MOON_SCALE));
      put(FRAME.moonE, ...L.moonE, L.moon.fraction);
      put(FRAME.skyE, ...L.skyE, lightModel.atmosphere.albedo);
      put(FRAME.camRight, ...R, l); put(FRAME.camUp, ...U, r); put(FRAME.camFwd, ...F, b);
      put(FRAME.misc, t, f.pixel, f.dpr, T.detail);
      put(FRAME.grid0, ...fit.coef.slice(0, 4)); put(FRAME.grid1, fit.coef[4], fit.coef[5], fit.coef[6], fit.coef[7]);
      put(FRAME.grid2, ...fit.coef.slice(8, 12));
      put(FRAME.gridSize, world.tile.cols, world.tile.rows, 1 / world.tile.cols, 1 / world.tile.rows);
      const aerialReach = aerialRange(eyeMsl, far);
      put(FRAME.atmo, eyeMsl, sceneMsl, aerialReach, lightsOn);
      put(FRAME.localX, ...ax[0], 0); put(FRAME.localY, ...ax[1], 0); put(FRAME.localZ, ...ax[2], 0);
      put(FRAME.horizon, modelHorizon(eyeMsl), aerialReach, 0, 0);
      put(FRAME.lightTOA, L.sunTOA, L.moonTOA * (sky.moon.altitude > -5 ? 1 : 0), L.glow, lightModel.atmosphere.visibility * 1000);
      const cloudsOn = clouds_.on ? 1 : 0;
      put(FRAME.cloud, clouds.base, clouds.top, clouds.threshold, clouds.extinction);
      put(FRAME.cloudWind, -clouds.wind[0] * seconds, -clouds.wind[1] * seconds, 0, cloudsOn);
      f.eyeMsl = eyeMsl; f.cloudBase = clouds.base; f.cloudTop = clouds.top;
      put(FRAME.cloudMap, ...(clouds_.on ? clouds_.shadowPlan(f, E, L.sunDir, [-clouds.wind[0] * seconds, -clouds.wind[1] * seconds], sceneMsl, clouds) : [0, 0, 0, 0]));
      put(FRAME.season, seasonNow.leaf, seasonNow.autumn, seasonNow.grass, 1);
      put(FRAME.white, ...L.white, 1);
      put(FRAME.observer, obs?.k ?? 0, cityTex ? 1 : 0, cityGrid?.cols ?? 1, cityGrid?.rows ?? 1);
      const ec = L.eclipse;
      put(FRAME.sunFull, ...(L.sunFull ?? [0, 0, 0]), 0);
      put(FRAME.skyFull, ...(L.skyFull ?? [0, 0, 0]), L.umbraWeight ?? 0);
      put(FRAME.eclGeom, ec?.moonDist ?? 0, ec?.moonRadiusM ?? 0, ec?.covered ?? 0, ec && ec.covered > 0 ? 1 : 0);
      put(FRAME.umbraE, UMBRA_HORIZONTAL[0], UMBRA_HORIZONTAL[1], UMBRA_HORIZONTAL[2], 0);
      // The Moon stays where the sky computed it (the aircraft). A posed camera then sees the same shadow.
      // Past SWITCH the scene frame floats under the camera; the aircraft's eye is still in the region frame,
      // so the anchor is carried across or the shadow would follow the camera.
      let moonRef = f.vehicle?.body?.eye ?? null;
      if (moonRef && sf !== frame) {
        const rel = chooser.relate(frame, sf), m = rel.rotation, v = moonRef;
        const ned = [
          m[0] * v[0] + m[1] * v[1] + m[2] * v[2] + rel.offset[0],
          m[3] * v[0] + m[4] * v[1] + m[5] * v[2] + rel.offset[1],
          m[6] * v[0] + m[7] * v[1] + m[8] * v[2] + rel.offset[2],
        ];
        moonRef = [ned[1], -ned[2], -ned[0]];
      }
      if (!moonRef) moonRef = E;
      const moonDist = ec?.moonDist ?? 0;
      put(FRAME.moonAt, moonRef[0] + L.moonDir[0] * moonDist, moonRef[1] + L.moonDir[1] * moonDist, moonRef[2] + L.moonDir[2] * moonDist, 0);
      gl.bindBuffer(gl.UNIFORM_BUFFER, ubo);
      gl.bufferSubData(gl.UNIFORM_BUFFER, 0, frameData);

      // Passes before the scene: the sky's tables, then whatever a layer prepares (terrain shadows, the clouds' march).
      // Each part's main-thread time is kept for the frame-time readout (timing): what a long frame spent its time on.
      const clock = performance.now.bind(performance);
      let t0 = clock();
      for (const k in timing) timing[k] = 0;
      luts.update();
      timing.sky = clock() - t0;
      const bind = (unit, tex) => { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, tex); };
      const bindShared = () => {
        bind(UNITS.u_detail, detailTex); bind(UNITS.u_trans, luts.transmittance); bind(UNITS.u_sky, luts.sky);
        gl.activeTexture(gl.TEXTURE0 + UNITS.u_ground); gl.bindTexture(gl.TEXTURE_2D_ARRAY, terrain.groundTexture()); bind(UNITS.u_cityHeight, cityTex ?? cityStub);
        bind(UNITS.u_cloudShadow, clouds_.shadowTexture());
        bind(UNITS.u_occlusion, occ.texture); bind(UNITS.u_sceneDepth, occ.depth);
        gl.activeTexture(gl.TEXTURE0); shadows.bind();
      };
      bindShared();
      // Far from the region (the floating frame), only the sky, the clouds and the continental base are drawn.
      const drawn = (layer) => layer.on && (pick.region || layer === sky_ || layer === clouds_ || layer === globe);
      colorArray.resize(photoLayers()); colorArray.pool.tick();
      for (const layer of layers) if (drawn(layer) && layer.prepare) { t0 = clock(); layer.prepare(f); timing[layer.id] = clock() - t0; }
      // The streaming scheduler: cancel the stale, start the most wanted, upload within the frame's budget.
      t0 = clock(); scheduler.pump(); timing.stream = clock() - t0;
      t0 = clock();
      shadows.render(f, [objects.on && pick.region ? objects : null, housings(), airframe()], pick.region ? eyeAboveGround(frame, world.tile, anchor.elevation, E) : 1e6, airframe().lamp(f));
      timing.shadows = clock() - t0; t0 = clock();

      pipeline.begin(canvas.width, canvas.height, T, sceneW, sceneH, sceneFull);
      // Alpha 0 marks "nothing drawn yet": the sky (layers/sky.js) fills only those pixels.
      gl.clearColor(0, 0, 0, 0); gl.depthMask(true);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      bindShared();
      // The far pass (world/lod.js depthResolution, README "Depth"): the continental base beyond the near pass's far
      // plane, with its own near and far planes and depth, then the depth is cleared for the near pass, whose content
      // is all nearer. Two frusta instead of one: a 24-bit depth buffer from 1 m to 900 km would resolve 50 km at 900 km.
      // Class ids for a capture (pipeline.classes; docs/render-buffers.md): after each thing that writes depth, the pixels
      // whose depth changed are its own. Ids: 1 + the layer's place in `classNames`.
      const cls = classIds?.on ? pipeline.classes() : null;
      const classNames = cls ? [...layers.map((l) => l.id), "aircraft", "trees", "far"] : null;
      const mark = (name) => { if (cls) { cls.mark(1 + classNames.indexOf(name)); bindShared(); } };
      if (f.farPass && globe?.on) { globe.draw(f, f.vpRelFar); mark("far"); gl.depthMask(true); gl.clear(gl.DEPTH_BUFFER_BIT); cls?.cleared(); }
      // Opaque layers, then the sky where nothing was drawn, then lights and clouds over them.
      // The trees (objects.js drawTrees) are blended over what is behind them: after the sky, and when the eye is below the
      // clouds' base after the clouds too (they stand in front of them); above the base, before (the clouds are in front).
      const treesLate = eyeMsl < clouds.base;
      for (const phase of [undefined, "sky", "late"]) {
        for (const layer of layers) if (drawn(layer) && layer.phase === phase) { layer.draw(f); mark(layer.id); }
        if (phase === undefined) { housings()?.draw(f); withAircraftDepth(f, () => airframe().draw(f)); mark("aircraft"); }
        if (objects.on && pick.region && phase === (treesLate ? "late" : "sky")) { objects.drawTrees(f); mark("trees"); }
      }
      withAircraftDepth(f, () => airframe().drawLate(f));
      if (cls) { mark("aircraft"); classIds.data = cls.read(); classIds.names = ["none", ...classNames]; }
      // The device report's test patches (gfx/report.js), into the scene target so they go through the whole pipeline.
      if (reportTop !== null) { patches ??= createPatches(gl, program, !caps.hdr); patches.draw(scene.w, scene.h, scene.w / width, reportTop); }
      gl.bindVertexArray(null);
      timing.scene = clock() - t0; t0 = clock();
      // The Sun's glare (gfx/pipeline.js sunGlare): its direction in camera axes, its screen position, its illuminance.
      let glare = null;
      if (sky_.on && L.sunDir[1] > -0.02 && !obs) {
        const sd = L.sunDir, cam = [sd[0] * R[0] + sd[1] * R[1] + sd[2] * R[2], sd[0] * U[0] + sd[1] * U[1] + sd[2] * U[2], sd[0] * F[0] + sd[1] * F[1] + sd[2] * F[2]];
        if (cam[2] > 0.05) {
          const ux = (cam[0] / cam[2] - l) / (r - l), uy = (cam[1] / cam[2] - b) / (t - b), rad = sky.sunRadius * RAD;
          const k = exposure;
          const disc = Math.min(60000, (0.2126 * L.sunE[0] + 0.7152 * L.sunE[1] + 0.0722 * L.sunE[2]) * k / (Math.PI * rad * rad)) * 0.6;
          glare = { E: L.sunE.map((v) => v * k), tan: [l, r, b, t], cam: [...cam, rad], uv: [ux, uy, disc] };
        }
      }
      // The frame's depth and view for the occlusion passes and the next frame's readers. The contact shadow's light is the
      // one that casts: the Sun while it is up, the Moon when it is the direct light (as gfx/shadow.js).
      // What the airframe drew in the front depth range: the cockpit with its own planes, or all of it from high up.
      const front = (f.vehicle ? airframe().frontPlanes?.(f) : null) ?? (f.viewProjNear1 ? [f.nearRaised, far] : null);
      const caster = sky.sun.altitude > -1 ? 1 : (sky.moon.altitude > 2 && sky.sun.altitude < -4 ? 2 : 0);
      pipeline.end(canvas.width, canvas.height, exposure, L.white, glare, { tan: [l, r, b, t], near, far, front, right: R, up: U, fwd: F, eye: E,
        prevViewProj: prevValid ? prevViewProj : null, light: { dir: caster === 2 ? L.moonDir : L.sunDir, kind: caster } });
      prevViewProj.set(f.viewProj); prevValid = true;
      timing.post = clock() - t0;
    },
  };
}
