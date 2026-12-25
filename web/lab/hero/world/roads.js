// Roads, railways and the infrastructure a pilot steers by.
//
//  SURFACES  Roads and track beds are DEFERRED DECALS: one box per centreline segment, drawn after the g-buffer pass
//            with the scene depth as a texture; each pixel of ground inside the box is taken into road coordinates
//            and the road material (roads-wgsl.js) replaces albedo, roughness, normal and material there. So a road
//            lies on whatever ground is drawn (any LOD, any displacement the ground part adds), cannot z-fight or
//            float, takes every shadow and the lamps' light like the ground, and is wet when shared.env.wet says so.
//            Pixels outside a 3 m slab about the road's own height, or on steep faces, are left alone; this part's own
//            geometry and the traffic (shared.roads.late) are drawn after the decals, into the same g-buffer.
//  DECKS     Where a road is carried over another or over water (roads-data.js: from the network and the bare-earth
//            DEM), the span is real geometry: deck, parapets, piers, retaining walls, with the same road material.
//  FURNITURE Lamp posts, guard-rail posts, signal masts, catenary, lattice towers, guy wires are BEAMS: camera-facing
//            ribbons with a round section's normals, never thinner than a pixel (their true width becomes stochastic
//            coverage, resolved by TAA), so a wire neither aliases nor vanishes. Thick things (tanks, stacks,
//            platforms, barriers) are plain meshes.
//  LAMPS     Street lights, traffic signals and obstruction lights are handed to shared.lamps (which draws the sprite
//            and lights the ground); the fixtures themselves are geometry by day.
//
// shared.roads = { net, style, infra, rails } for life.js (traffic, trains).
import { shader } from "../gpu.js";
import { FRAME_WGSL } from "../shaders/common.js";
import { GBUF_WGSL } from "../terrain.js";
import { toW } from "../data/frame.js";
import { roadStyle } from "./roads-style.js";
import { CATALOGUE } from "./luminaires.js";
import { loadRoadNet, lineAt, halfWidthOf, smoothLine, finishLine } from "./roads-data.js";
import { ROAD_UNIFORM_WGSL, ROAD_SURFACE_WGSL } from "./roads-wgsl.js";

const HEAD = FRAME_WGSL + GBUF_WGSL + ROAD_UNIFORM_WGSL + /* wgsl */`
@group(0) @binding(0) var<uniform> F: Frame;
@group(1) @binding(0) var<uniform> RU: RoadU;
` + ROAD_SURFACE_WGSL;

const DECAL_WGSL = HEAD + /* wgsl */`
@group(1) @binding(1) var depthT: texture_depth_2d;
struct VOut {
  @builtin(position) pos: vec4f,
  @location(0) @interpolate(flat) v0: vec4f,   // A - camera (xz), unit direction
  @location(1) @interpolate(flat) v1: vec4f,   // length, y at A, y at B, s at A
  @location(2) @interpolate(flat) v2: vec4f,   // cross slope at A, at B, mitre at A, at B
  @location(3) @interpolate(flat) v3: vec4f,   // junction box ahead: lo, hi; the box behind: hi; types (ahead + 4 behind)
  @location(4) @interpolate(flat) v4: vec4f,   // class, urban, seed, 0
}
@vertex fn vs(@builtin(vertex_index) vi: u32, @location(0) i0: vec4f, @location(1) i1: vec4f, @location(2) i2: vec4f, @location(3) i3: vec4f) -> VOut {
  let pk = u32(i3.y); let cls = pk & 15u; let urban = f32((pk >> 4u) & 1u); let seed = f32(pk >> 5u) / 255.0;
  let S = RU.styles[cls];
  let W = S.a.x * S.a.y * 0.5 + max(S.a.z, S.a.w) + urban * (S.c.x + S.c.y) + 0.8;
  let A = i0.xy; let d = i0.zw - A; let L = length(d); let dir = d / L; let right = vec2f(-dir.y, dir.x);
  let c = vec3f(f32(vi & 1u), f32((vi >> 1u) & 1u), f32((vi >> 2u) & 1u));
  let sv = mix(-abs(i2.x) * W - 0.05, L + abs(i2.y) * W + 0.05, c.z);
  let V = 2.5 + W * 0.3;
  let xz = A + dir * sv + right * (c.x * 2.0 - 1.0) * W;
  let world = vec3f(xz.x, mix(i1.x, i1.y, c.z) + (c.y * 2.0 - 1.0) * V, xz.y);
  var o: VOut;
  o.pos = F.viewProj * vec4f(curve(world - F.camPos.xyz), 1.0);
  if (distance(vec3f(A.x, i1.x, A.y), F.camPos.xyz) > S.d.z) { o.pos = vec4f(0.0, 0.0, -1.0, 1.0); }
  o.v0 = vec4f(A - F.camPos.xz, dir); o.v1 = vec4f(L, i1.x, i1.y, i3.x); o.v2 = vec4f(i1.z, i1.w, i2.x, i2.y);
  o.v3 = vec4f(i2.z, i2.w, i3.w, i3.z); o.v4 = vec4f(f32(cls), urban, seed, 0.0);
  return o;
}
struct DOut { @location(0) albedo: vec4f, @location(1) normal: vec4f, @location(2) mat: vec4f }
@fragment fn fs(i: VOut) -> DOut {
  let depth = textureLoad(depthT, vec2i(i.pos.xy), 0);
  let uv = i.pos.xy * F.res.zw;
  let p = F.invViewProj * vec4f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, max(depth, 1e-7), 1.0);
  let rel = p.xyz / p.w;
  let dir = i.v0.zw; let right = vec2f(-dir.y, dir.x);
  let d = rel.xz - i.v0.xy;
  let s = dot(d, dir); let t = dot(d, right);
  let fw = min(vec2f(length(vec2f(dpdx(s), dpdy(s))), length(vec2f(dpdx(t), dpdy(t)))), vec2f(60.0));
  let L = i.v1.x;
  let gn = normalize(cross(dpdx(rel), dpdy(rel)));
  if (RU.env.w < -0.5) {
    var c = vec3f(0.0, 1.0, 0.0);
    let wy0 = F.camPos.y + uncurveY(rel); let py0 = mix(i.v1.y, i.v1.z, sat(s / L)) + t * mix(i.v2.x, i.v2.y, sat(s / L));
    if (depth <= 0.0) { c = vec3f(1.0, 1.0, 1.0); } else if (s < i.v2.z * t || s >= L + i.v2.w * t) { c = vec3f(1.0, 0.0, 0.0); } else if (wy0 > py0 + 0.45) { c = vec3f(0.0, 0.0, 1.0); } else if (wy0 < py0 - 1.7) { c = vec3f(1.0, 1.0, 0.0); }
    if (RU.env.w < -1.5) { c = vec3f(sat(s / L), sat(abs(t) / 20.0), step(0.0, t)); }
    if (RU.env.w < -2.5) { let dl = wy0 - mix(i.v1.y, i.v1.z, 0.5); c = vec3f(sat(dl / 30.0), sat(-dl / 30.0), sat(abs(dl) / 3.0)); }
    var o: DOut; o.albedo = vec4f(c, 0.5); o.normal = vec4f(0.0, 1.0, 0.0, 0.0); o.mat = vec4f(0.0, 1.0, 0.0, 0.0); return o;
  }
  if (depth <= 0.0 || s < i.v2.z * t || s >= L + i.v2.w * t) { discard; }
  let f = sat(s / L);
  let wy = F.camPos.y + uncurveY(rel);
  let cross = mix(i.v2.x, i.v2.y, f);
  let py = mix(i.v1.y, i.v1.z, f) + t * cross;
  // Only ground: within the slab about the road's own height (the drawn ground may differ from the height model by
  // its displacement), and not a steep face (walls, trunks, the sides of anything standing on the road).
  if (abs(wy - py) > 3.0 + RU.styles[7].d.x || abs(gn.y) < 0.6) { discard; }
  let ty = u32(i.v3.w); let t1 = f32(ty & 3u); let t0 = f32((ty >> 2u) & 3u);
  var ja = vec2f(1e3, 0.0); var jb = vec2f(1e3, 0.0);
  if (s < i.v3.x) { ja = vec2f(i.v3.x - s, t1); jb = vec2f(s - i.v3.z, t0); }
  else if (s <= i.v3.y) { ja = vec2f(-1.0, t1); jb = vec2f(-1.0, t1); }
  else { jb = vec2f(s - i.v3.y, t1); }
  let S = RU.styles[u32(i.v4.x)];
  let sf = roadSurface(i.v1.w + s, t, fw, S, i.v4.y, ja, jb, i.v4.z);
  if (RU.env.w < -0.5) { var o: DOut; o.albedo = vec4f(1.0, 0.0, sf.cov, 0.5); o.normal = vec4f(0.0, 1.0, 0.0, 0.0); o.mat = vec4f(0.0, 1.0, 0.0, 0.0); return o; }
  if (sf.cov <= ign(i.pos.xy, F.misc.y) * 0.98 + 0.01) { discard; }
  let along = (i.v1.z - i.v1.y) / L;
  let N = normalize(vec3f(0.0, 1.0, 0.0) - vec3f(dir.x, 0.0, dir.y) * (along + sf.slope.x) - vec3f(right.x, 0.0, right.y) * (cross + sf.slope.y));
  var o: DOut;
  o.albedo = vec4f(sf.albedo, sf.rough); o.normal = vec4f(N, 0.0); o.mat = vec4f(sf.metal, sf.ao, 0.0, 0.0);
  return o;
}`;

// Meshes: a = colour (sRGB) + roughness, or for a deck top (kind 1) class, seed; b = kind, metallic, urban, spare.
const SOLID_WGSL = HEAD + /* wgsl */`
struct VOut { @builtin(position) pos: vec4f, @location(0) cur: vec4f, @location(1) prev: vec4f, @location(2) world: vec3f, @location(3) n: vec3f, @location(4) uv: vec2f,
  @location(5) @interpolate(flat) a: vec4f, @location(6) @interpolate(flat) b: vec4f }
@vertex fn vs(@location(0) p: vec3f, @location(1) n: vec3f, @location(2) uv: vec2f, @location(3) a: vec4f, @location(4) b: vec4f) -> VOut {
  var o: VOut;
  let rel = curve(p - F.camPos.xyz);
  o.pos = F.viewProj * vec4f(rel, 1.0); o.cur = F.viewProjNJ * vec4f(rel, 1.0); o.prev = F.prevViewProj * vec4f(curve(p - F.prevCamPos.xyz), 1.0);
  o.world = p; o.n = n; o.uv = uv; o.a = a; o.b = b;
  return o;
}
@fragment fn fs(i: VOut, @builtin(front_facing) front: bool) -> GOut {
  var N = normalize(i.n); if (!front) { N = -N; }
  let kind = u32(i.b.x * 255.0 + 0.5);
  var alb = pow(i.a.rgb, vec3f(2.2)); var rough = i.a.a; var metal = i.b.y; var ao = 1.0;
  let g = vnoise(i.world.xz * 1.3 + i.world.y * 0.7) * 0.6 + vnoise(i.world.xz * 9.0 + i.world.y * 5.0) * 0.4;
  let fw = vec2f(length(vec2f(dpdx(i.uv.x), dpdy(i.uv.x))), length(vec2f(dpdx(i.uv.y), dpdy(i.uv.y))));
  if (kind == 1u) {
    let S = RU.styles[u32(i.a.r * 255.0 + 0.5)];
    let sf = roadSurface(i.uv.x, i.uv.y, fw, S, 0.0, vec2f(1e3, 0.0), vec2f(1e3, 0.0), i.a.g);
    alb = mix(vec3f(0.30, 0.295, 0.28) * (0.8 + 0.4 * g), sf.albedo, step(0.5, sf.cov)); rough = mix(0.85, sf.rough, step(0.5, sf.cov));
    metal = 0.0;
  } else {
    // Concrete and painted steel: streaks down vertical faces, a little mottling everywhere.
    let streak = vnoise(vec2f(dot(i.world.xz, vec2f(0.7, 0.7)) * 2.0, i.world.y * 0.15));
    alb *= (0.82 + 0.36 * g) * mix(1.0, 0.75 + 0.35 * streak, 1.0 - abs(N.y));
    if (kind == 2u) { let wet = RU.env.x; alb *= mix(1.0, 0.6, wet); rough = mix(rough, 0.3, wet * 0.7); }
  }
  var o: GOut;
  o.albedo = vec4f(alb, rough); o.normal = vec4f(N, 0.0); o.mat = vec4f(metal, ao, 0.0, 0.0);
  o.motion = vec4f(motionOf(i.cur, i.prev), 0.0, 0.0);
  return o;
}`;

// Beams: i0 = A xyz, radius at A; i1 = B xyz, radius at B; i2 = colour (linear), roughness + 2 * metallic.
const BEAM_WGSL = FRAME_WGSL + GBUF_WGSL + /* wgsl */`
@group(0) @binding(0) var<uniform> F: Frame;
struct VOut { @builtin(position) pos: vec4f, @location(0) cur: vec4f, @location(1) prev: vec4f, @location(2) q: vec2f, @location(3) @interpolate(flat) side: vec3f,
  @location(4) @interpolate(flat) fwd: vec3f, @location(5) @interpolate(flat) col: vec4f, @location(6) world: vec3f }
fn beam(vi: u32, i0: vec4f, i1: vec4f, i2: vec4f, toward: vec3f, pixel: bool) -> VOut {
  let e = f32(vi & 1u); let u = f32((vi >> 1u) & 1u) * 2.0 - 1.0;
  let P = mix(i0.xyz, i1.xyz, e); var r = mix(i0.w, i1.w, e);
  let axis = normalize(i1.xyz - i0.xyz);
  let view = normalize(toward);
  var side = cross(axis, view); let sl = length(side);
  if (sl < 1e-3) { side = vec3f(1.0, 0.0, 0.0); } else { side /= sl; }
  var cov = 1.0;
  if (pixel) {
    // Never under 0.7 px wide: the missing width becomes coverage.
    let dist = length(P - F.camPos.xyz);
    let px = dist * 2.0 * F.proj.y * F.res.w * 0.7;
    cov = sat(r / px); r = max(r, px);
  }
  let world = P + side * u * r;
  var o: VOut;
  let rel = curve(world - F.camPos.xyz);
  o.pos = F.viewProj * vec4f(rel, 1.0); o.cur = F.viewProjNJ * vec4f(rel, 1.0); o.prev = F.prevViewProj * vec4f(curve(world - F.prevCamPos.xyz), 1.0);
  o.q = vec2f(u, cov); o.side = side; o.fwd = normalize(cross(side, axis)); o.col = i2; o.world = world;
  return o;
}
@vertex fn vs(@builtin(vertex_index) vi: u32, @location(0) i0: vec4f, @location(1) i1: vec4f, @location(2) i2: vec4f) -> VOut {
  return beam(vi, i0, i1, i2, F.camPos.xyz - mix(i0.xyz, i1.xyz, 0.5), true);
}
@vertex fn vsShadow(@builtin(vertex_index) vi: u32, @location(0) i0: vec4f, @location(1) i1: vec4f, @location(2) i2: vec4f) -> VOut {
  return beam(vi, i0, i1, i2, F.sunDir.xyz, false);
}
@fragment fn fs(i: VOut) -> GOut {
  if (i.q.y < 0.999 && i.q.y <= ign(i.pos.xy, F.misc.y)) { discard; }
  var fwd = i.fwd; if (dot(fwd, F.camPos.xyz - i.world) < 0.0) { fwd = -fwd; }
  let N = normalize(i.side * i.q.x * 0.92 + fwd * sqrt(max(1.0 - i.q.x * i.q.x * 0.85, 0.0)));
  let metal = step(1.5, i.col.a); let rough = i.col.a - 2.0 * metal;
  var o: GOut;
  o.albedo = vec4f(i.col.rgb * (0.85 + 0.3 * vnoise(i.world.xz * 3.0 + i.world.y * 2.0)), rough); o.normal = vec4f(N, 0.0); o.mat = vec4f(metal, 1.0, 0.0, 0.0);
  o.motion = vec4f(motionOf(i.cur, i.prev), 0.0, 0.0);
  return o;
}`;

export const WGSL = { "decal.vsfs": DECAL_WGSL, "solid.vsfs": SOLID_WGSL, "beam.vsfs": BEAM_WGSL };

const CELL = 1024;
const BOX_INDEX = new Uint16Array([1, 3, 7, 1, 7, 5, 0, 6, 2, 0, 4, 6, 2, 6, 7, 2, 7, 3, 0, 5, 4, 0, 1, 5, 4, 5, 7, 4, 7, 6, 0, 3, 1, 0, 2, 3]);

/** Where the eye stands for good (the sky page), in W, or null: what is never drawn from there is not kept. New York's street furniture is 200 MB. */
let stand = null;
const kept = (cells) => [...cells.values()].filter((c) => !stand || Math.hypot(c.cx - stand[0], c.cz - stand[1]) <= c.far + CELL * 0.75);

/** Instances sorted into square cells with a draw distance: push(x, z, far, floats...) -> finish() = { data, chunks }. */
function instanceBatch(floats) {
  const cells = new Map();
  return {
    count: 0,
    push(x, z, far, arr) {
      const key = `${Math.floor(x / CELL)},${Math.floor(z / CELL)},${far}`;
      let c = cells.get(key); if (!c) cells.set(key, c = { cx: (Math.floor(x / CELL) + 0.5) * CELL, cz: (Math.floor(z / CELL) + 0.5) * CELL, far, a: [], y0: 1e9, y1: -1e9 });
      for (let k = 0; k < floats; k++) c.a.push(arr[k]);
      this.count++;
    },
    finish(yOf = (a, k) => a[k + 1]) {
      const all = kept(cells), data = new Float32Array(all.reduce((n, c) => n + c.a.length, 0)), chunks = [];
      let at = 0;
      for (const c of all) {
        let y = 0; for (let k = 0; k < c.a.length; k += floats) y += yOf(c.a, k);
        data.set(c.a, at * floats);
        chunks.push({ first: at, count: c.a.length / floats, cx: c.cx, cz: c.cz, cy: y / (c.a.length / floats), far: c.far });
        at += c.a.length / floats;
      }
      cells.clear();   // the arrays they were gathered in are four times the packed data
      return { data, chunks };
    },
  };
}

/** Meshes sorted the same way. Vertex: position, normal, uv (floats 0..7), then two rgba8 words. */
function meshBatch() {
  const cells = new Map();
  let cur = null;
  const api = {
    verts: 0,
    at(x, z, far = 9000) {
      const key = `${Math.floor(x / CELL)},${Math.floor(z / CELL)},${far}`;
      cur = cells.get(key); if (!cur) cells.set(key, cur = { cx: (Math.floor(x / CELL) + 0.5) * CELL, cz: (Math.floor(z / CELL) + 0.5) * CELL, far, f: [], w: [], i: [], ysum: 0 });
      return api;
    },
    v(p, n, uv, a, b) {
      cur.f.push(p[0], p[1], p[2], n[0], n[1], n[2], uv[0], uv[1]); cur.ysum += p[1];
      cur.w.push((a[0] | a[1] << 8 | a[2] << 16 | a[3] << 24) >>> 0, (b[0] | b[1] << 8 | b[2] << 16 | (b[3] ?? 0) << 24) >>> 0);
      api.verts++;
      return cur.f.length / 8 - 1;
    },
    quad(p0, p1, p2, p3, a, b, uvs = null) {
      const e1 = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]], e2 = [p3[0] - p0[0], p3[1] - p0[1], p3[2] - p0[2]];
      const n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]], l = Math.hypot(n[0], n[1], n[2]) || 1;
      const nn = [n[0] / l, n[1] / l, n[2] / l], q = [p0, p1, p2, p3].map((p, k) => api.v(p, nn, uvs ? uvs[k] : [0, 0], a, b));
      cur.i.push(q[0], q[1], q[2], q[0], q[2], q[3]);
    },
    /** A box about a centre line from A to B with half-width w (horizontal, across) and heights y0..y1 added to A/B's y. */
    wall(A, B, w, y0, y1, a, b) {
      const dx = B[0] - A[0], dz = B[2] - A[2], l = Math.hypot(dx, dz) || 1, rx = -dz / l * w, rz = dx / l * w;
      const c = (P, s, y) => [P[0] + rx * s, P[1] + y, P[2] + rz * s];
      api.quad(c(A, -1, y1), c(B, -1, y1), c(B, 1, y1), c(A, 1, y1), a, b);
      api.quad(c(A, 1, y0), c(A, 1, y1), c(B, 1, y1), c(B, 1, y0), a, b);
      api.quad(c(B, -1, y0), c(B, -1, y1), c(A, -1, y1), c(A, -1, y0), a, b);
    },
    /** An upright prism of n sides: radius r0 at the base (y0), r1 at the top (y1), capped on top. */
    column(x, z, y0, y1, r0, r1, n, a, b) {
      api.at(x, z, cur.far);
      const top = [];
      for (let k = 0; k < n; k++) {
        const a0 = k / n * 2 * Math.PI, a1 = (k + 1) / n * 2 * Math.PI, c0 = Math.cos(a0), s0 = Math.sin(a0), c1 = Math.cos(a1), s1 = Math.sin(a1);
        const i0 = api.v([x + c0 * r0, y0, z + s0 * r0], [c0, 0, s0], [0, 0], a, b), i1 = api.v([x + c1 * r0, y0, z + s1 * r0], [c1, 0, s1], [0, 0], a, b);
        const i2 = api.v([x + c1 * r1, y1, z + s1 * r1], [c1, 0, s1], [0, 0], a, b), i3 = api.v([x + c0 * r1, y1, z + s0 * r1], [c0, 0, s0], [0, 0], a, b);
        cur.i.push(i0, i2, i1, i0, i3, i2);
        top.push(api.v([x + c0 * r1, y1, z + s0 * r1], [0, 1, 0], [0, 0], a, b));
      }
      for (let k = 1; k + 1 < n; k++) cur.i.push(top[0], top[k + 1], top[k]);
    },
    finish() {
      const all = kept(cells); let nv = 0, ni = 0; for (const c of all) { nv += c.f.length / 8; ni += c.i.length; }
      const buf = new ArrayBuffer(nv * 40), f = new Float32Array(buf), u = new Uint32Array(buf), index = new Uint32Array(ni), chunks = [];
      let v0 = 0, i0 = 0;
      for (const c of all) {
        const n = c.f.length / 8;
        for (let k = 0; k < n; k++) { const o = (v0 + k) * 10; for (let q = 0; q < 8; q++) f[o + q] = c.f[k * 8 + q]; u[o + 8] = c.w[k * 2]; u[o + 9] = c.w[k * 2 + 1]; }
        for (let k = 0; k < c.i.length; k++) index[i0 + k] = c.i[k] + v0;
        chunks.push({ first: i0, count: c.i.length, cx: c.cx, cz: c.cz, cy: c.ysum / Math.max(1, n), far: c.far });
        v0 += n; i0 += c.i.length;
      }
      cells.clear(); cur = null;
      return { vertex: buf, index, count: ni, chunks, verts: nv };
    },
  };
  return api;
}

/** After the g-buffer pass, before lighting: until renderer.js calls `encodeAfterGBuffer` itself (REQUESTS.md), the
 *  pass that clears the g-buffer is recognised on the encoder and `fn(enc)` runs when it ends. */
function afterGBuffer(device, isGBuffer, fn) {
  const create = device.createCommandEncoder.bind(device);
  device.createCommandEncoder = (d) => {
    const enc = create(d), begin = enc.beginRenderPass.bind(enc);
    enc.beginRenderPass = (desc) => {
      const pass = begin(desc);
      if (isGBuffer(desc)) { const end = pass.end.bind(pass); pass.end = () => { end(); fn(enc); }; }
      return pass;
    };
    return enc;
  };
}

export default async function roadsPart(ctx, shared) {
  if (ctx.world?.city) return null;      // a city's own photograph shows its streets, and city-streets.js lights them
  { const at = ctx.observer?.hide && ctx.frame.toW(ctx.observer.hide.lat, ctx.observer.hide.lon); stand = at ? [at[0], at[2]] : null; }
  const { gpu, Q, groundAt } = ctx, { device } = gpu;
  const style = roadStyle(ctx), C = style.classes;
  const want = new Set((Q.get("roads") ?? "decal,decks,furniture,lamps,infra,rails").split(","));
  const net = await loadRoadNet(ctx, shared, style);
  let infra = null;
  if (ctx.world?.surveyed !== false) try {
    const m = await (await fetch(new URL("./baked/infra.json", import.meta.url))).json();
    infra = await (await fetch(new URL("./baked/" + m.file, import.meta.url))).json();
  } catch (e) { /* no infrastructure product: roads only */ }

  // ---- style table: road classes, then the railway classes of the style's track table ----
  const RAIL0 = C.length, railKinds = style.railLines ?? [{ tracks: 2 }];
  const SU = new Float32Array(16 + 8 * 16);
  C.forEach((c, k) => SU.set([c.lanes, c.laneW, c.shL, c.shR, c.centre, c.edge, c.dash[0], c.dash[1], c.kerb, c.sidewalk, c.age, c.wear, c.line, c.oneway, c.far, 0], 16 + k * 16));
  railKinds.slice(0, 8 - RAIL0).forEach((r, k) => SU.set([r.tracks, style.rail.trackSpacing, style.rail.ballast - style.rail.trackSpacing / 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 40000, 1], 16 + (RAIL0 + k) * 16));
  SU.set([...style.paint.white, style.stop.bar], 4); SU.set([...style.paint.yellow, style.stop.setback], 8);
  SU.set([style.stop.crosswalk, style.stop.ladder[0], style.stop.ladder[1], style.drive], 12);
  const ubuf = device.createBuffer({ size: SU.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });

  // ---- railways (the infrastructure product's TIGER rails) as lines of the same kind ----
  const rails = [];
  if (infra && want.has("rails")) for (const r of infra.rails ?? []) {
    const kind = Math.max(0, railKinds.findIndex((q) => !q.name || q.name.test(r.name ?? "")));
    const pts = smoothLine(r.pts.map(([la, lo]) => { const p = toW(la, lo); return [p[0], p[2]]; }), 14);
    if (!pts || pts.length < 2) continue;
    const L = { cls: RAIL0 + Math.min(kind, 7 - RAIL0), rail: railKinds[kind], name: r.name, pts, id: 100000 + rails.length, jn: [], spans: [] };
    finishLine(L, groundAt, 3); L.urban = new Uint8Array(L.n);
    // A railway is graded: its formation is the ground smoothed along the line (cuttings and banks are in the DEM
    // only where it is fine enough), which also keeps trains from pitching over every DEM post.
    for (let pass = 0; pass < 6; pass++) for (let k = 1; k + 1 < L.n; k++) L.y[k] = (L.y[k - 1] + 2 * L.y[k] + L.y[k + 1]) / 4;
    rails.push(L);
  }

  // ---- decal segments ----
  const seg = instanceBatch(16);
  const segOf = (L, li) => {
    const c = L.rail ? null : C[L.cls], seed = Math.floor(net.hash1(L.id * 7 + 3) * 255), far = L.rail ? 40000 : c.far;
    const onSpan = (s) => L.spans.some((sp) => s > sp.s0 && s < sp.s1);
    let j1 = 0;
    for (let k = 0; k + 1 < L.n; k++) {
      const s0 = L.s[k], len = L.s[k + 1] - s0;
      if (len < 0.2 || onSpan(s0 + len / 2)) continue;
      const dx = (L.x[k + 1] - L.x[k]) / len, dz = (L.z[k + 1] - L.z[k]) / len;
      const mitre = (a, b) => {               // the joint with the segment from point a to point b, in this segment's frame
        const l = Math.hypot(L.x[b] - L.x[a], L.z[b] - L.z[a]); if (l < 0.2 || onSpan((L.s[a] + L.s[b]) / 2)) return 0;
        const ex = (L.x[b] - L.x[a]) / l, ez = (L.z[b] - L.z[a]) / l, mx = ex + dx, mz = ez + dz;
        const mc = mx * dx + mz * dz, ms = mx * -dz + mz * dx;
        return mc > 0.2 ? -ms / mc : 0;
      };
      const ka = k > 0 ? mitre(k - 1, k) : 0, kb = k + 2 < L.n ? mitre(k + 1, k + 2) : 0;
      while (j1 < L.jn.length && L.jn[j1].s + L.jn[j1].r < s0) j1++;
      const J1 = L.jn[j1], J0 = L.jn[j1 - 1];
      const lo1 = J1 ? J1.s - J1.r - s0 : 1e6, hi1 = J1 ? J1.s + J1.r - s0 : 2e6, hi0 = J0 ? J0.s + J0.r - s0 : -1e6;
      const types = (J1 ? J1.type : 0) + 4 * (J0 ? J0.type : 0);
      seg.push((L.x[k] + L.x[k + 1]) / 2, (L.z[k] + L.z[k + 1]) / 2, far,
        [L.x[k], L.z[k], L.x[k + 1], L.z[k + 1], L.y[k], L.y[k + 1], L.cross[k], L.cross[k + 1], ka, kb, lo1, hi1, s0, L.cls + 16 * (L.urban[k] & L.urban[k + 1]) + 32 * seed, types, hi0]);
    }
  };
  // Minor roads first: where two decals overlap, the last drawn wins, and that should be the greater road.
  const order = [...net.lines].sort((a, b) => b.cls % 4 - a.cls % 4 || (C[a.cls].lanes - C[b.cls].lanes));
  for (const L of rails) segOf(L);
  for (const L of order) segOf(L);
  const segs = seg.finish((a, k) => a[k + 4]);
  // Drawing order across chunks: railways, then streets, then the rest, by draw distance (far is larger for greater roads).
  segs.chunks.sort((a, b) => (a.far === 40000 ? -1 : a.far) - (b.far === 40000 ? -1 : b.far));

  // ---- decks, furniture, infrastructure ----
  const mesh = meshBatch(), beams = instanceBatch(12), lampData = [];
  const CONC = [150, 147, 140, 220], STEEL = [140, 142, 145, 115], K0 = [0, 0, 0, 0], KW = [2, 0, 0, 0];
  const beam = (A, B, rA, rB, col, rm, far = 2500) => beams.push((A[0] + B[0]) / 2, (A[2] + B[2]) / 2, far, [A[0], A[1], A[2], rA, B[0], B[1], B[2], rB, col[0], col[1], col[2], rm]);
  const lamp = (p, pool, rgb, cd, aim, cosB, kind, period = 0, phase = 0, sw = 1) => lampData.push(p[0], p[1], p[2], pool, rgb[0], rgb[1], rgb[2], cd, aim[0], aim[1], aim[2], cosB, kind, period, phase, sw);
  const frameAt = (L, s) => { const p = lineAt(L, s); return { ...p, rx: -p.dz, rz: p.dx }; };

  if (want.has("decks")) for (const sp of net.bridges) {
    const L = net.lines[sp.line], c = C[L.cls], half = c.lanes * c.laneW / 2, W = half + Math.max(c.shL, c.shR) + 0.45, seed = Math.floor(net.hash1(L.id * 7 + 3) * 255);
    const n = Math.max(2, Math.ceil((sp.s1 - sp.s0) / 5)), top = [c === C[L.cls] ? L.cls : 0, seed, 0, 0];
    let prev = null;
    for (let k = 0; k <= n; k++) {
      const s = sp.s0 + (sp.s1 - sp.s0) * k / n, f = frameAt(L, s), y = Math.max(sp.deckY(s), f.y) + 0.12, g = groundAt(f.x, f.z);
      const at = (t, dy) => [f.x + f.rx * t, y + dy, f.z + f.rz * t];
      const cur = { s, f, y, g, l: at(-W, 0), r: at(W, 0), lb: at(-W, -1.1), rb: at(W, -1.1), at };
      if (prev) {
        mesh.at(f.x, f.z, 30000);
        mesh.quad(prev.l, cur.l, cur.r, prev.r, top, [1, 0, 0, 0], [[prev.s, -W], [cur.s, -W], [cur.s, W], [prev.s, W]]);
        mesh.quad(prev.r, cur.r, cur.rb, prev.rb, CONC, K0); mesh.quad(cur.l, prev.l, prev.lb, cur.lb, CONC, K0);
        mesh.quad(prev.rb, cur.rb, cur.lb, prev.lb, [95, 93, 90, 230], K0);
        // Parapets (0.85 m concrete barrier each side) and, where the deck is low, walls down to the ground.
        for (const sd of [-1, 1]) {
          const a = prev.at(sd * (W - 0.18), 0), b = cur.at(sd * (W - 0.18), 0);
          mesh.wall(a, b, 0.16, 0, 0.85, CONC, K0);
          const clr0 = prev.y - prev.g, clr1 = cur.y - cur.g;
          if (Math.min(clr0, clr1) < 4.2 && Math.max(clr0, clr1) > 0.6 && sp.kind !== "over-water") {
            const o0 = prev.at(sd * W, 0), o1 = cur.at(sd * W, 0), g0 = [o0[0], groundAt(o0[0], o0[2]) - 0.5, o0[2]], g1 = [o1[0], groundAt(o1[0], o1[2]) - 0.5, o1[2]];
            if (sd > 0) mesh.quad(o0, o1, g1, g0, CONC, K0); else mesh.quad(o1, o0, g0, g1, CONC, K0);
          }
        }
      }
      // Piers: a pair of columns under a cap beam every 20 m or so where there is room, never in a road or a track below.
      if (k > 0 && k < n && k % 4 === 2 && y - g > 3.2) {
        const blocked = net.lines.some((M) => M !== L && Math.abs(M.cls - L.cls) + 1 && nearLine(M, f.x, f.z, halfWidthOf(C[M.cls]) + 2.5));
        if (!blocked) {
          for (const sd of [-1, 1]) { const px = f.x + f.rx * sd * W * 0.6, pz = f.z + f.rz * sd * W * 0.6; mesh.at(px, pz, 30000).column(px, pz, groundAt(px, pz) - 1, y - 1.9, 0.55, 0.55, 10, CONC, K0); }
          mesh.at(f.x, f.z, 30000).wall([f.x - f.rx * W * 0.85, y - 1.9, f.z - f.rz * W * 0.85], [f.x + f.rx * W * 0.85, y - 1.9, f.z + f.rz * W * 0.85], 0.6, 0, 0.8, CONC, K0);
        }
      }
      prev = cur;
    }
  }
  /** Is (x, z) within d of line M (bounding box first). */
  function nearLine(M, x, z, d) {
    if (!M.bb) { let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9; for (let k = 0; k < M.n; k++) { x0 = Math.min(x0, M.x[k]); x1 = Math.max(x1, M.x[k]); z0 = Math.min(z0, M.z[k]); z1 = Math.max(z1, M.z[k]); } M.bb = [x0, z0, x1, z1]; }
    if (x < M.bb[0] - d || x > M.bb[2] + d || z < M.bb[1] - d || z > M.bb[3] + d) return false;
    for (let k = 0; k + 1 < M.n; k++) {
      const ex = M.x[k + 1] - M.x[k], ez = M.z[k + 1] - M.z[k], t = Math.min(1, Math.max(0, ((x - M.x[k]) * ex + (z - M.z[k]) * ez) / (ex * ex + ez * ez || 1)));
      if (Math.hypot(M.x[k] + ex * t - x, M.z[k] + ez * t - z) < d) return true;
    }
    return false;
  }

  const lampPosts = [], lampLum = {};
  if (want.has("furniture")) {
    const mix = style.lampMix;
    net.lines.forEach((L, li) => {
      const c = C[L.cls], half = c.lanes * c.laneW / 2;
      const yAt = (f, s) => net.surfaceY(L, s, f.y);
      // Street lighting: cobra heads on the pole line, spaced by the developed class under the street (roads-style.js
      // lamps.by), the luminaire (LED 3,000 / 4,000 K or HPS, its lumens and optic) by district (luminaires.js).
      if (c.lamps) {
        const lp = c.lamps, lit = net.hash1(L.id * 13 + 1), side0 = net.hash1(L.id * 17 + 9) < 0.5 ? 1 : -1;
        let s = 12 + 30 * net.hash1(L.id), n = 0;
        while (s < L.length) {
          const f = frameAt(L, s), dev = L.dev[f.k], rule = lp.by[dev];
          if (!rule) { s += 30; continue; }
          const spacing = rule[0] * (0.92 + 0.16 * net.hash1(L.id * 7 + n)), here = s;
          s += spacing; n++;
          if (lit >= rule[1] || L.dev[f.k] > 24) continue;
          if (L.jn.some((j) => Math.abs(j.s - here) < j.r + 2)) continue;
          const sd = (dev >= lp.stagger ? (n & 1 ? 1 : -1) : side0) * style.drive, off = half + Math.max(c.shL, c.shR) + (L.urban[f.k] ? c.kerb + 0.5 : 0.9);
          const y = yAt(f, here), base = [f.x + f.rx * sd * off, groundAt(f.x + f.rx * sd * off, f.z + f.rz * sd * off), f.z + f.rz * sd * off];
          const topP = [base[0], base[1] + lp.height - 0.25, base[2]], head = [base[0] - f.rx * sd * lp.arm, Math.max(y, base[1]) + lp.height, base[2] - f.rz * sd * lp.arm];
          const cell = net.hash1(Math.floor(f.x / mix.cell) * 7919 + Math.floor(f.z / mix.cell) * 104729), led = cell < mix.led;
          const lum = CATALOGUE[lp.lum + (led ? (cell / mix.led < mix.k4000 ? "LED4k" : "LED") : "HPS")]();
          const col = cell * 7 % 1 < 0.5 ? [0.32, 0.33, 0.34] : [0.10, 0.13, 0.11];
          beam(base, topP, 0.1, 0.065, col, 2.45); beam(topP, head, 0.045, 0.04, col, 2.45);
          beam([head[0] + f.rx * sd * 0.1, head[1] + 0.02, head[2] + f.rz * sd * 0.1], [head[0] - f.rx * sd * 0.55, head[1] + 0.02, head[2] - f.rz * sd * 0.55], 0.13, 0.1, [0.2, 0.2, 0.2], 0.5);
          lampPosts.push(head);
          lampLum[lum.kind] = (lampLum[lum.kind] ?? 0) + lum.lm;
          // switch: 1 + a threshold shared along the street (lamps.js reads the fraction), so streets come on one by one.
          // aim: the horizontal unit vector from the pole to the street (the optic's street side).
          lamp([head[0], head[1] - 0.12, head[2]], 5 * lp.height, lum.rgb, lum.cd, [-f.rx * sd, 0, -f.rz * sd], 0, lum.kind, 0, 0, 1 + 0.9 * net.hash1(L.id * 31 + 5));
        }
      }
      // Guard rail on the outside of limited-access roads where the ground falls away, with its posts.
      if (c.rail) {
        let prev = null;
        for (let s = 2; s < L.length; s += 3.81) {
          const f = frameAt(L, s), off = half + c.shR + 0.5, x = f.x + f.rx * off * style.drive, z = f.z + f.rz * off * style.drive;
          const y = net.surfaceY(L, s, groundAt(x, z)), drop = y - groundAt(f.x + f.rx * (off + 5) * style.drive, f.z + f.rz * (off + 5) * style.drive);
          const on = drop > 1.1 && !L.spans.some((sp) => s > sp.s0 - 2 && s < sp.s1 + 2);
          const cur = on ? [x, y, z] : null;
          if (cur) beam(cur, [x, y + 0.72, z], 0.05, 0.05, [0.45, 0.46, 0.47], 2.5, 900);
          if (cur && prev) { mesh.at(x, z, 4000); const a = [prev[0], prev[1] + 0.42, prev[2]], b = [x, y + 0.42, z]; mesh.quad(a, b, [b[0], b[1] + 0.31, b[2]], [a[0], a[1] + 0.31, a[2]], STEEL, [0, 255, 0, 0]); }
          prev = cur;
        }
      }
      // Median barrier where the two carriageways are close: drawn once, on the line with the lower id.
      if (L.paired) {
        let prev = null;
        for (let k = 0; k < L.n; k++) {
          const d = L.pair[k], ok = d > 0 && d < half * 2 + c.shL * 2 + 3.5;
          const a = Math.max(k - 1, 0), b = Math.min(k + 1, L.n - 1), l = Math.hypot(L.x[b] - L.x[a], L.z[b] - L.z[a]) || 1, rx = -(L.z[b] - L.z[a]) / l, rz = (L.x[b] - L.x[a]) / l;
          const cur = ok && (L.id & 1) === 0 ? [L.x[k] - rx * d / 2 * style.drive, 0, L.z[k] - rz * d / 2 * style.drive] : null;
          if (cur) cur[1] = net.surfaceY(L, L.s[k], groundAt(cur[0], cur[2]));
          if (cur && prev) { mesh.at(cur[0], cur[2], 6000); mesh.wall(prev, cur, 0.3, -0.1, 0.45, CONC, K0); mesh.wall(prev, cur, 0.12, 0.45, 0.82, CONC, K0); }
          prev = cur;
        }
      }
    });
    // Traffic signals: a mast and arm at each approach, heads over the lanes; red and green as blinkers in antiphase.
    const sg = style.signal;
    for (const J of net.junctions) {
      if (J.kind !== "signal") continue;
      [[J.a, J.sa, J.b, 0], [J.b, J.sb, J.a, 1]].forEach(([li, s, oi, ph]) => {
        const L = net.lines[li], c = C[L.cls], ro = halfWidthOf(C[net.lines[oi].cls]), half = c.lanes * c.laneW / 2;
        for (const sign of [1, -1]) {
          const f = frameAt(L, Math.min(L.length, Math.max(0, s + sign * (ro + 1.5)))), dx = f.dx * sign, dz = f.dz * sign, rx = -dz * style.drive, rz = dx * style.drive;
          const pole = [f.x + rx * (half + c.shR + 1.2), 0, f.z + rz * (half + c.shR + 1.2)]; pole[1] = groundAt(pole[0], pole[2]);
          const top = [pole[0], pole[1] + sg.height + 0.6, pole[2]], end = [f.x + rx * half * 0.3, pole[1] + sg.height + 0.8, f.z + rz * half * 0.3];
          beam(pole, top, 0.12, 0.09, [0.3, 0.31, 0.3], 2.5); beam(top, end, 0.07, 0.05, [0.3, 0.31, 0.3], 2.5);
          const hx = f.x + rx * half * 0.5, hz = f.z + rz * half * 0.5, hy = pole[1] + sg.height;
          beam([hx, hy - 0.5, hz], [hx, hy + 0.5, hz], 0.17, 0.17, [0.35, 0.27, 0.02], 0.6);
          lamp([hx - dx * 0.2, hy + 0.3, hz - dz * 0.2], 14, [1, 0.04, 0.02], sg.cd, [-dx, 0, -dz], 0.2, 0, -sg.cycle, ph * sg.cycle / 2 + net.hash1(J.a) * sg.cycle, 0);
          lamp([hx - dx * 0.2, hy - 0.3, hz - dz * 0.2], 14, [0.05, 1, 0.45], sg.cd, [-dx, 0, -dz], 0.2, 0, -sg.cycle, (1 - ph) * sg.cycle / 2 + net.hash1(J.a) * sg.cycle, 0);
        }
      });
    }
  }

  // ---- parking-lot lighting: poles on the lots of the parking product (bake/world_parking.py, baked/parking.json) ----
  // A lot is a frame (origin = stall cell (0, 0)'s back corner, eu along the rows, ev across, both east/north) of nA
  // stalls x nR rows in modules of stall + aisle + stall (18 m). Poles stand on the module lines (where two stall rows
  // meet back to back, and the lot's two long edges) every ~4 mounting heights along them (IES RP-20-14 practice for
  // 8-9 m poles: 30-40 m); interior poles carry type V heads, edge poles type IV aimed into the lot. Luminaires: LED
  // 4,000 K shoeboxes, or 400 W metal halide where the lot is old (the product's age > 0.65). The share of lots that are
  // lit at all (CHOSEN 0.85) and the spacing are practice, not data. ?roads= without "lots" skips them.
  const lotStats = { lots: 0, poles: 0, lm: 0 };
  if ((want.has("lots") || !Q.has("roads")) && ctx.world?.surveyed !== false) {
    try {
      const base = new URL("./baked/", import.meta.url), ptr = await (await fetch(new URL("parking.json", base))).json();
      const meta = await (await fetch(new URL(ptr.file, base))).json(), MOD = meta.module ?? 18;
      for (const [li, l] of meta.lots.entries()) {
        if (net.hash1(li * 41 + 7) > 0.85) continue;
        const o = toW(l.lat, l.lon), eu = [l.eu[0], -l.eu[1]], ev = [l.ev[0], -l.ev[1]], U = l.nA * l.pitch, nM = Math.ceil(l.nR / 2), V = nM * MOD;
        if (U < 15 || V < 10) continue;
        const old = (l.age ?? 0) > 0.65, mid = old ? CATALOGUE.lotMH() : CATALOGUE.lotLED(), edge = old ? CATALOGUE.lotMH() : CATALOGUE.lotEdge();
        const nu = Math.max(1, Math.round(U / 34)), du = U / nu;
        lotStats.lots++;
        for (let m = 0; m <= nM; m++) {
          if (m > 0 && m < nM && nM > 2 && m % 2 === 1) continue;     // interior lines every other module (~36 m apart)
          const isEdge = m === 0 || m === nM, lum = isEdge ? edge : mid, aimS = m === 0 ? 1 : -1;
          for (let k = 0; k < nu; k++) {
            const u = (k + 0.5) * du, x = o[0] + eu[0] * u + ev[0] * m * MOD, z = o[2] + eu[1] * u + ev[1] * m * MOD, g = groundAt(x, z);
            const top = [x, g + lum.mh, z];
            beam([x, g - 0.3, z], [x, g + 0.7, z], 0.32, 0.32, [0.55, 0.54, 0.5], 0.9);        // the concrete base
            beam([x, g + 0.7, z], top, 0.08, 0.06, [0.24, 0.25, 0.25], 2.45);
            const heads = isEdge ? [[ev[0] * aimS, ev[1] * aimS]] : [[ev[0], ev[1]], [-ev[0], -ev[1]]];
            for (const a of heads) {
              const h = [x + a[0] * 0.45, g + lum.mh - 0.1, z + a[1] * 0.45];
              beam([x, g + lum.mh - 0.1, z], [h[0] + a[0] * 0.35, h[1], h[2] + a[1] * 0.35], 0.11, 0.11, [0.2, 0.2, 0.2], 0.5);
              // A twin-head interior pole: each head half the lumens, aimed out either side (a type V pair).
              lamp(h, 5 * lum.mh, lum.rgb, lum.cd / heads.length, [a[0], 0, a[1]], 0, lum.kind, 0, 0, 1 + 0.9 * net.hash1(li * 3 + 1));
              lotStats.lm += lum.lm / heads.length;
            }
            lotStats.poles++;
          }
        }
      }
    } catch (e) { /* no parking product: no lot lights */ }
  }

  // ---- railways: catenary where the style says so, platforms at the stations ----
  if (want.has("rails")) {
    const R = style.rail, grey = [0.33, 0.34, 0.33];
    for (const L of rails) {
      if (L.rail.electrification !== "catenary") continue;
      const W = L.rail.tracks * R.trackSpacing / 2 + 1.2, cat = R.catenary;
      let prev = null;
      for (let s = 5; s < L.length; s += cat.mast) {
        const f = frameAt(L, s), l = [f.x - f.rx * W, f.y, f.z - f.rz * W], r = [f.x + f.rx * W, f.y, f.z + f.rz * W];
        const lt = [l[0], l[1] + cat.height + 1.6, l[2]], rt = [r[0], r[1] + cat.height + 1.6, r[2]];
        beam(l, lt, 0.16, 0.13, grey, 2.5, 5000); beam(r, rt, 0.16, 0.13, grey, 2.5, 5000); beam([lt[0], lt[1] - 0.4, lt[2]], [rt[0], rt[1] - 0.4, rt[2]], 0.1, 0.1, grey, 2.5, 5000);
        const wires = [];
        for (let t = 0; t < L.rail.tracks; t++) { const o = (t - (L.rail.tracks - 1) / 2) * R.trackSpacing; wires.push([f.x + f.rx * o, f.y + cat.wire, f.z + f.rz * o]); }
        if (prev) wires.forEach((w, t) => {
          // Contact wire (level) and the messenger above it, sagging between masts.
          beam(prev[t], w, 0.012, 0.012, [0.25, 0.16, 0.1], 2.4, 1500);
          for (let q = 0; q < 4; q++) { const a = q / 4, b = (q + 1) / 4, sag = (u) => 1.1 - 0.75 * 4 * u * (1 - u), P = (u) => [prev[t][0] + (w[0] - prev[t][0]) * u, prev[t][1] + (w[1] - prev[t][1]) * u + sag(u), prev[t][2] + (w[2] - prev[t][2]) * u]; beam(P(a), P(b), 0.01, 0.01, [0.2, 0.2, 0.2], 2.5, 1500); }
        });
        prev = wires;
      }
    }
    for (const st of infra?.stations ?? []) {
      if (st.fac_type !== undefined && st.fac_type !== 11) continue;
      const p = toW(st.ll[0], st.ll[1]);
      let best = null, bd = 80;
      for (const L of rails) for (let k = 0; k < L.n; k++) { const d = Math.hypot(L.x[k] - p[0], L.z[k] - p[2]); if (d < bd) { bd = d; best = [L, L.s[k]]; } }
      if (!best) continue;
      const [L, s0] = best, W = L.rail.tracks * R.trackSpacing / 2 + 0.3;
      for (const sd of [-1, 1]) {
        let prev = null;
        for (let s = Math.max(1, s0 - 80); s <= Math.min(L.length - 1, s0 + 80); s += 8) {
          const f = frameAt(L, s), c = [f.x + f.rx * sd * (W + 1.8), f.y, f.z + f.rz * sd * (W + 1.8)];
          if (prev) {
            mesh.at(c[0], c[2], 12000); mesh.wall(prev, c, 1.8, -0.3, 1.2, [168, 165, 158, 215], KW);
            // A canopy over the middle third on posts.
            if (Math.abs(s - s0) < 30) { mesh.wall([prev[0], prev[1] + 4.3, prev[2]], [c[0], c[1] + 4.3, c[2]], 2.0, 0, 0.18, [70, 92, 80, 140], [0, 200, 0, 0]); beam([c[0], c[1] + 1.2, c[2]], [c[0], c[1] + 4.3, c[2]], 0.08, 0.08, [0.1, 0.16, 0.13], 2.5); }
          }
          prev = c;
        }
      }
    }
  }

  // ---- obstacles from the FAA obstacle file: structure by type, lights by AC 70/7460-1 ----
  const obstacleLamps = [];
  if (infra && want.has("infra")) {
    const O = style.obstruction, red = [0.42, 0.08, 0.05], whiteP = [0.7, 0.7, 0.68];
    for (const ob of infra.obstacles ?? []) {
      const p = toW(ob.ll[0], ob.ll[1]), g = groundAt(p[0], p[2]), h = ob.agl, x = p[0], z = p[2], top = [x, g + h, z];
      const type = ob.type.toUpperCase(), painted = ob.marking === "P" || ob.marking === "W";
      const band = (y) => (painted && Math.floor((y - g) / (h / 7)) % 2 === 0 ? red : whiteP);
      if (/BLDG|NAVAID|CTRL TWR|GEN UTIL/.test(type)) { /* the buildings part owns buildings: lights only */ }
      else if (/TANK/.test(type)) {
        mesh.at(x, z, 30000);
        if (h > 22) {      // an elevated water tank: a bowl on a pedestal and legs
          mesh.column(x, z, g, g + h - 9, 1.6, 1.6, 12, [205, 210, 212, 130], K0); mesh.column(x, z, g + h - 9, g + h - 6, 1.6, 7.5, 16, [205, 210, 212, 130], K0); mesh.column(x, z, g + h - 6, g + h - 1, 7.5, 7.5, 16, [205, 210, 212, 130], K0); mesh.column(x, z, g + h - 1, g + h, 7.5, 3.5, 16, [205, 210, 212, 130], K0);
          for (let k = 0; k < 6; k++) { const a = k / 6 * 2 * Math.PI; beam([x + Math.cos(a) * 7, g, z + Math.sin(a) * 7], [x + Math.cos(a) * 6.5, g + h - 6, z + Math.sin(a) * 6.5], 0.3, 0.3, [0.62, 0.65, 0.66], 0.5, 30000); }
        } else { const r = Math.max(5, h * 0.55); mesh.column(x, z, g - 1, g + h - 0.8, r, r, 20, [196, 200, 196, 140], K0); mesh.column(x, z, g + h - 0.8, g + h, r, r * 0.3, 20, [196, 200, 196, 140], K0); }
      } else if (/STACK/.test(type)) { mesh.at(x, z, 30000).column(x, z, g - 1, g + h, Math.max(1.6, h * 0.05), Math.max(1.0, h * 0.03), 14, painted ? [190, 70, 50, 200] : [150, 140, 128, 220], K0); }
      else if (/POLE/.test(type) || h < 25) { beam([x, g, z], top, Math.max(0.2, h * 0.012), 0.12, [0.45, 0.46, 0.46], 2.4, 30000); }
      else {
        // A lattice mast: three legs, braced bay by bay; guyed above 60 m (three anchors, three levels).
        const guyed = h > 60, w0 = guyed ? 1.1 : Math.max(2.5, h * 0.09), w1 = guyed ? 1.1 : 0.7, bays = Math.max(6, Math.round(h / (guyed ? 6 : 4.5)));
        const leg = (k, t) => { const a = k / 3 * 2 * Math.PI + 0.4, w = w0 + (w1 - w0) * t; return [x + Math.cos(a) * w, g + h * t, z + Math.sin(a) * w]; };
        for (let b = 0; b < bays; b++) {
          const t0 = b / bays, t1 = (b + 1) / bays, col = band(g + h * (t0 + t1) / 2);
          for (let k = 0; k < 3; k++) { beam(leg(k, t0), leg(k, t1), 0.09, 0.09, col, 2.5, 30000); beam(leg(k, t0), leg((k + 1) % 3, t1), 0.04, 0.04, col, 2.5, 6000); beam(leg(k, t1), leg((k + 1) % 3, t1), 0.04, 0.04, col, 2.5, 6000); }
        }
        if (guyed) for (let k = 0; k < 3; k++) for (const lv of [0.33, 0.62, 0.92]) { const a = k / 3 * 2 * Math.PI + 0.4 + Math.PI / 3, r = h * 0.62, ax = x + Math.cos(a) * r, az = z + Math.sin(a) * r; beam([ax, groundAt(ax, az), az], [x, g + h * lv, z], 0.014, 0.014, [0.5, 0.5, 0.5], 2.4, 8000); }
      }
      // Lights. R: red (a flashing beacon on top above 45 m, steady lamps below it and on lower structures);
      // D: red by night and medium white strobes by day; M / S / H: white strobes day and night.
      const code = ob.lighting, levels = Math.max(1, Math.ceil(h / O.tiers));
      if (code === "R" || code === "D" || code === "W") {
        if (h > 45) { lamp([x, g + h + 0.5, z], 0, O.redFlash.colour, O.redFlash.cd, [0, 1, 0], -1, 1, -O.redFlash.period, net.hash1(obstacleLamps.length) * 2, 1); for (let l = 1; l <= levels; l++) for (let k = 0; k < 3; k++) { const a = k / 3 * 2 * Math.PI; lamp([x + Math.cos(a) * 1.5, g + h * l / (levels + 1), z + Math.sin(a) * 1.5], 0, O.redSteady.colour, O.redSteady.cd, [0, 1, 0], -1, 1, 0, 0, 1); } }
        else for (let k = 0; k < 2; k++) lamp([x + (k ? 0.6 : -0.6), g + h + 0.4, z], 12, O.redSteady.colour, O.redSteady.cd, [0, 1, 0], -1, 0, 0, 0, 1);
      }
      if (code === "D" || code === "M" || code === "S" || code === "H") {
        const w = code === "H" || code === "S" ? O.whiteHigh : O.whiteMedium;
        obstacleLamps.push({ at: lampData.length, day: w.cdDay, night: code === "D" ? 0 : w.cdNight });
        lamp([x, g + h + 0.8, z], 0, w.colour, w.cdDay, [0, 1, 0], -1, 1, w.period, net.hash1(obstacleLamps.length * 13) * 1.5, 0);
      }
    }
  }

  // ---- GPU ----
  const VF = GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT;
  const bgl0 = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: VF, buffer: {} }] });
  const bglU = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: VF, buffer: {} }] });
  const bglD = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: VF, buffer: {} }, { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: "depth" } }] });
  const g0 = device.createBindGroup({ layout: bgl0, entries: [{ binding: 0, resource: { buffer: ctx.frameBuffer } }] });
  const g0s = ctx.shadowFrames.map((b) => device.createBindGroup({ layout: bgl0, entries: [{ binding: 0, resource: { buffer: b } }] }));
  const gU = device.createBindGroup({ layout: bglU, entries: [{ binding: 0, resource: { buffer: ubuf } }] });
  const vbuf = (label, data) => { const b = device.createBuffer({ label, size: Math.max(16, Math.ceil(data.byteLength / 4) * 4), usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST }); device.queue.writeBuffer(b, 0, data); return b; };
  const ibuf = (data) => { const b = device.createBuffer({ size: Math.max(16, Math.ceil(data.byteLength / 4) * 4), usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST }); device.queue.writeBuffer(b, 0, data); return b; };
  const inst = (n) => ({ arrayStride: n * 16, stepMode: "instance", attributes: Array.from({ length: n }, (_, k) => ({ shaderLocation: k, offset: k * 16, format: "float32x4" })) });
  const depthStencil = { format: "depth32float", depthWriteEnabled: true, depthCompare: "greater" };
  const shadowDepth = { format: "depth32float", depthWriteEnabled: true, depthCompare: "greater", depthBias: -2, depthBiasSlopeScale: -2.0 };
  const unclipped = gpu.features.has("depth-clip-control") ? { unclippedDepth: true } : {};
  const gbTargets = ctx.GB.map((format) => ({ format }));

  const decalMod = await shader(gpu, "road decal", DECAL_WGSL);
  const decalPipe = device.createRenderPipeline({
    label: "road decal", layout: device.createPipelineLayout({ bindGroupLayouts: [bgl0, bglD] }),
    vertex: { module: decalMod, entryPoint: "vs", buffers: [inst(4)] },
    fragment: { module: decalMod, entryPoint: "fs", targets: ctx.GB.slice(0, 3).map((format) => ({ format })) },
    // The box's far faces only (its axes are a left-handed set, so its outward faces wind clockwise).
    primitive: { topology: "triangle-list", cullMode: Q.get("roadcull") ?? "back", frontFace: "ccw" },
  });
  const segBuf = vbuf("road decals", segs.data), boxIndex = ibuf(BOX_INDEX);

  const M = mesh.finish(), solidMod = await shader(gpu, "road solids", SOLID_WGSL);
  const solidBuffers = [{ arrayStride: 40, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }, { shaderLocation: 1, offset: 12, format: "float32x3" }, { shaderLocation: 2, offset: 24, format: "float32x2" }, { shaderLocation: 3, offset: 32, format: "unorm8x4" }, { shaderLocation: 4, offset: 36, format: "unorm8x4" }] }];
  const solidLayout = device.createPipelineLayout({ bindGroupLayouts: [bgl0, bglU] });
  const solidPipe = device.createRenderPipeline({ label: "road solids", layout: solidLayout, vertex: { module: solidMod, entryPoint: "vs", buffers: solidBuffers }, fragment: { module: solidMod, entryPoint: "fs", targets: gbTargets }, primitive: { topology: "triangle-list", cullMode: "none" }, depthStencil });
  const solidShadow = device.createRenderPipeline({ label: "road solids shadow", layout: solidLayout, vertex: { module: solidMod, entryPoint: "vs", buffers: solidBuffers }, primitive: { topology: "triangle-list", cullMode: "none", ...unclipped }, depthStencil: shadowDepth });
  const mv = vbuf("road solids", new Uint8Array(M.vertex)), mi = ibuf(M.index);
  M.vertex = M.index = null;

  const Bm = beams.finish(), beamMod = await shader(gpu, "road beams", BEAM_WGSL);
  const beamLayout = device.createPipelineLayout({ bindGroupLayouts: [bgl0] });
  const beamPipe = device.createRenderPipeline({ label: "road beams", layout: beamLayout, vertex: { module: beamMod, entryPoint: "vs", buffers: [inst(3)] }, fragment: { module: beamMod, entryPoint: "fs", targets: gbTargets }, primitive: { topology: "triangle-strip", cullMode: "none" }, depthStencil });
  const beamShadow = device.createRenderPipeline({ label: "road beams shadow", layout: beamLayout, vertex: { module: beamMod, entryPoint: "vsShadow", buffers: [inst(3)] }, primitive: { topology: "triangle-strip", cullMode: "none", ...unclipped }, depthStencil: shadowDepth });
  const bb = vbuf("road beams", Bm.data);
  segs.data = Bm.data = null;

  // ---- lamps ----
  const lampArr = new Float32Array(lampData);
  let lampHandle = null, lampNight = -1;
  const pushLamps = (night) => {
    if (!shared.lamps || !want.has("lamps")) return;
    const dayNight = night > 0.5 ? 1 : 0;
    if (dayNight === lampNight) return;
    lampNight = dayNight;
    for (const o of obstacleLamps) lampArr[o.at + 7] = dayNight ? o.night : o.day;
    if (lampHandle) lampHandle.update(lampArr); else lampHandle = shared.lamps.add("roads", lampArr);
  };

  // ---- per frame ----
  let targets = null, gD = null, st = null, decalDraws = [], hookRan = false;
  const stats = { ...net.stats, segments: seg.count, beams: beams.count, meshVerts: M.verts, lamps: lampArr.length / 16, streetLamps: lampPosts.length, streetLumens: lampLum, lotLights: lotStats, rails: rails.length, obstacles: infra?.obstacles?.length ?? 0, drawnSegments: 0, drawnBeams: 0 };
  const visible = (c, eye, planes, r = CELL * 0.75) => {
    const dx = c.cx - eye[0], dy = c.cy - eye[1], dz = c.cz - eye[2];
    if (Math.hypot(dx, dz) > c.far + r) return false;
    for (const p of planes) if (p[0] * dx + p[1] * dy + p[2] * dz + p[3] < -r - 60) return false;
    return true;
  };
  function encodeDecals(enc) {
    if (hookRan || !targets || !gD || !st || !want.has("decal")) return;
    hookRan = true; stats.decalPasses = (stats.decalPasses ?? 0) + 1;
    const g = targets.g;
    const pass = enc.beginRenderPass({ label: "road decals", colorAttachments: [g.albedoView, g.normalView, g.matView].map((view) => ({ view, loadOp: "load", storeOp: "store" })) });
    pass.setPipeline(decalPipe); pass.setBindGroup(0, g0); pass.setBindGroup(1, gD);
    pass.setVertexBuffer(0, segBuf); pass.setIndexBuffer(boxIndex, "uint16");
    // Adjacent visible cells can share a draw. Keep the original instance
    // order, including where a major road covers a minor one.
    let first = 0, count = 0;
    for (const c of decalDraws) {
      if (first + count !== c.first) {
        if (count) pass.drawIndexed(36, count, 0, 0, first);
        first = c.first;
        count = 0;
      }
      count += c.count;
    }
    if (count) pass.drawIndexed(36, count, 0, 0, first);
    pass.end();
    encodeLate(enc);
  }
  let inLate = false;
  const late = [];      // (pass, st) => draws into the g-buffer after the decals (life.js: vehicles)
  function drawOwn(pass, s) {
    pass.setBindGroup(0, g0);
    if (M.count) {
      pass.setPipeline(solidPipe); pass.setBindGroup(1, gU); pass.setVertexBuffer(0, mv); pass.setIndexBuffer(mi, "uint32");
      for (const c of M.chunks) if (visible(c, s.eye, s.planes)) pass.drawIndexed(c.count, 1, c.first);
    }
    if (Bm.chunks.length) {
      pass.setPipeline(beamPipe); pass.setVertexBuffer(0, bb);
      let n = 0;
      for (const c of Bm.chunks) if (visible(c, s.eye, s.planes)) { pass.draw(4, c.count, 0, c.first); n += c.count; }
      stats.drawnBeams = n;
    }
  }
  function encodeLate(enc) {
    const g = targets.g;
    inLate = true;
    const pass = enc.beginRenderPass({ label: "roads late g-buffer", colorAttachments: [g.albedoView, g.normalView, g.matView, g.motionView].map((view) => ({ view, loadOp: "load", storeOp: "store" })),
      depthStencilAttachment: { view: g.depthView, depthLoadOp: "load", depthStoreOp: "store" } });
    inLate = false;
    drawOwn(pass, st);
    for (const f of late) { try { f(pass, st); } catch (e) { console.error("roads late draw:", e); late.splice(late.indexOf(f), 1); } }
    pass.end();
  }
  afterGBuffer(device, (desc) => !inLate && !!targets && desc.colorAttachments?.length === 4 && desc.colorAttachments[0]?.view === targets.g.albedoView, encodeDecals);

  shared.roads = { net, style, infra, rails, lineAt, lampPosts, late, g0, bgl0 };
  return {
    stats, net, WGSL,
    setTargets(t) { targets = t; gD = device.createBindGroup({ layout: bglD, entries: [{ binding: 0, resource: { buffer: ubuf } }, { binding: 1, resource: t.g.depthView }] }); },
    update(s) {
      st = s; hookRan = false;
      const env = shared.env;
      SU.set([env.wet, env.puddles, env.night, env.time], 0);
      SU[16 + 7 * 16 + 12] = Number(Q.get("roadslab") ?? 0);
      if (Q.has("roaddbg")) SU[3] = -Number(Q.get("roaddbg"));
      device.queue.writeBuffer(ubuf, 0, SU);
      pushLamps(env.night);
      // Planes are camera-relative (renderer.js): test chunk centres relative to the eye.
      decalDraws = segs.chunks.filter((c) => visible(c, s.eye, s.planes));
      stats.drawnSegments = decalDraws.reduce((a, c) => a + c.count, 0);
    },
    /** For a renderer that has the hook (REQUESTS.md): called between the g-buffer pass and lighting. */
    encodeAfterGBuffer(enc) { encodeDecals(enc); },
    // Without the decal pass (?roads= without "decal") the geometry still has to be drawn somewhere.
    drawGBuffer(pass, s) { if (!want.has("decal")) { drawOwn(pass, s); for (const f of late) f(pass, s); } },
    drawShadow(pass, k, cascade, s) {
      const near = (c, r) => Math.hypot(c.cx - cascade.centre[0], c.cz - cascade.centre[2]) < cascade.r + r + 300;
      pass.setBindGroup(0, g0s[k]);
      if (M.count) {
        pass.setPipeline(solidShadow); pass.setBindGroup(1, gU); pass.setVertexBuffer(0, mv); pass.setIndexBuffer(mi, "uint32");
        for (const c of M.chunks) if (near(c, CELL)) pass.drawIndexed(c.count, 1, c.first);
      }
      if (Bm.chunks.length && cascade.texel < 0.6) {
        pass.setPipeline(beamShadow); pass.setVertexBuffer(0, bb);
        for (const c of Bm.chunks) if (near(c, CELL)) pass.draw(4, c.count, 0, c.first);
      }
    },
  };
}
