// The city (bake/skyline.py): FEMA/ORNL USA Structures footprints with USGS 3DEP lidar heights, setbacks and spires,
// and bridge decks and towers from the lidar's bridge class, drawn per 1 km cell at the level of detail the view needs
// (web/skyline.js: every part whose height spans at least a pixel or so). Meshes are built on demand within a time
// budget a frame and kept under a memory budget a tier (least recently drawn first out).
//
// Facades (ILLUSTRATIVE, no public data has windows): storeys of 3.5 m (CHOSEN: typical New York floor-to-floor
// heights run 3 to 4 m) and bays of 1.6 m, glazing 55 % of a bay's width and 50 % of a storey; a seeded share of
// buildings are glass and steel (towers over 60 m more often), the rest brick or stone in a small seeded palette;
// glass reflects the sky by Fresnel (Schlick 1994); every periodic feature is box-filtered over the pixel's footprint
// (Heckbert 1989) so it fades to its mean far away; a seeded 22 % of windows is lit (warm, 8 cd/m2 CHOSEN), always: by
// day it is lost against the facade, at dusk it shows.
// Roofs: grey, seeded. Bridges: steel grey (decks a little darker). Normals from screen derivatives (flat walls).
import { program } from "../render.js";
import { COMMON_GLSL } from "../gfx/shading.js";
import { parseSkyline, levelFor, prefixFor, cellMesh, LEVELS, VERTEX_FLOATS } from "../skyline.js";

const VS = `#version 300 es
in vec3 a_pos; in float a_base; in float a_seed; in float a_kind;
${COMMON_GLSL}
out vec3 v_pos; out float v_up; flat out float v_seed; flat out float v_kind;
void main() {
  v_pos = a_pos; v_up = a_pos.y - a_base; v_seed = a_seed; v_kind = a_kind;
  gl_Position = viewProj * vec4(bend(a_pos), 1.0);
}`;
const FS = `#version 300 es
precision highp float;
in vec3 v_pos; in float v_up; flat in float v_seed; flat in float v_kind;
${COMMON_GLSL}
out vec4 o;
/** Coverage of a pulse train (period P, duty d) over [x - w/2, x + w/2]: the box filter of Heckbert (1989). */
float pulse(float x, float w, float P, float d) {
  float W = max(w, 1e-4);
  float F(float t) { return 0.0; }
  float a = (x - W * 0.5) / P, b = (x + W * 0.5) / P;
  float ia = floor(a) * d + min(fract(a), d), ib = floor(b) * d + min(fract(b), d);
  return mix((ib - ia) / max(b - a, 1e-6), d, smoothstep(0.35, 0.9, W / P));
}
float h1(float x) { return simHash(x); }
void main() {
  vec3 n = normalize(cross(dFdx(v_pos), dFdy(v_pos)));
  vec3 V = normalize(eyeT.xyz - v_pos);
  if (dot(n, V) < 0.0) n = -n;
  vec3 albedo; float glass = 0.0, lit = 0.0;
  bool roof = n.y > 0.6;
  if (v_kind > 1.5) {
    albedo = v_kind > 2.5 ? vec3(0.20, 0.21, 0.22) : vec3(0.12, 0.12, 0.13);         // bridge towers, decks
  } else if (roof) {
    albedo = vec3(0.13 + 0.08 * h1(v_seed * 3.1));
  } else {
    // A wall: its own horizontal coordinate along the wall and the height above the part's base.
    vec3 t = normalize(vec3(-n.z, 0.0, n.x));
    float u = dot(v_pos.xz, t.xz), h = v_up;
    float fu = length(vec2(dFdx(u), dFdy(u))), fh = length(vec2(dFdx(h), dFdy(h)));
    float s = h1(v_seed * 7.3);
    vec3 brick = mix(vec3(0.24, 0.13, 0.09), vec3(0.30, 0.20, 0.14), h1(v_seed * 1.7));
    vec3 stone = mix(vec3(0.42, 0.39, 0.33), vec3(0.50, 0.48, 0.44), h1(v_seed * 2.9));
    bool curtain = s < 0.22;
    vec3 wall = curtain ? vec3(0.10, 0.11, 0.12) : (s < 0.62 ? brick : stone);
    float storey = 3.5, bay = curtain ? 1.5 : 1.6;
    float wx = pulse(u + bay * 0.2, fu, bay, curtain ? 0.92 : 0.55), wy = pulse(h - 0.9, fh, storey, curtain ? 0.85 : 0.5);
    float win = wx * wy * step(2.5, h);        // no windows on the ground floor's lowest metres
    glass = win;
    albedo = mix(wall, vec3(0.04, 0.045, 0.05), win);
    // Lit windows after dusk: a seeded share per window cell (ILLUSTRATIVE).
    float cell = floor(u / bay) * 17.0 + floor(h / storey) * 131.0 + v_seed * 1000.0;
    // Lit windows are lit by day too (offices, stairwells): 8 cd/m2 is lost against a sunlit facade and shows at dusk.
    float resolved = 1.0 - smoothstep(0.3, 1.0, max(fu / bay, fh / storey));
    lit = win * mix(0.22, step(h1(cell), 0.22), resolved);
  }
  vec3 E = irradiance(n, v_pos, terrainShadow(v_pos), 1.0);
  vec3 L = albedo / M_PI * E * exposure();
  if (glass > 0.0) {
    float c = clamp(dot(n, V), 0.0, 1.0), F = 0.04 + 0.96 * pow(1.0 - c, 5.0);
    vec3 R = reflect(-V, n);
    L += glass * F * skyLookup(normalize(vec3(R.x, max(R.y, 0.01), R.z)));
  }
  L += lit * vec3(1.0, 0.72, 0.45) * 8.0 * exposure();
  o = finish(applyAerial(L, v_pos), 1.0);
}`.replace("  float F(float t) { return 0.0; }\n", "");

/** Pixels a part's height must span to be drawn, and the mesh memory budget (MB), by tier. CHOSEN. */
export const SKYLINE_TIERS = { low: { pixels: 2.5, mb: 24 }, medium: { pixels: 1.5, mb: 32 }, high: { pixels: 1.0, mb: 96 } };
const BUILD_MS = 6;

export function skylineLayer(ctx) {
  const { gl, frame, manifest } = ctx;
  const entry = manifest.skyline;
  const rings = [];
  let prog = null, loaded = !entry, pending = entry ? entry.files.length : 0;
  let started = false;
  // The rings are fetched on the first draw, not while the renderer is still compiling: a skyline is about 15 MB and
  // its parse would otherwise land on the main thread before the sky and the terrain had been shown.
  function start() {
    if (started || !entry) return;
    started = true;
    entry.files.slice().sort((a, b) => a.ring - b.ring).reduce((chain, file) => chain.then(() => ctx.laterEntry(file).then((buf) => {
      rings.push(parseSkyline(buf)); pending--; if (pending === 0) loaded = true;
    })), Promise.resolve()).catch((err) => { console.warn("skyline: " + err); loaded = true; });
  }
  const meshes = new Map();           // "ring:cell:level" -> { vao, count, bytes, used, parts }
  let bytes = 0, frameNo = 0, stats = {};
  const hide = ctx.hide ?? null;      // the observer's own tower

  function upload(m) {
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const vb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, vb); gl.bufferData(gl.ARRAY_BUFFER, m.vertices, gl.STATIC_DRAW);
    const S = VERTEX_FLOATS * 4;
    [["a_pos", 3, 0], ["a_base", 1, 12], ["a_seed", 1, 16], ["a_kind", 1, 20]].forEach(([name, size, at]) => {
      const loc = gl.getAttribLocation(prog.p, name);
      if (loc >= 0) { gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, gl.FLOAT, false, S, at); }
    });
    const ib = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, m.indices, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    return { vao, vb, ib, count: m.indices.length, vertices: m.vertices.length / VERTEX_FLOATS, bytes: m.vertices.byteLength + m.indices.byteLength, parts: m.parts };
  }
  function drop(key) {
    const m = meshes.get(key);
    gl.deleteVertexArray(m.vao); gl.deleteBuffer(m.vb); gl.deleteBuffer(m.ib);
    bytes -= m.bytes; meshes.delete(key);
  }
  // Frustum test of a cell's bounding sphere against the view's clip planes (from viewProj, Gribb and Hartmann 2001).
  const planes = Array.from({ length: 6 }, () => new Float32Array(4));
  function setPlanes(m) {
    const row = (r) => [m[r], m[4 + r], m[8 + r], m[12 + r]];
    const r0 = row(0), r1 = row(1), r2 = row(2), r3 = row(3);
    const ps = [r3.map((v, i) => v + r0[i]), r3.map((v, i) => v - r0[i]), r3.map((v, i) => v + r1[i]), r3.map((v, i) => v - r1[i]), r3.map((v, i) => v + r2[i]), r3.map((v, i) => v - r2[i])];
    ps.forEach((p, k) => { const l = Math.hypot(p[0], p[1], p[2]); planes[k].set(p.map((v) => v / l)); });
  }
  const visible = (c, r) => planes.every((p) => p[0] * c[0] + p[1] * c[1] + p[2] * c[2] + p[3] > -r);
  const centres = new Map();
  function centreOf(ri, ci, cell) {
    const key = ri + ":" + ci;
    let c = centres.get(key);
    if (!c) {
      const m = ringsCellMid(cell);
      const p = frame.toNed(m[0], m[1], 0);
      c = [p[1], -p[2] + Math.max(cell.top, 0) * 0.5, -p[0]];
      centres.set(key, c);
    }
    return c;
  }
  const ringsCellMid = (cell) => [cell.lat + 500 / 111000, cell.lon + 500 / (111000 * Math.cos(cell.lat * Math.PI / 180))];

  /** Choose every visible cell's level, build missing meshes within `budget` ms, evict over the tier's memory budget. */
  function select(f, budget) {
    frameNo++;
    const tier = [SKYLINE_TIERS.low, SKYLINE_TIERS.medium, SKYLINE_TIERS.high][f.tier.detail] ?? SKYLINE_TIERS.medium;
    setPlanes(f.viewProj);
    const eye = f.eye, t0 = performance.now();
    const draws = [];
    let waiting = 0, parts = 0, vertices = 0, triangles = 0, cellsSeen = 0;
    for (let ri = 0; ri < rings.length; ri++) {
      const sky = rings[ri];
      for (let ci = 0; ci < sky.cells.length; ci++) {
        const cell = sky.cells[ci], c = centreOf(ri, ci, cell);
        const dist = Math.hypot(c[0] - eye[0], c[2] - eye[2]);
        if (!visible(c, 760 + Math.max(cell.top, 0) * 0.5)) continue;
        cellsSeen++;
        const level = levelFor(Math.max(dist - 710, 1), f.pixel, tier.pixels);
        const count = prefixFor(sky, cell, level);
        if (count === 0) continue;
        const key = ri + ":" + ci + ":" + level;
        let m = meshes.get(key);
        if (!m && performance.now() - t0 < budget) {
          m = upload(cellMesh(sky, cell, count, frame, hide)); m.level = level;
          meshes.set(key, m); bytes += m.bytes;
        }
        if (!m) {
          // Draw a coarser mesh already built while this one waits.
          waiting++;
          for (let l = level + 1; l < LEVELS.length && !m; l++) m = meshes.get(ri + ":" + ci + ":" + l);
          if (!m) continue;
        }
        m.used = frameNo;
        draws.push(m); parts += m.parts; vertices += m.vertices; triangles += m.count / 3;
      }
    }
    // Over budget: the least recently drawn meshes go.
    if (bytes > tier.mb * 1048576) {
      const old = [...meshes.entries()].filter(([, m]) => m.used !== frameNo).sort((a, b) => a[1].used - b[1].used);
      for (const [key] of old) { if (bytes <= tier.mb * 1048576 * 0.9) break; drop(key); }
    }
    stats = { drawCalls: draws.length, parts, vertices, triangles, cellsInView: cellsSeen, waiting, buildMs: performance.now() - t0 };
    return { draws, t0 };
  }

  return {
    id: "skyline", label: "City (buildings and bridges)", source: "FEMA/ORNL USA Structures; USGS 3DEP lidar (bake/skyline.py)",
    settled: () => loaded && stats.waiting === 0,
    inspect: () => ({ ...stats, meshes: meshes.size, gpuBytes: bytes, rings: rings.length }),
    /** Build what the last frame's view wants, for up to `ms` milliseconds, without drawing (checks and captures). */
    pump(f, ms = 250) { start(); if (rings.length && f) { if (!prog) prog = program(gl, VS, FS); select(f, ms); } },
    draw(f) {
      start();
      if (!rings.length) return;
      if (!prog) prog = program(gl, VS, FS);
      const { draws, t0 } = select(f, BUILD_MS);
      gl.useProgram(prog.p);
      gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LESS); gl.depthMask(true); gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE);
      for (const m of draws) { gl.bindVertexArray(m.vao); gl.drawElements(gl.TRIANGLES, m.count, gl.UNSIGNED_INT, 0); }
    },
  };
}
