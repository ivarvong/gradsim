// The cockpit for the pilot's eye: a panel with depth, glareshield, consoles and the instruments rendered INTO it.
// The instrument faces are the same drawing code as the 2D panel (panel.js createInstrumentAtlas), drawn into an
// atlas texture whose cells are redrawn and uploaded only when their quantised value changes; each instrument is a
// textured disc (or rectangle) recessed in the panel behind a raised bezel ring and a cover glass. Lit by the cockpit's
// light (the sky through the canopy and the Sun's patches, CHOSEN fractions below), readable by day; at night by a dim
// flood (CHOSEN: warm white in the Cessna, red in the SR-71, about 0.8 lux on the faces; ILLUSTRATIVE).
//
// Geometry is in the airframe's body axes (x forward, y right, z down, metres from the centre of gravity) and drawn
// with the airframe's own cockpit projection (5 cm near plane, depth squeezed in front of the world).
import { program } from "../render.js";
import { COMMON_GLSL, FRAME_GLSL } from "../gfx/shading.js";
import { PBR_GLSL } from "../gfx/model.js";
import { CABIN_GLSL } from "../gfx/cabin.js";
import { createInstrumentAtlas } from "../panel.js";
import { C172_PANEL, PANEL_AXES, panelX } from "./panel-layout.js";
import { NAV_FACE } from "../nav.js";
import * as SR71FACES from "./sr71.js";

const VS = `#version 300 es
in vec3 a_pos; in vec3 a_normal; in vec2 a_uv; in float a_mat;
${FRAME_GLSL}
uniform mat4 u_model; uniform mat4 u_vp;
uniform vec4 u_ctrl;   // pitch, roll (-1..1), throttle, mixture (0..1)
uniform vec4 u_ctrl2;  // trim (-1..1), flaps (0..1 across the four detents), fuel selector (0..3)
uniform vec4 u_yoke;   // pivot x, pivot z, left y, right y (panel-layout.js CONTROLS)
out vec3 v_pos; out vec3 v_normal; out vec2 v_uv; out float v_mat; out vec3 v_body;
// The mesh is built at rest. Material ids 4 and 6..10 are the Cessna's controls (addC172Cabin).
void pose(inout vec3 p, inout vec3 nr) {
  int part = int(a_mat + 0.5);
  if (part == 4) {
    vec3 piv = vec3(u_yoke.x, p.y < 0.0 ? u_yoke.z : u_yoke.w, u_yoke.y);
    vec3 q = p - piv;
    float ap = -u_ctrl.x * 0.18, cp = cos(ap), sp = sin(ap);
    q.xz = mat2(cp, -sp, sp, cp) * q.xz;
    nr.xz = mat2(cp, -sp, sp, cp) * nr.xz;
    float ar = u_ctrl.y * 0.45, cr = cos(ar), sr = sin(ar);
    q.yz = mat2(cr, sr, -sr, cr) * q.yz;
    nr.yz = mat2(cr, sr, -sr, cr) * nr.yz;
    p = piv + q;
  } else if (part == 6 || part == 7) {
    float lever = part == 6 ? u_ctrl.z : u_ctrl.w;
    p.z -= (lever - 0.5) * 0.020;
  } else if (part == 8) {
    vec2 c = vec2(-0.28, 0.07);
    vec2 q = p.yz - c; float a = u_ctrl2.x * 0.9, ca = cos(a), sa = sin(a);
    p.yz = c + mat2(ca, -sa, sa, ca) * q;
  } else if (part == 9) {
    vec3 base = vec3(u_yoke.x, 0.16, 0.082);
    vec3 q = p - base; float a = u_ctrl2.y * 0.55, ca = cos(a), sa = sin(a);
    q.xz = mat2(ca, sa, -sa, ca) * q.xz;
    p = base + q;
  } else if (part == 10) {
    vec2 c = vec2(-0.30, 0.10);
    vec2 q = p.yz - c; float a = u_ctrl2.z * 0.40, ca = cos(a), sa = sin(a);
    p.yz = c + mat2(ca, -sa, sa, ca) * q;
  }
}
void main() {
  vec3 p = a_pos, nr = a_normal;
  pose(p, nr);
  v_body = p; v_pos = (u_model * vec4(p, 1.0)).xyz; v_normal = mat3(u_model) * nr; v_uv = a_uv; v_mat = a_mat;
  gl_Position = u_vp * vec4(v_pos, 1.0);
}`;
const FS = `#version 300 es
precision highp float;
in vec3 v_pos; in vec3 v_normal; in vec2 v_uv; in float v_mat; in vec3 v_body;
${COMMON_GLSL}
${PBR_GLSL}
${CABIN_GLSL}
uniform sampler2D u_atlas;
uniform vec4 u_flood;        // night flood colour (rgb) x illuminance (lux) on the panel; w: 1 to draw only cover glass
uniform vec4 u_cabin;        // share of the sky's light reaching the panel, of the Sun's beam, panel albedo, crinkle on
out vec4 o;
void main() {
  vec3 n = normalize(v_normal);
  if (!gl_FrontFacing) n = -n;
  vec3 V = normalize(eyeT.xyz - v_pos);
  int mat = int(v_mat + 0.5);
  if ((u_flood.w > 0.5) != (mat == 3)) discard;      // pass 1: everything but the cover glass; pass 2: the glass only
  if (mat == 3) {
    // Cover glass: the sky reflected by Fresnel (n = 1.5), and the Sun as a glint when the glass mirrors it.
    vec3 R = reflect(-V, n);
    float F = 0.04 + 0.96 * pow(1.0 - max(dot(n, V), 0.0), 5.0);
    float glint = pow(max(dot(normalize(R), sunDir.xyz), 0.0), 56.0);
    vec3 L = pbrEnvironment(R, 0.05) * F * 0.65 + sunE.rgb * exposure() * glint * F * 2.2;
    o = vec4(min(L, vec3(60000.0)), 0.0);
    return;
  }
  vec3 albedo; float rough = 0.85, metal = 0.0;
  float wear = cabinWear(v_body);
  if (mat == 1) {
    // An instrument face from the atlas (sRGB texture: linear albedo), round faces cut at the cell's circle.
    vec4 t = texture(u_atlas, v_uv);
    albedo = t.rgb * 0.92;
    rough = 0.55;
  } else if (mat == 2) { albedo = vec3(0.045, 0.046, 0.048); rough = 0.30; metal = 0.82; }   // bezel: satin metal
  else if (mat == 4) { albedo = vec3(0.055, 0.052, 0.048); rough = 0.42; }                             // yoke, worn plastic
  else if (mat == 5) { albedo = vec3(0.05, 0.048, 0.045); rough = 0.95; }
  else if (mat == 6) { albedo = vec3(0.02, 0.02, 0.022); rough = 0.40; }                               // throttle
  else if (mat == 7) { albedo = vec3(0.40, 0.045, 0.038); rough = 0.46; }                              // mixture, red
  else if (mat == 8 || mat == 9 || mat == 10) { albedo = vec3(0.028, 0.028, 0.03); rough = 0.48; }    // trim, flaps, fuel
  else if (mat == 11) {                                                                                // glareshield leather, a pebbled grain
    float grain = simHash(v_body.xy * vec2(86.0, 64.0));
    float pore = simHash(v_body.yx * vec2(31.0, 27.0) + 4.0);
    albedo = vec3(0.085, 0.030, 0.020) * (0.55 + 0.9 * pore) * (0.82 + 0.36 * grain);
    rough = 0.78;
  } else if (mat == 12) { albedo = vec3(0.58, 0.56, 0.52); rough = 0.30; metal = 0.9; }                // screws, switch bats
  else if (mat == 13) { albedo = vec3(0.010, 0.011, 0.013); rough = 0.7; }                             // radio well
  else {
    // Panel paint: powder-coat crinkle from the mipmapped detail texture, worn by scratches and scuffs.
    float g = texture(u_detail, v_body.yz / 0.41 + v_body.x * 0.37).r - 0.5, g2 = texture(u_detail, v_body.yz / 12.3).g - 0.5;
    float grit = simHash(floor(v_body.yz * 36.0));
    albedo = vec3(u_cabin.z) * 1.15 * (1.0 + (0.28 * g + 0.16 * g2) * u_cabin.w) * (0.86 + 0.28 * grit);
    albedo *= 1.0 - 0.32 * wear;
    rough = mix(0.82, 0.46, wear);
  }
  float ao = clamp(1.0 - length(fwidth(n)) * 4.5, 0.62, 1.0);
  // The fill is sky through the glazing. The Sun is a separate beam, and only where the glazing lets it through.
  vec2 vis = terrainShadow(v_pos);
  float win = cabinSun(v_body);
  vec3 E = irradiance(n, v_pos, vec2(0.0, vis.y * 0.25), u_cabin.x);
  { vec3 ill = sunE.rgb * max(sunDir.y, 0.0) + moonE.rgb * max(moonDir.y, 0.0) + skyE.rgb; E = dot(E, vec3(0.2126, 0.7152, 0.0722)) * ill / max(dot(ill, vec3(0.2126, 0.7152, 0.0722)), 1e-9); }
  E += u_flood.rgb;
  Surface s = Surface(albedo, metal, rough, 0.0, 0.0, ao, vec3(0.0));
  vec3 L = albedo / M_PI * E * exposure() * ao;
  vec3 sun = sunE.rgb * win * vis.x * cloudShadow(v_pos, sunDir.xyz);
  vec3 bn = normalize(transpose(mat3(u_model)) * n);
  float nl = dot(n, sunDir.xyz);
  // Faces look back at the pilot. Brighter toward the glareshield, so the sun reads as coming from the windscreen.
  float height = smoothstep(0.16, -0.12, v_body.z);
  float toward = clamp(0.16 + 0.28 * height * max(-bn.x, 0.0) + 0.7 * max(-bn.z, 0.0), 0.0, 1.0);
  L += albedo / M_PI * sun * toward * exposure();
  if (nl > 0.0) L += pbrLight(s, n, V, sunDir.xyz, sun) * exposure();
  // The glareshield brow and the door posts throw a soft shadow down the panel. No shadow map: one smoothstep.
  float brow = smoothstep(-0.03, 0.14, v_body.z + 0.12);
  float post = smoothstep(0.30, 0.48, abs(v_body.y));
  if (mat == 0 || mat == 2 || mat == 13) L *= mix(0.62, 1.0, brow) * mix(1.0, 0.84, post);
  // Instrument faces. The flood is a fraction of a lux, which daylight swamps; at night it is the backlight.
  if (mat == 1) L += albedo * u_flood.rgb * exposure() * 5.5;
  o = finish(L, 1.0);
}`;

/** Interleave [x y z, nx ny nz, u v, material] (9 floats). */
function geometry() {
  const v = [], idx = [];
  const add = (p, n, uv, m) => { v.push(p[0], p[1], p[2], n[0], n[1], n[2], uv[0], uv[1], m); return v.length / 9 - 1; };
  return {
    v, idx, add,
    quad(a, b, c, d, n, m, uvs = [[0, 0], [1, 0], [1, 1], [0, 1]]) { const i = [a, b, c, d].map((p, k) => add(p, n, uvs[k], m)); idx.push(i[0], i[1], i[2], i[0], i[2], i[3]); },
    fan(centre, ring, n, m) { const c = add(centre, n, [0, 0], m), f = v.length / 9; ring.forEach((p) => add(p, n, [0, 0], m)); for (let k = 0; k < ring.length; k++) idx.push(c, f + k, f + (k + 1) % ring.length); },
    strip(ringA, ringB, m) {
      // A band between two rings, normals from the ring's own geometry (outward from their common axis).
      const f = v.length / 9, N = ringA.length;
      const cen = ringA.reduce((s, p) => s.map((x, i) => x + p[i] / N), [0, 0, 0]);
      for (const r of [ringA, ringB]) for (const p of r) { const d = p.map((x, i) => x - cen[i]), l = Math.hypot(...d) || 1; add(p, d.map((x) => x / l), [0, 0], m); }
      for (let k = 0; k < N; k++) { const a = f + k, b = f + (k + 1) % N; idx.push(a, b, a + N, b, b + N, a + N); }
    },
  };
}
const sub = (a, b) => a.map((x, i) => x - b[i]), addv = (a, b) => a.map((x, i) => x + b[i]), mul = (a, k) => a.map((x) => x * k);
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => { const l = Math.hypot(...a) || 1; return a.map((x) => x / l); };

/**
 * An instrument on a panel: centre `c`, panel axes `u` (right), `w` (down) and normal `n` (towards the pilot), diameter
 * `d` (m), the atlas cell { x, y, size } of `atlasSize`; `shape` "round" or [width, height] (m) for rectangular ones.
 * Adds the face 2 mm proud of the panel at `c`, a bezel ring whose lip stands 12 mm out (so the face sits recessed
 * behind it) and the cover glass under the lip. `well` (m) sinks the face into the panel instead, with the lip
 * 3 mm proud: the Cessna's panel has holes, so the face stays visible at the bottom of the well. Pure geometry.
 */
export function addInstrument(g, { c, u, w, n, d, cell, atlasSize, shape = "round", well = 0, segments = 24 }) {
  const faceLift = well > 0 ? -well : 0.002, lipLift = well > 0 ? 0.003 : 0.012, glassLift = well > 0 ? 0.001 : 0.009;
  const back = mul(n, faceLift), r = d / 2;
  const uv = (x, y) => [(cell.x + (x * 0.5 + 0.5) * cell.size) / atlasSize[0], (cell.y + (y * 0.5 + 0.5) * cell.size) / atlasSize[1]];
  if (shape === "round") {
    const K = segments, ring = [], rim = [], top = [], uvs = [];
    const lipR = well > 0 ? 1.16 : 1.04, rimR = well > 0 ? 1.20 : 1.12, rimLift = well > 0 ? 0.002 : 0;
    for (let k = 0; k < K; k++) {
      const a = 2 * Math.PI * k / K, ca = Math.cos(a), sa = Math.sin(a);
      ring.push(addv(addv(c, back), addv(mul(u, ca * r), mul(w, sa * r)))); uvs.push(uv(ca, sa));
      rim.push(addv(addv(c, mul(n, rimLift)), addv(mul(u, ca * r * rimR), mul(w, sa * r * rimR))));
      top.push(addv(addv(c, mul(n, lipLift)), addv(mul(u, ca * r * lipR), mul(w, sa * r * lipR))));
    }
    // Face: a fan with the atlas's UVs.
    const ci = g.add(addv(c, back), n, uv(0, 0), 1), f0 = g.v.length / 9;
    ring.forEach((p, k) => g.add(p, n, uvs[k], 1));
    for (let k = 0; k < K; k++) g.idx.push(ci, f0 + k, f0 + (k + 1) % K);
    // Bezel: from the face's edge up to the lip, then out and down to the panel.
    g.strip(ring, top, 2); g.strip(top, rim, 2);
    // Glass, flush with the lip.
    g.fan(addv(c, mul(n, glassLift)), top.map((p) => addv(p, mul(n, -0.002))), n, 3);
  } else {
    const [W, H] = shape, P = (x, y, lift) => addv(addv(c, mul(n, lift)), addv(mul(u, x * W / 2), mul(w, y * H / 2)));
    const s = Math.max(W, H);
    const uvq = (x, y) => uv(x * W / s, y * H / s);
    g.quad(P(-1, -1, faceLift), P(1, -1, faceLift), P(1, 1, faceLift), P(-1, 1, faceLift), n, 1, [uvq(-1, -1), uvq(1, -1), uvq(1, 1), uvq(-1, 1)]);
    const fr = [P(-1.08, -1.08, lipLift), P(1.08, -1.08, lipLift), P(1.08, 1.08, lipLift), P(-1.08, 1.08, lipLift)];
    const inner = [P(-1, -1, faceLift), P(1, -1, faceLift), P(1, 1, faceLift), P(-1, 1, faceLift)];
    for (let k = 0; k < 4; k++) g.quad(inner[k], inner[(k + 1) % 4], fr[(k + 1) % 4], fr[k], n, 2);
    g.quad(P(-1, -1, glassLift), P(1, -1, glassLift), P(1, 1, glassLift), P(-1, 1, glassLift), n, 3);
  }
}

/** Shelf-pack square cells (largest first) into an atlas `width` wide; returns { cells, size: [w, h] } (h a power of 2). */
export function packAtlas(items, width = 1024) {
  const sorted = [...items].sort((a, b) => b.size - a.size);
  let x = 0, y = 0, rowH = 0;
  const cells = {};
  for (const it of sorted) {
    if (x + it.size > width) { x = 0; y += rowH; rowH = 0; }
    cells[it.id] = { x, y, size: it.size }; x += it.size; rowH = Math.max(rowH, it.size);
  }
  let h = 1; while (h < y + rowH) h *= 2;
  return { cells, size: [width, h] };
}

// A placard for the empty avionics well. Drawn once (its key never changes). The radio work replaces the well, not this.
const PLACARDS = {
  FACES: {
    placardNav(c, r) {
      c.fillStyle = "#141618"; c.fillRect(-r, -r, r * 2, r * 2);
      c.fillStyle = "#e4e0d6"; c.font = `600 ${Math.round(r * 0.32)}px sans-serif`; c.textAlign = "center"; c.textBaseline = "middle";
      c.fillText("NAV / COM", 0, -r * 0.12);
      c.fillStyle = "#8e949b"; c.font = `500 ${Math.round(r * 0.18)}px sans-serif`;
      c.fillText("SLOT", 0, r * 0.32);
    },
  },
  LIVE: {},
  KEYS: { placardNav: () => 0 },
};

/** A square tube between two points, material `m`. Axis-aligned rings, so a post or a header reads as a frame. */
function tubeAlong(g, a, b, rx, ry, m, kN = 6) {
  const d = sub(b, a);
  const axis = Math.abs(d[0]) >= Math.abs(d[1]) && Math.abs(d[0]) >= Math.abs(d[2]) ? 0 : Math.abs(d[1]) >= Math.abs(d[2]) ? 1 : 2;
  const ring = (p) => Array.from({ length: kN }, (_, k) => {
    const t = 2 * Math.PI * k / kN, c = Math.cos(t), s = Math.sin(t), o = [0, 0, 0];
    if (axis === 0) { o[1] = c * rx; o[2] = s * ry; }
    else if (axis === 1) { o[0] = c * rx; o[2] = s * ry; }
    else { o[0] = c * rx; o[1] = s * ry; }
    return addv(p, o);
  });
  g.strip(ring(a), ring(b), m);
}

/** The Cessna's cabin around the instruments: panel skin with holes, leather glareshield, windshield frame,
 *  door posts, the radio well, switches and the controls. Same mesh as the instruments, so no extra draw. */
function addC172Cabin(g, atlas) {
  const { n } = PANEL_AXES;
  const holes = [
    ...Object.values(C172_PANEL.instruments),
    { y: C172_PANEL.trim.y, z: C172_PANEL.trim.z, d: 0.09 },
  ];
  const rad = C172_PANEL.radios;
  // How far the painted collar around a hole reaches. Coarse cells that touch the hole are dropped; the collar
  // is wide enough to cover the dropped cell, and each collar yields to a nearer instrument (no shared crack).
  const collar = (h) => h.d / 2 * 1.12 + 0.055;
  const inHole = (y, z) => holes.some((h) => (y - h.y) ** 2 + (z - h.z) ** 2 < (h.d / 2 * 1.12) ** 2);
  const inRadio = (y, z) => y > rad.y0 - 0.006 && y < rad.y1 + 0.006 && z > rad.z0 - 0.006 && z < rad.z1 + 0.006;
  // Panel skin, in front of the airframe's faceted panel. A cell is dropped when it meets a well.
  const y0 = -0.50, y1 = 0.50, z0 = -0.14, z1 = 0.26, NY = 14, NZ = 8;
  for (let iz = 0; iz < NZ; iz++) for (let iy = 0; iy < NY; iy++) {
    const za = z0 + (z1 - z0) * iz / NZ, zb = z0 + (z1 - z0) * (iz + 1) / NZ;
    const ya = y0 + (y1 - y0) * iy / NY, yb = y0 + (y1 - y0) * (iy + 1) / NY;
    const corners = [[ya, za], [yb, za], [ya, zb], [yb, zb]];
    if (corners.some(([y, z]) => inHole(y, z) || inRadio(y, z))) continue;
    const p = (y, z) => [panelX(z), y, z];
    g.quad(p(ya, za), p(yb, za), p(yb, zb), p(ya, zb), n, 0);
  }
  // Exact collars so the coarse hole does not show the airframe. Overlap goes to the nearer instrument.
  holes.forEach((h, index) => {
    const r0 = h.d / 2 * 1.10, r1 = collar(h), N = 12, lift = 0.0015;
    const x = panelX(h.z) - lift;
    for (let k = 0; k < N; k++) {
      const a0 = 2 * Math.PI * k / N, a1 = a0 + 2 * Math.PI / N, mid = (a0 + a1) / 2;
      const my = h.y + Math.cos(mid) * (r0 + r1) * 0.5, mz = h.z + Math.sin(mid) * (r0 + r1) * 0.5;
      const mine = (my - h.y) ** 2 + (mz - h.z) ** 2;
      if (holes.some((o, j) => j !== index && (my - o.y) ** 2 + (mz - o.z) ** 2 < mine)) continue;
      const at = (a, r) => [x, h.y + Math.cos(a) * r, h.z + Math.sin(a) * r];
      const e = 0.02;
      g.quad(at(a0 - e, r0), at(a1 + e, r0), at(a1 + e, r1), at(a0 - e, r1), n, 0);
    }
  });
  // Screws, four around each round instrument, just outside the bezel.
  for (const h of holes) {
    for (const a of [Math.PI / 4, 3 * Math.PI / 4, 5 * Math.PI / 4, 7 * Math.PI / 4]) {
      const y = h.y + Math.cos(a) * h.d * 0.68, z = h.z + Math.sin(a) * h.d * 0.68;
      const c = [panelX(z) - 0.001, y, z], s = 0.004;
      g.quad(addv(c, [-0.0005, -s, -s]), addv(c, [-0.0005, s, -s]), addv(c, [-0.0005, s, s]), addv(c, [-0.0005, -s, s]), n, 12);
    }
  }
  // Leather glareshield. Well clear of the airframe's shelf (that shelf is five facets; this one is the surface
  // the pilot sees) and fine enough that the curve does not read as plywood.
  const GX = 10, GY = 12;
  const zf = (x, y) => -0.13 + (x - 0.62) * 0.02 + y * y * 0.10 - 0.014;
  for (let i = 0; i < GX; i++) for (let j = 0; j < GY; j++) {
    const xa = 0.60 + i * (0.42 / GX), xb = xa + 0.42 / GX, ya = -0.52 + j * (1.04 / GY), yb = ya + 1.04 / GY;
    const p = (x, y) => [x - 0.022, y, zf(x, y)];
    const ym = (ya + yb) / 2;
    g.quad(p(xa, ya), p(xb, ya), p(xb, yb), p(xa, yb), norm([0.02, 2 * ym * 0.10, -1]), 11);
  }
  // One padded roll along the lip. The grain is in the shader, so the roll does not need a dense tube.
  tubeAlong(g, [0.575, -0.46, zf(0.60, 0) + 0.01], [0.575, 0.46, zf(0.60, 0) + 0.01], 0.012, 0.016, 11, 5);
  // Windshield bow and the two door posts. Thin, so the world fraction stays above the cockpit check's 0.4.
  tubeAlong(g, [0.78, -0.46, -0.20], [0.98, -0.46, -0.46], 0.012, 0.016, 5, 4);
  tubeAlong(g, [0.78, 0.46, -0.20], [0.98, 0.46, -0.46], 0.012, 0.016, 5, 4);
  tubeAlong(g, [0.98, -0.46, -0.46], [0.98, 0.46, -0.46], 0.014, 0.012, 5, 4);
  // Overhead, a dark liner. It sits above the rested view; looking up finds it.
  g.quad([0.15, -0.42, -0.58], [0.95, -0.42, -0.50], [0.95, 0.42, -0.50], [0.15, 0.42, -0.58], [0, 0, 1], 5);
  // Seat bolsters at the lower corners, leather.
  for (const s of [-1, 1]) {
    const y = s * 0.34;
    g.quad([0.25, y, 0.16], [0.55, y, 0.10], [0.55, y + s * 0.10, 0.22], [0.25, y + s * 0.10, 0.28], [0, -s, -0.4], 11);
  }
  // Radio well: a recess and three blank faces. panel-layout.js documents the slot.
  const xw = (z) => panelX(z) + rad.recess;
  const rw = (y, z, into = 0) => [xw(z) + into, y, z];
  g.quad(rw(rad.y0, rad.z0), rw(rad.y1, rad.z0), rw(rad.y1, rad.z1), rw(rad.y0, rad.z1), n, 13);
  g.quad(rw(rad.y0, rad.z0, -rad.recess), rw(rad.y1, rad.z0, -rad.recess), rw(rad.y1, rad.z0), rw(rad.y0, rad.z0), [0, 0, -1], 13);
  g.quad(rw(rad.y0, rad.z1), rw(rad.y1, rad.z1), rw(rad.y1, rad.z1, -rad.recess), rw(rad.y0, rad.z1, -rad.recess), [0, 0, 1], 13);
  g.quad(rw(rad.y0, rad.z0, -rad.recess), rw(rad.y0, rad.z1, -rad.recess), rw(rad.y0, rad.z1), rw(rad.y0, rad.z0), [0, -1, 0], 13);
  g.quad(rw(rad.y1, rad.z1, -rad.recess), rw(rad.y1, rad.z0, -rad.recess), rw(rad.y1, rad.z0), rw(rad.y1, rad.z1), [0, 1, 0], 13);
  // A flat collar around the well. Coarse cells that touch the well are dropped whole, so this reaches past them.
  {
    const x = panelX((rad.z0 + rad.z1) / 2) - 0.0015, m = 0.048;
    const P = (y, z) => [x, y, z];
    g.quad(P(rad.y0 - m, rad.z0 - m), P(rad.y1 + m, rad.z0 - m), P(rad.y1 + m, rad.z0), P(rad.y0 - m, rad.z0), n, 0);
    g.quad(P(rad.y0 - m, rad.z1), P(rad.y1 + m, rad.z1), P(rad.y1 + m, rad.z1 + m), P(rad.y0 - m, rad.z1 + m), n, 0);
    g.quad(P(rad.y0 - m, rad.z0), P(rad.y0, rad.z0), P(rad.y0, rad.z1), P(rad.y0 - m, rad.z1), n, 0);
    g.quad(P(rad.y1, rad.z0), P(rad.y1 + m, rad.z0), P(rad.y1 + m, rad.z1), P(rad.y1, rad.z1), n, 0);
  }
  // The nav radio and its CDI, filling the well and nothing outside it (panel-layout.js RADIOS).
  const S = atlas.size;
  const nav = atlas.cells.nav;
  const nuv = (x, y) => [(nav.x + x * nav.size) / S[0], (nav.y + y * nav.size) / S[1]];
  g.quad(rw(rad.y0 + 0.004, rad.z0 + 0.004, -0.001), rw(rad.y1 - 0.004, rad.z0 + 0.004, -0.001),
    rw(rad.y1 - 0.004, rad.z1 - 0.004, -0.001), rw(rad.y0 + 0.004, rad.z1 - 0.004, -0.001), n, 1,
    [nuv(0, 0), nuv(1, 0), nuv(1, 1), nuv(0, 1)]);
  const cell = atlas.cells.placardNav;
  const uv = (x, y) => [(cell.x + x * cell.size) / S[0], (cell.y + y * cell.size) / S[1]];
  const pz = rad.z0 - 0.012;
  g.quad(rw(rad.y0, pz, -0.001), rw(rad.y1, pz, -0.001), rw(rad.y1, pz + 0.02, -0.001), rw(rad.y0, pz + 0.02, -0.001), n, 1,
    [uv(0, 0), uv(1, 0), uv(1, 1), uv(0, 1)]);
  // Switches: a pedestal and a bat, some up and some down.
  for (const s of C172_PANEL.switches) {
    const c = [panelX(s.z) - 0.006, s.y, s.z];
    g.quad(addv(c, [0, -0.012, -0.008]), addv(c, [0, 0.012, -0.008]), addv(c, [0, 0.012, 0.008]), addv(c, [0, -0.012, 0.008]), n, 5);
    const tip = s.up ? -0.014 : 0.014;
    g.quad(addv(c, [-0.006, -0.003, 0]), addv(c, [-0.006, 0.003, 0]), addv(c, [-0.001, 0.003, tip]), addv(c, [-0.001, -0.003, tip]), n, 12);
  }
  // Yokes (material 4, posed in the vertex shader). A column out of the panel and a ram's horn.
  for (const side of [C172_PANEL.controls.yokeL, C172_PANEL.controls.yokeR]) {
    const pivot = [panelX(side.z), side.y, side.z];
    const hub = [pivot[0] - 0.20, side.y, side.z + 0.01];
    tubeAlong(g, pivot, hub, 0.014, 0.014, 4, 5);
    const sign = Math.sign(side.y);
    const grip = [];
    for (let k = 0; k <= 5; k++) {
      const a = Math.PI * k / 5;
      // A ram's horn: inboard tip, down through the grip, outboard tip. Stays below the six-pack.
      grip.push([hub[0] - 0.012, side.y - sign * (-0.015 + Math.cos(a) * 0.05), hub[2] + Math.sin(a) * 0.016]);
    }
    for (let k = 0; k < 5; k++) tubeAlong(g, grip[k], grip[k + 1], 0.016, 0.013, 4, 4);
  }
  // Throttle and mixture: short levers (materials 6 and 7) on a pedestal.
  const ped = [panelX(0.11), 0.01, 0.10];
  g.quad(addv(ped, [0.002, -0.04, 0]), addv(ped, [0.002, 0.05, 0]), addv(ped, [0.002, 0.05, 0.03]), addv(ped, [0.002, -0.04, 0.03]), n, 5);
  const lever = (y, mat) => {
    const b = [panelX(0.105) - 0.008, y, 0.105];
    g.quad(addv(b, [0, -0.006, -0.004]), addv(b, [0, 0.006, -0.004]), addv(b, [0, 0.006, 0.016]), addv(b, [0, -0.006, 0.016]), n, mat);
    g.quad(addv(b, [-0.008, -0.008, -0.006]), addv(b, [-0.008, 0.008, -0.006]), addv(b, [-0.008, 0.008, 0.002]), addv(b, [-0.008, -0.008, 0.002]), n, mat);
  };
  lever(C172_PANEL.controls.throttle.y, 6);
  lever(C172_PANEL.controls.mixture.y, 7);
  // Trim wheel (8): a disc the shader rolls about its centre.
  const tw = C172_PANEL.controls.trim, tc = [panelX(tw.z) - 0.007, tw.y, tw.z];
  const ring = Array.from({ length: 10 }, (_, k) => {
    const a = 2 * Math.PI * k / 10;
    return [tc[0] - 0.002, tc[1] + Math.cos(a) * 0.018, tc[2] + Math.sin(a) * 0.018];
  });
  g.fan(tc, ring, n, 8);
  // Flap lever (9), a bat standing up from a gate.
  const fl = C172_PANEL.controls.flaps, fc = [panelX(fl.z) - 0.007, fl.y, fl.z];
  g.quad(addv(fc, [0, -0.016, 0.004]), addv(fc, [0, 0.016, 0.004]), addv(fc, [0, 0.016, 0.012]), addv(fc, [0, -0.016, 0.012]), n, 5);
  g.quad(addv(fc, [-0.006, -0.004, -0.02]), addv(fc, [-0.006, 0.004, -0.02]), addv(fc, [-0.001, 0.004, 0.004]), addv(fc, [-0.001, -0.004, 0.004]), n, 9);
  // Fuel selector (10): a pointer on a disc.
  const fu = C172_PANEL.controls.fuel, fuc = [panelX(fu.z) - 0.007, fu.y, fu.z];
  g.fan(fuc, Array.from({ length: 8 }, (_, k) => {
    const a = 2 * Math.PI * k / 8;
    return [fuc[0], fuc[1] + Math.cos(a) * 0.014, fuc[2] + Math.sin(a) * 0.014];
  }), n, 5);
  g.quad(addv(fuc, [-0.003, -0.003, 0]), addv(fuc, [-0.003, 0.003, 0]), addv(fuc, [-0.003, 0.003, -0.016]), addv(fuc, [-0.003, -0.003, -0.016]), n, 10);
}

/** The Cessna 172P's cockpit (APPROXIMATE): the six flight instruments and tachometer in front of the eye on the
 * airframe's panel face (layers/aircraft.js: x 0.60-0.62, the glareshield's sill 1.0 m ahead), trim beside them.
 * The core's eye is on the centreline (c172.rs), so the six-pack is centred on it, not 0.28 m left as in the aircraft.
 * Slots and the controls that move are web/aircraft/panel-layout.js. */
export function c172Cockpit() {
  const ids = [["airspeed", 256], ["attitude", 256], ["altimeter", 256], ["turn", 256], ["heading", 256], ["vsi", 256], ["tach", 128], ["trim", 128], ["placardNav", 128], ["nav", 256]];
  const atlas = packAtlas(ids.map(([id, size]) => ({ id, size })), 1024);
  const g = geometry();
  const { n, u, w } = PANEL_AXES;
  for (const [id, h] of Object.entries(C172_PANEL.instruments)) {
    addInstrument(g, { c: [panelX(h.z), h.y, h.z], u, w, n, d: h.d, cell: atlas.cells[id], atlasSize: atlas.size, well: 0.007, segments: 16 });
  }
  const t = C172_PANEL.trim;
  addInstrument(g, { c: [panelX(t.z), t.y, t.z], u, w, n, d: 0.08, cell: atlas.cells.trim, atlasSize: atlas.size, shape: [t.w, t.h], well: 0.007 });
  addC172Cabin(g, atlas);
  return { id: "c172", atlas, cells: ids.map(([id]) => ({ id, ...atlas.cells[id] })), geometry: g, flood: [1.0, 0.82, 0.6], cabin: [0.35, 0.3, 0.11, 1], sets: [PLACARDS, NAV_FACE] };
}

/** The SR-71's forward cockpit: the centre instrument panel after Figure 1-12, scaled 0.6 mm per pixel of the scan
 * (1,160 px wide: 0.70 m), 0.72 m ahead of the eye with its top 0.16 m below it, leaning back 15 degrees (APPROXIMATE);
 * glareshield coaming over it; the right side panel (Figure 1-13) with the fuel quantity and centre-of-gravity
 * indicators; consoles either side. `eye`: the pilot's eye in body axes (bake/aircraft.py header). */
export function sr71Cockpit(eye) {
  const P = SR71FACES.SR71_PANEL;
  const atlas = packAtlas(P.map(([id, , , , size]) => ({ id, size })), 1024);
  const g = geometry();
  const tilt = 15 * Math.PI / 180, S = 0.0006;
  const fwd = [1, 0, 0], down = [0, 0, 1], right = [0, 1, 0];
  const wv = norm(addv(mul(down, Math.cos(tilt)), mul(fwd, -Math.sin(tilt))));       // down the panel
  const nrm = norm(cross(wv, right));                                                  // towards the pilot
  const origin = addv(eye, addv(mul(fwd, 0.72), mul(down, 0.16)));
  const at = (fx, fy, lift = 0) => addv(addv(origin, addv(mul(right, (fx - 750) * S), mul(wv, (fy - 330) * S))), mul(nrm, lift));
  // Panel outline (scan pixels), its face and a 4 cm return behind its edge.
  const outline = [[165, 1305], [165, 660], [300, 600], [440, 590], [440, 480], [560, 330], [860, 330], [1040, 560], [1330, 600], [1330, 1305]];
  g.fan(at(750, 900), outline.map(([x, y]) => at(x, y)), nrm, 0);
  for (let k = 0; k < outline.length; k++) {
    const a = outline[k], b = outline[(k + 1) % outline.length];
    g.quad(at(...a), at(...b), addv(at(...b), mul(nrm, -0.04)), addv(at(...a), mul(nrm, -0.04)), norm(cross(sub(at(...b), at(...a)), nrm)), 0);
  }
  // Glareshield coaming: from the panel's top edge forward and up to the windscreen's sill (ILLUSTRATIVE depth).
  const topEdge = [[165, 660], [300, 600], [440, 590], [440, 480], [560, 330], [860, 330], [1040, 560], [1330, 600]];
  for (let k = 0; k + 1 < topEdge.length; k++) {
    const a = at(...topEdge[k], 0.01), b = at(...topEdge[k + 1], 0.01);
    const lift = (p) => addv(p, addv(mul(fwd, 0.28), mul(down, -0.035)));
    g.quad(a, b, lift(b), lift(a), [0, 0, -1], 4);
  }
  // Instruments.
  for (const [id, fx, fy, dpx, , where] of P) {
    if (where === "side") continue;
    const shape = id === "tdi" ? [dpx * S * 0.95, dpx * S * 0.95] : "round";
    addInstrument(g, { c: at(fx, fy), u: right, w: wv, n: nrm, d: dpx * S, cell: atlas.cells[id], atlasSize: atlas.size, shape });
  }
  // Right side panel (Figure 1-13), angled 40 degrees inward beside the main panel: fuel quantity and CG.
  const sideA = at(1330, 640), sideB = at(1330, 1300);
  const inward = norm(addv(mul(right, -Math.sin(0.7)), mul(fwd, -Math.cos(0.7))));
  const along = norm(addv(mul(right, Math.cos(0.7)), mul(fwd, -Math.sin(0.7))));
  const sp = (s, t) => addv(addv(sideA, mul(along, s)), mul(sub(sideB, sideA), t));
  g.quad(sp(0, 0), sp(0.3, 0), sp(0.3, 1), sp(0, 1), inward, 0);
  addInstrument(g, { c: addv(sp(0.13, 0.25), mul(inward, 0.002)), u: along, w: norm(sub(sideB, sideA)), n: inward, d: 0.11, cell: atlas.cells.fuel, atlasSize: atlas.size });
  addInstrument(g, { c: addv(sp(0.11, 0.55), mul(inward, 0.002)), u: along, w: norm(sub(sideB, sideA)), n: inward, d: 0.075, cell: atlas.cells.cg, atlasSize: atlas.size });
  // Consoles left and right (Figure 1-13's sketch), at the sill line under the canopy rails (ILLUSTRATIVE).
  for (const sd of [-1, 1]) {
    const y0 = sd * 0.30, y1 = sd * 0.42, z = eye[2] + 0.42;
    g.quad([eye[0] + 0.55, y0, z], [eye[0] - 0.5, y0, z], [eye[0] - 0.5, y1, z - 0.08], [eye[0] + 0.55, y1, z - 0.08], [0, -sd * 0.3, -1], 0);
  }
  // Control stick (ILLUSTRATIVE): a column between the knees.
  const st = (p) => Array.from({ length: 8 }, (_, k) => [p[0] + 0.016 * Math.cos(k * Math.PI / 4), p[1] + 0.016 * Math.sin(k * Math.PI / 4), p[2]]);
  g.strip(st([eye[0] + 0.42, 0, eye[2] + 0.62]), st([eye[0] + 0.36, 0, eye[2] + 0.30]), 4);
  // Canopy frame around the windscreen. Thin, so it stays inside the aircraft triangle budget. The rails run aft but
  // stay ahead of the eye's test limit (eye.x - 0.6).
  const ex = eye[0], ez = eye[2];
  tubeAlong(g, [ex + 0.88, -0.30, ez + 0.02], [ex + 0.52, -0.32, ez - 0.32], 0.016, 0.022, 5, 4);
  tubeAlong(g, [ex + 0.88, 0.30, ez + 0.02], [ex + 0.52, 0.32, ez - 0.32], 0.016, 0.022, 5, 4);
  tubeAlong(g, [ex + 0.52, -0.32, ez - 0.32], [ex + 0.52, 0.32, ez - 0.32], 0.018, 0.014, 5, 4);
  tubeAlong(g, [ex + 0.52, -0.32, ez - 0.24], [ex - 0.20, -0.28, ez - 0.16], 0.012, 0.016, 5, 4);
  tubeAlong(g, [ex + 0.52, 0.32, ez - 0.24], [ex - 0.20, 0.28, ez - 0.16], 0.012, 0.016, 5, 4);
  // Seat bolsters, one each side of the stick, below the consoles.
  for (const sd of [-1, 1]) {
    const y = sd * 0.16;
    g.quad([ex + 0.08, y, ez + 0.48], [ex + 0.42, y, ez + 0.38], [ex + 0.42, y + sd * 0.14, ez + 0.50], [ex + 0.08, y + sd * 0.16, ez + 0.62], [0, -sd, -0.35], 5);
  }
  return { id: "sr71", atlas, cells: P.map(([id, , , , size]) => ({ id, ...atlas.cells[id] })), geometry: g, flood: [0.8, 0.32, 0.26], cabin: [0.22, 0.2, 0.022, 1], sets: [{ FACES: SR71FACES.FACES, LIVE: SR71FACES.LIVE, KEYS: SR71FACES.KEYS }] };
}

/** The cockpit renderer for a definition from c172Cockpit / sr71Cockpit. draw(f, model, vp, readings, palette). */
export function createCockpit(gl, def) {
  const prog = program(gl, VS, FS);
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(def.geometry.v), gl.STATIC_DRAW);
  for (const [name, size, at] of [["a_pos", 3, 0], ["a_normal", 3, 12], ["a_uv", 2, 24], ["a_mat", 1, 32]]) {
    const loc = gl.getAttribLocation(prog.p, name);
    if (loc >= 0) { gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 36, at); }
  }
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(def.geometry.idx), gl.STATIC_DRAW);
  gl.bindVertexArray(null);
  const count = def.geometry.idx.length;
  // The atlas: sRGB so the faces' colours are linearised by the sampler.
  const [AW, AH] = def.atlas.size;
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  // A full mip chain, regenerated after each upload: a 256-pixel face shown at 60 to 120 pixels was minified 2-4x by a
  // single level, and its ticks and figures shimmered.
  const LEVELS = Math.floor(Math.log2(Math.max(AW, AH))) + 1;
  gl.texStorage2D(gl.TEXTURE_2D, LEVELS, gl.SRGB8_ALPHA8, AW, AH);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  const aniso = gl.getExtension("EXT_texture_filter_anisotropic");
  if (aniso) gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(4, gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.bindTexture(gl.TEXTURE_2D, null);
  const atlas = createInstrumentAtlas(def.cells, def.sets ?? []);
  const stats = { triangles: count / 3, drawCalls: 0, uploads: 0, uploadedCells: 0, textureBytes: Math.round(AW * AH * 4 * 4 / 3), vertexBytes: def.geometry.v.length * 4 + count * 2 };
  return {
    stats,
    /** Redraw changed instruments into the atlas and upload them; then draw the panel, faces and bezels, then glass.
     *  `controls` poses the Cessna's yokes and levers (panel-layout.js). Absent, they sit at rest. */
    draw(f, model, vp, readings, palette, night, controls = null) {
      stats.drawCalls = 0; stats.uploadedCells = 0;
      if (readings) {
        const changed = atlas.draw(readings, palette);
        if (changed.length) {
          gl.bindTexture(gl.TEXTURE_2D, tex);
          gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
          for (const it of changed) gl.texSubImage2D(gl.TEXTURE_2D, 0, it.x, it.y, gl.RGBA, gl.UNSIGNED_BYTE, it.canvas);
          gl.generateMipmap(gl.TEXTURE_2D);
          const err = gl.getError(); if (err) console.warn("cockpit atlas upload: GL error " + err);
          stats.uploads++; stats.uploadedCells += changed.length;
        }
      }
      gl.useProgram(prog.p);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform1i(prog.uniforms.u_atlas, 0);
      gl.uniformMatrix4fv(prog.uniforms.u_model, false, model);
      gl.uniformMatrix4fv(prog.uniforms.u_vp, false, vp);
      const c = controls ?? {};
      const yL = C172_PANEL.controls.yokeL;
      gl.uniform4f(prog.uniforms.u_ctrl, c.pitch ?? 0, c.roll ?? 0, c.throttle ?? 0, c.mixture ?? 1);
      gl.uniform4f(prog.uniforms.u_ctrl2, c.trim ?? 0, c.flaps ?? 0, c.fuel ?? 2, 0);
      gl.uniform4f(prog.uniforms.u_yoke, panelX(yL.z), yL.z, yL.y, C172_PANEL.controls.yokeR.y);
      const flood = 0.8 * night;
      gl.uniform4f(prog.uniforms.u_flood, def.flood[0] * flood, def.flood[1] * flood, def.flood[2] * flood, 0);
      gl.uniform4f(prog.uniforms.u_cabin, ...def.cabin);
      gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(true); gl.disable(gl.CULL_FACE);
      gl.depthRange(0, 0.0005);
      gl.bindVertexArray(vao);
      // Opaque first, then the cover glass's reflection added over the faces.
      gl.disable(gl.BLEND);
      gl.drawElements(gl.TRIANGLES, count, gl.UNSIGNED_SHORT, 0);
      gl.uniform4f(prog.uniforms.u_flood, def.flood[0] * flood, def.flood[1] * flood, def.flood[2] * flood, 1);
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE); gl.depthMask(false);
      gl.drawElements(gl.TRIANGLES, count, gl.UNSIGNED_SHORT, 0);
      gl.disable(gl.BLEND); gl.depthMask(true);
      stats.drawCalls = 2;
      gl.bindVertexArray(null);
      gl.depthRange(0, 1);
    },
    atlasStats: () => atlas.stats,
  };
}
