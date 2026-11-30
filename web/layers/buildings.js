// Buildings over the whole terrain tile (bake/wide.py): FEMA/ORNL USA Structures footprints and the lidar's own,
// regularised into oriented rectangles (one to four per building) or flat-roofed polygons, with eave and ridge heights
// and flat, shed, gable or hip roofs fitted to USGS 3DEP lidar points (or DERIVED from the occupancy class where the
// points are too few or under trees; flagged per part). Roof colour: the NAIP photograph inside the footprint.
//
// Drawing: every rectangle part is one instance of a 36-vertex template (walls, gable ends, two roof planes and two
// hip ends) shaped in the vertex shader from its length, width, eave, ridge and roof form, with eaves and rakes
// overhanging 0.35 m on houses (CHOSEN), so one instanced draw per 1 km cell draws every form. Polygons: one static
// mesh. Facades are painted in the fragment shader from each wall's own coordinates: storeys (2.9 m houses, 3.8 m
// others, CHOSEN after typical floor-to-floor heights), windows and a front door on houses, ribbon windows on other
// buildings, rolling doors and corrugated cladding on airport buildings, window glass reflecting the sky by Fresnel
// and, at night, a seeded share lit from inside. All facade detail is ILLUSTRATIVE (no public dataset has windows); it
// is box-filtered by its screen footprint, so it fades to its mean instead of shimmering. Wall colours come from a small
// palette per class chosen by a seeded hash (ILLUSTRATIVE). Drawn within the tier's distance (quality.js `buildings`).
import { program, gl3 } from "../render.js";
import { meshWindow, meshHeight } from "../surroundings.js";
import { triangulate } from "../triangulate.js";
import { COMMON_GLSL, FRAME_GLSL } from "../gfx/shading.js";
import { photoAlbedo } from "./objects.js";

export const BUILDING_CELL = 1000;
const ROOF = ["flat", "gable", "hip", "shed"];

/** Parse a SIMBLD1 product (bake/wide.py). Returns { header, rects: [...], polygons: [...] }. Throws on anything malformed. */
export async function parseBuildings(buffer) {
  const bytes = new Uint8Array(buffer), dv = new DataView(buffer);
  if (new TextDecoder().decode(bytes.subarray(0, 8)) !== "SIMBLD1\0") throw new Error("not a buildings product");
  const hl = dv.getUint32(8, true), zl = dv.getUint32(12, true);
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(16, 16 + hl)));
  if (16 + hl + zl !== buffer.byteLength) throw new Error("buildings product has the wrong length");
  const body = new Uint8Array(await new Response(new Blob([bytes.subarray(16 + hl)]).stream().pipeThrough(new DecompressionStream("deflate"))).arrayBuffer());
  if (body.length !== header.rect_bytes + header.polygon_bytes) throw new Error("buildings product: body has the wrong length");
  const b = new DataView(body.buffer, body.byteOffset, body.byteLength);
  const { south, west, north, east } = header.bounds, Q = header.q, [mLat, mLon] = header.metres_per_degree;
  const rects = [];
  let at = 0;
  for (let k = 0; k < header.rects; k++, at += 16) {
    const flags = body[at + 10];
    rects.push({ lat: south + b.getUint16(at, true) / Q * (north - south), lon: west + b.getUint16(at + 2, true) / Q * (east - west),
      length: b.getUint16(at + 4, true) * 0.1, width: b.getUint16(at + 6, true) * 0.1, angle: b.getUint16(at + 8, true) / 65536 * 2 * Math.PI,
      roof: ROOF[flags & 3], klass: (flags >> 2) & 3, derived: !!(flags & 16), eave: body[at + 11] * 0.2, ridge: body[at + 12] * 0.2,
      colour: [body[at + 13], body[at + 14], body[at + 15]] });
  }
  if (at !== header.rect_bytes) throw new Error("buildings product: rectangles do not fill their section");
  const polygons = [];
  for (let k = 0; k < header.polygons; k++) {
    const lat0 = south + b.getUint16(at, true) / Q * (north - south), lon0 = west + b.getUint16(at + 2, true) / Q * (east - west);
    const n = body[at + 4], flags = body[at + 5], eave = body[at + 6] * 0.2, colour = [body[at + 7], body[at + 8], body[at + 9]];
    at += 10;
    const ring = [[lat0, lon0]];
    for (let v = 1; v < n; v++, at += 4) ring.push([lat0 + b.getInt16(at, true) * 0.25 / mLat, lon0 + b.getInt16(at + 2, true) * 0.25 / mLon]);
    polygons.push({ ring, klass: (flags >> 2) & 3, derived: !!(flags & 16), eave, colour });
  }
  if (at !== body.length) throw new Error("buildings product: records do not fill it");
  return { header, rects, polygons };
}

/**
 * A roof's albedo from the photograph's colour inside the footprint. The photo is summer: where a crown overhangs the
 * roof its colour is foliage, which no roof is. Green-dominated colours (green over 1.06 times red and blue) are
 * replaced by a seeded asphalt-shingle grey or brown (DERIVED, CHOSEN inside Oke 1987's 0.08-0.18 for roofs). Pure.
 */
export function roofAlbedo(rgb, scale, seed) {
  const [r, g, b] = rgb;
  if (g > 1.06 * r && g > 1.06 * b) {
    const shingles = [[0.09, 0.09, 0.09], [0.13, 0.12, 0.11], [0.11, 0.08, 0.06], [0.16, 0.15, 0.14], [0.07, 0.07, 0.08]];
    return shingles[((seed * 2654435761) >>> 0) % shingles.length];
  }
  return photoAlbedo(rgb, scale);
}

/**
 * The template: 36 vertices of a box with a roof, each [point, face corner a, b, c, face kind]. Points (in the shader):
 * 0-3 wall feet, 4-7 wall tops, 8-11 roof eave corners (with overhang), 12-13 ridge ends, 14-15 gable apexes.
 * Corner order: 00 (-u, -v), 10 (+u, -v), 11 (+u, +v), 01 (-u, +v). Face kinds: 0 long wall, 1 end wall, 2 gable
 * triangle, 3 roof plane, 4 roof end. Faces wind counter-clockwise seen from outside. Pure; tested.
 */
export function houseTemplate() {
  const verts = [], idx = [];
  const face = (pts, kind) => {
    const first = verts.length;
    for (const p of pts) verts.push([p, pts[0], pts[1], pts[2], kind]);
    if (pts.length === 4) idx.push(first, first + 1, first + 2, first, first + 2, first + 3);
    else idx.push(first, first + 1, first + 2);
  };
  face([0, 1, 5, 4], 0); face([1, 2, 6, 5], 1); face([2, 3, 7, 6], 0); face([3, 0, 4, 7], 1);
  face([7, 4, 14], 2); face([5, 6, 15], 2);
  face([8, 9, 13, 12], 3); face([10, 11, 12, 13], 3);
  face([11, 8, 12], 4); face([9, 10, 13], 4);
  return { verts, indices: new Uint16Array(idx) };
}

const TEMPLATE_GLSL = `
// Instance: a_c (x, base y, z, angle), a_dim (length, width, eave, ridge above the base), a_info (roof, class, seed, overhang dm).
vec3 housePoint(float id, vec4 c, vec4 dim, vec4 info, out float u, out float v) {
  float L = dim.x * 0.5, W = dim.y * 0.5, eave = dim.z, ridge = dim.w, roof = info.x, o = info.w * 0.1;
  float shed = roof > 2.5 ? 1.0 : 0.0, hip = abs(roof - 2.0) < 0.5 ? 1.0 : 0.0, gable = abs(roof - 1.0) < 0.5 ? 1.0 : 0.0;
  float slope = (ridge - eave) / max(shed > 0.5 ? 2.0 * W : W, 0.1);
  float z = 0.0;
  int k = int(id + 0.5);
  if (k < 8) {
    int q = k & 3;
    u = (q == 1 || q == 2) ? L : -L; v = (q >= 2) ? W : -W;
    z = k < 4 ? 0.0 : (shed > 0.5 && q >= 2 ? ridge : eave);
  } else if (k < 12) {
    int q = k - 8;
    float ou = gable > 0.5 ? o : (shed > 0.5 ? o : o);
    u = (q == 1 || q == 2) ? L + ou : -L - ou; v = (q >= 2) ? W + o : -W - o;
    z = (shed > 0.5 && q >= 2) ? ridge + o * slope : eave - o * slope;
  } else if (k < 14) {
    float hr = hip > 0.5 ? max(0.0, L - W) : L + o;
    u = k == 12 ? -hr : hr; v = shed > 0.5 ? W + o : 0.0;
    z = shed > 0.5 ? ridge + o * slope : ridge;
  } else {
    u = k == 14 ? -L : L; v = 0.0;
    z = gable > 0.5 ? ridge : eave;
    if (gable < 0.5) v = -W;   // collapses the triangle onto the wall's top edge
  }
  float cs = cos(c.w), sn = sin(c.w);
  return vec3(c.x + u * cs - v * sn, c.y + z, c.z - (u * sn + v * cs));
}`;

const HOUSE_VS = `#version 300 es
in vec4 a_tpl; in float a_kind;
in vec4 a_c; in vec4 a_dim; in vec4 a_info; in vec4 a_col;
${FRAME_GLSL}
uniform mat4 u_lightVP; uniform float u_shadowPass; uniform vec2 u_range;
${TEMPLATE_GLSL}
out vec3 v_pos; out vec3 v_normal; out vec2 v_facade; out vec4 v_info; out vec3 v_col; out float v_kind; out float v_fade; out vec2 v_size;
void main() {
  float u, v, u1, v1, u2, v2, uu, vv;
  vec3 p = housePoint(a_tpl.x, a_c, a_dim, a_info, uu, vv);
  vec3 p0 = housePoint(a_tpl.y, a_c, a_dim, a_info, u, v), p1 = housePoint(a_tpl.z, a_c, a_dim, a_info, u1, v1), p2 = housePoint(a_tpl.w, a_c, a_dim, a_info, u2, v2);
  vec3 n = cross(p1 - p0, p2 - p0);
  float ln = length(n);
  // Gable ends of a hip, shed or flat roof and roof ends of a gable collapse to nothing.
  bool gone = ln < 1e-4 || (a_kind > 3.5 && abs(a_info.x - 1.0) < 0.5);
  n = ln > 0.0 ? n / ln : vec3(0.0, 1.0, 0.0);
  v_normal = n; v_pos = p;
  // Facade coordinates: along the wall from its first corner, height above the base.
  v_facade = vec2(length((p - p0) - dot(p - p0, vec3(0.0, 1.0, 0.0)) * vec3(0.0, 1.0, 0.0)), p.y - a_c.y);
  v_size = vec2(length(vec2(p1.x - p0.x, p1.z - p0.z)), a_dim.z);
  v_info = a_info; v_col = a_col.rgb; v_kind = a_kind;
  float d = distance(eyeT.xz, a_c.xz);
  v_fade = 1.0 - smoothstep(u_range.x * 0.85, u_range.x, d);
  vec4 clip = (u_shadowPass > 0.5 ? u_lightVP : viewProj) * vec4(p, 1.0);
  gl_Position = (gone || v_fade <= 0.0) ? vec4(2.0, 2.0, 2.0, 1.0) : clip;
}`;

const POLY_VS = `#version 300 es
in vec3 a_pos; in vec3 a_normal; in vec2 a_facade; in vec4 a_info; in vec4 a_col; in float a_kind; in vec2 a_size;
${FRAME_GLSL}
uniform mat4 u_lightVP; uniform float u_shadowPass; uniform vec2 u_range;
out vec3 v_pos; out vec3 v_normal; out vec2 v_facade; out vec4 v_info; out vec3 v_col; out float v_kind; out float v_fade; out vec2 v_size;
void main() {
  v_pos = a_pos; v_normal = a_normal; v_facade = a_facade; v_info = a_info; v_col = a_col.rgb; v_kind = a_kind; v_size = a_size;
  v_fade = 1.0 - smoothstep(u_range.x * 0.85, u_range.x, distance(eyeT.xz, a_pos.xz));
  gl_Position = (u_shadowPass > 0.5 ? u_lightVP : viewProj) * vec4(a_pos, 1.0);
}`;

const HOUSE_FS = `#version 300 es
precision highp float;
in vec3 v_pos; in vec3 v_normal; in vec2 v_facade; in vec4 v_info; in vec3 v_col; in float v_kind; in float v_fade; in vec2 v_size;
${COMMON_GLSL}
uniform float u_shadowPass;
out vec4 o;
float h11(float x) { return simHash(x); }
// A box-filtered pulse train: the fraction of [x - w/2, x + w/2] inside repeating intervals [a, b] of period 1
// (so a pattern fades to its mean when a pixel covers several periods).
float pulse(float x, float a, float b, float w) {
  w = max(w, 1e-4);
  float x0 = x - w * 0.5, x1 = x + w * 0.5;
  float i0 = floor(x0) * (b - a) + clamp(fract(x0), a, b) - a, i1 = floor(x1) * (b - a) + clamp(fract(x1), a, b) - a;
  return clamp((i1 - i0) / w, 0.0, 1.0);
}
const vec3 PALETTE_HOUSE[8] = vec3[8](vec3(0.62, 0.61, 0.58), vec3(0.50, 0.46, 0.37), vec3(0.36, 0.39, 0.41), vec3(0.55, 0.50, 0.36), vec3(0.26, 0.14, 0.11), vec3(0.40, 0.37, 0.32), vec3(0.22, 0.25, 0.22), vec3(0.45, 0.30, 0.22));
const vec3 PALETTE_OTHER[4] = vec3[4](vec3(0.55, 0.53, 0.50), vec3(0.32, 0.20, 0.15), vec3(0.42, 0.42, 0.42), vec3(0.62, 0.58, 0.50));
void main() {
  if (u_shadowPass > 0.5) { o = vec4(0.0); return; }
  if (simHash(gl_FragCoord.xy) > v_fade) discard;
  vec3 n = normalize(v_normal);
  vec3 V = normalize(eyeT.xyz - v_pos);
  if (dot(n, V) < 0.0) n = -n;                       // roof undersides (overhangs) and back faces
  float klass = v_info.y, seed = v_info.z;
  vec3 albedo; float glass = 0.0, lit = 0.0, rough = 0.6;
  bool roof = v_kind > 2.5;
  if (roof) {
    // The roof in the photograph's colour, with courses of shingles or seams of metal (illustrative), filtered.
    albedo = v_col;
    float w = length(fwidth(v_pos.xz)) + length(fwidth(v_pos.y));
    float rows = pulse(v_pos.y * 3.0 + dot(v_pos.xz, vec2(0.13, 0.17)), 0.0, 0.12, w * 3.0);
    albedo *= 1.0 - 0.18 * rows;
  } else {
    float s = h11(seed * 13.7 + 1.0);
    if (klass < 0.5) albedo = PALETTE_HOUSE[int(s * 7.999)];
    else if (klass < 1.5) albedo = PALETTE_OTHER[int(s * 3.999)];
    else albedo = vec3(0.58, 0.60, 0.62);
    float storey = klass < 0.5 ? 2.9 : (klass < 1.5 ? 3.8 : 6.0);
    float x = v_facade.x, y = v_facade.y, len = v_size.x;
    vec2 fw = vec2(length(vec2(dFdx(x), dFdy(x))), length(vec2(dFdx(y), dFdy(y))));
    float floors = floor(max(v_size.y, 2.5) / storey + 0.25);
    float win = 0.0;
    if (v_kind < 1.5 && floors >= 1.0) {
      if (klass < 0.5) {
        // Houses: windows 0.9 x 1.3 m, sill 0.9 m above each floor, every 3.2 m along the wall; a door on one long side.
        float n_ = max(1.0, floor(len / 3.2)), pitch = len / n_;
        float cx = pulse(x / pitch, 0.5 - 0.45 / pitch, 0.5 + 0.45 / pitch, fw.x / pitch);
        float cy = pulse(y / storey, 0.9 / storey, 2.2 / storey, fw.y / storey) * step(y, floors * storey);
        win = cx * cy;
        float door = step(abs(x - len * 0.5), 0.5) * step(y, 2.1) * step(v_kind, 0.5) * step(0.5, h11(seed * 3.1));
        albedo = mix(albedo, albedo * 0.35 + vec3(0.03), door);
        // Trim around windows: lighter by 30 %.
        float trim = clamp(pulse(x / pitch, 0.5 - 0.55 / pitch, 0.5 + 0.55 / pitch, fw.x / pitch) * pulse(y / storey, 0.8 / storey, 2.3 / storey, fw.y / storey) - win, 0.0, 1.0);
        albedo = mix(albedo, vec3(0.8), trim * 0.6);
      } else if (klass < 1.5) {
        // Other buildings: ribbon windows 1.6 m tall on every floor, mullions every 1.5 m.
        float cy = pulse(y / storey, 1.0 / storey, 2.6 / storey, fw.y / storey) * step(y, floors * storey + 0.5);
        float mull = 1.0 - 0.6 * pulse(x / 1.5, 0.0, 0.08, fw.x / 1.5);
        win = cy * mull;
      } else {
        // Airport buildings: cladding with vertical corrugation, a rolling door over most of one long side.
        float corr = pulse(x / 0.2, 0.0, 0.5, fw.x / 0.2);
        albedo *= 0.92 + 0.12 * corr;
        float door = step(v_kind, 0.5) * step(0.5, h11(seed * 5.3)) * step(abs(x - len * 0.5), len * 0.4) * step(y, min(v_size.y * 0.8, 12.0));
        float panels = pulse(y / 0.6, 0.0, 0.06, fw.y / 0.6);
        albedo = mix(albedo, vec3(0.50, 0.53, 0.56) * (1.0 - 0.3 * panels), door);
        win = step(v_kind, 1.5) * (1.0 - door) * pulse(x / 4.0, 0.3, 0.7, fw.x / 4.0) * pulse(y / storey, 0.45, 0.6, fw.y / storey);
      }
    }
    glass = win;
    // At night a seeded share of windows lit from inside: 30 % of house windows, 45 % of others (ILLUSTRATIVE).
    float cell = floor(x / 3.2) + 17.0 * floor(y / storey);
    lit = glass * atmo.w * step(h11(seed * 7.0 + cell * 1.37), klass < 0.5 ? 0.3 : 0.45);
    rough = 0.8;
  }
  vec2 vis = terrainShadow(v_pos);
  vec3 E = irradiance(n, v_pos, vis, 1.0);
  // Occlusion at the foot of a wall: the ground and neighbouring planting hide part of the sky there. Ambient
  // occlusion of a wall on a plane falls to half at the base; CHOSEN over the first 2.5 m (Zhukov et al. 1998's
  // obscurance, a wall-plane corner's analytic value at the corner). Without it the boxes looked pasted onto the photo.
  if (!roof) albedo *= mix(0.55, 1.0, smoothstep(0.0, 2.5, v_facade.y - 0.3));
  vec3 L = albedo / M_PI * E * exposure();
  if (glass > 0.0) {
    // Window glass: dark, reflecting the sky by Fresnel (Schlick, n = 1.5).
    vec3 R = reflect(-V, n);
    float F = 0.04 + 0.96 * pow(1.0 - max(dot(n, V), 0.0), 5.0);
    vec3 refl = R.y > 0.0 ? skyLookup(R) : 0.08 * dot(skyE.rgb, vec3(0.2126, 0.7152, 0.0722)) / M_PI * vec3(exposure());
    vec3 G = vec3(0.02) / M_PI * E * exposure() + mix(0.06, 1.0, F) * refl;
    // Lit windows: 8 cd/m2 of warm light (CHOSEN, a lamp-lit room seen through a window).
    G += lit * 8.0 * vec3(1.0, 0.78, 0.5) * exposure();
    L = mix(L, G, glass);
  }
  o = finish(applyAerial(L, v_pos), 1.0);
}`;


// Each house's shadow on the ground, drawn where the cascaded shadow maps do not reach (gfx/shadow.js: 1.2 km on the
// medium tier, 0.7 km on the governor's lighter rungs): one quad per house over the box's footprint swept away from the
// Sun, and per fragment an exact ray-box test from the ground towards the Sun (Williams and Barrus 2005's slab test), the
// edge filtered over the fragment's footprint. Multiplied into the ground (blend ZERO, SRC_COLOR) by the sky's share of
// the light there, so a shadow is the ground's own colour under skylight; towards the far haze it fades with the air's
// transmittance. Within the cascades' reach it fades out (they draw the shadows there, with the trees').
const SKIRT_VS = `#version 300 es
in vec2 a_corner;
in vec4 a_c; in vec4 a_dim; in vec4 a_info; in float a_top;
${FRAME_GLSL}
uniform vec2 u_range;   // houses' range, the cascades' reach
out vec3 v_pos; flat out vec4 v_c; flat out vec4 v_dim; flat out float v_top;
void main() {
  float cs = cos(a_c.w), sn = sin(a_c.w);
  vec3 L = sunDir.xyz;
  vec2 Lb = vec2(L.x * cs - L.z * sn, -L.x * sn - L.z * cs);           // the Sun's direction in the house's (u, v)
  float h = 0.5 * (a_dim.z + a_dim.w);
  vec2 shift = -Lb / max(L.y, 0.05) * h;
  shift *= min(1.0, 60.0 / max(length(shift), 1e-3));
  vec2 half_ = a_dim.xy * 0.5 + 0.3;
  vec2 lo = min(-half_, -half_ + shift), hi = max(half_, half_ + shift);
  vec2 uv = mix(lo, hi, a_corner);
  float y = a_c.y + a_top + 0.25;
  v_pos = vec3(a_c.x + uv.x * cs - uv.y * sn, y, a_c.z - (uv.x * sn + uv.y * cs));
  v_c = a_c; v_dim = a_dim; v_top = a_top;
  float d = distance(eyeT.xz, a_c.xz);
  bool off = L.y < 0.03 || d > u_range.x || d < u_range.y * 0.7;
  gl_Position = off ? vec4(2.0, 2.0, 2.0, 1.0) : viewProj * vec4(v_pos, 1.0);
}`;
const SKIRT_FS = `#version 300 es
precision highp float;
in vec3 v_pos; flat in vec4 v_c; flat in vec4 v_dim; flat in float v_top;
${COMMON_GLSL}
uniform vec2 u_range;
out vec4 o;
void main() {
  float cs = cos(v_c.w), sn = sin(v_c.w);
  vec3 d = v_pos - v_c.xyz; d.y -= v_top + 0.25;                       // the ground point, roughly, under the quad
  vec3 p = vec3(d.x * cs - d.z * sn, d.y, -d.x * sn - d.z * cs);
  vec3 L = sunDir.xyz, Lb = vec3(L.x * cs - L.z * sn, L.y, -L.x * sn - L.z * cs);
  vec3 bmin = vec3(-v_dim.x * 0.5, -1.0, -v_dim.y * 0.5), bmax = vec3(v_dim.x * 0.5, 0.5 * (v_dim.z + v_dim.w), v_dim.y * 0.5);
  vec3 inv = 1.0 / (Lb + sign(Lb) * 1e-5 + vec3(Lb.x == 0.0 ? 1e-5 : 0.0, 0.0, Lb.z == 0.0 ? 1e-5 : 0.0));
  vec3 t0 = (bmin - p) * inv, t1 = (bmax - p) * inv;
  float tn = max(max(min(t0.x, t1.x), min(t0.y, t1.y)), min(t0.z, t1.z)), tf = min(min(max(t0.x, t1.x), max(t0.y, t1.y)), max(t0.z, t1.z));
  // How far inside the shadow the point is (m along the ray), against the fragment's footprint: a filtered edge.
  float w = max(length(fwidth(v_pos.xz)), 0.05);
  float sh = smoothstep(0.0, w * 1.5, tf - max(tn, 0.0));
  float Esun = dot(sunE.rgb, vec3(0.2126, 0.7152, 0.0722)) * max(L.y, 0.0) * cloudShadow(v_pos, L);
  float Esky = dot(skyE.rgb, vec3(0.2126, 0.7152, 0.0722));
  float dist = distance(eyeT.xz, v_pos.xz);
  float fade = smoothstep(u_range.y * 0.7, u_range.y, dist) * (1.0 - smoothstep(u_range.x * 0.85, u_range.x, dist));
  float k = mix(1.0, Esky / max(Esky + Esun, 1e-6), sh * fade * aerial(v_pos).a);
  o = vec4(vec3(k), 1.0);
}`;

const SHADOW_FS = `#version 300 es
precision mediump float;
void main() {}`;

/**
 * The layer's GPU side, created by objects.js once the product is in: `rects` and `polygons` from parseBuildings,
 * `place(lat, lon)` the drawn ground. Returns { draw(f, range), drawShadow(cascade, centre, reach), stats }.
 */
export function createBuildings(gl, frame, place, parsed, scale) {
  const tpl = houseTemplate();
  const houseProg = program(gl, HOUSE_VS, HOUSE_FS), houseShadow = program(gl, HOUSE_VS, SHADOW_FS);
  const polyProg = program(gl, POLY_VS, HOUSE_FS), polyShadow = program(gl, POLY_VS, SHADOW_FS);
  const skirtProg = program(gl, SKIRT_VS, SKIRT_FS);
  // Instances: scene centre, base, angle (scene: x east, z south; the bake's angle is from east, counter-clockwise
  // seen from above, which in scene x-z turns towards -z).
  const R = parsed.rects;
  const INST = 48;
  const keyed = R.map((r, k) => {
    const [x, , z] = gl3(frame.toNed(r.lat, r.lon, 0));
    return { r, k, x, z, key: (Math.floor(z / BUILDING_CELL) + 512) * 1024 + Math.floor(x / BUILDING_CELL) + 512 };
  }).sort((a, b) => a.key - b.key || a.k - b.k);
  const buf = new ArrayBuffer(R.length * INST), f32 = new Float32Array(buf), u8 = new Uint8Array(buf);
  const cells = [];
  const mLat = 110950, mLon = 111320 * Math.cos(41.07 * Math.PI / 180);
  keyed.forEach(({ r, x, z, key }, s) => {
    // The drawn ground under the four corners: the walls start 0.3 m below the lowest.
    const ca = Math.cos(r.angle), sa = Math.sin(r.angle);
    let lo = Infinity, hi = -Infinity;
    for (const [du, dv] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const e = (du * r.length / 2) * ca - (dv * r.width / 2) * sa, nn = (du * r.length / 2) * sa + (dv * r.width / 2) * ca;
      const y = place(r.lat + nn / mLat, r.lon + e / mLon)[1];
      lo = Math.min(lo, y); hi = Math.max(hi, y);
    }
    const centre = place(r.lat, r.lon)[1], base = lo - 0.3;
    const rise = centre - base;
    const over = r.klass === 0 ? 3.5 : 1;   // decimetres
    f32.set([x, base, z, r.angle, r.length, r.width, r.eave + rise, Math.max(r.ridge, r.eave) + rise], s * 12);
    f32[s * 12 + 10] = hi - base;                    // the highest corner's ground over the base: the skirt's height
    u8.set([["flat", "gable", "hip", "shed"].indexOf(r.roof), r.klass, (s * 37) % 251, over], s * INST + 32);
    const c = roofAlbedo(r.colour, scale, s).map((v) => Math.round(Math.min(1, v) * 255));
    u8.set([...c, r.derived ? 255 : 0], s * INST + 36);
    if (!cells.length || cells.at(-1).key !== key) cells.push({ key, start: s, count: 0, x0: ((key % 1024) - 512) * BUILDING_CELL, z0: (Math.floor(key / 1024) - 512) * BUILDING_CELL, y: base });
    cells.at(-1).count++;
  });
  const instBuf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, instBuf); gl.bufferData(gl.ARRAY_BUFFER, u8, gl.STATIC_DRAW);
  const tplData = new Float32Array(tpl.verts.flat());
  const tplBuf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, tplBuf); gl.bufferData(gl.ARRAY_BUFFER, tplData, gl.STATIC_DRAW);
  const tplIdx = gl.createBuffer();
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, tplIdx); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, tpl.indices, gl.STATIC_DRAW);
  const attr = (prog, name, size, stride, offset, divisor, type = gl.FLOAT, norm = false) => {
    const loc = gl.getAttribLocation(prog.p, name);
    if (loc < 0) return;
    gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, type, norm, stride, offset); gl.vertexAttribDivisor(loc, divisor);
  };
  const vaos = [houseProg, houseShadow].map((prog) => {
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, tplBuf);
    attr(prog, "a_tpl", 4, 20, 0, 0); attr(prog, "a_kind", 1, 20, 16, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, tplIdx);
    gl.bindVertexArray(null);
    return vao;
  });
  const instAt = (prog, first) => {
    gl.bindBuffer(gl.ARRAY_BUFFER, instBuf);
    attr(prog, "a_c", 4, INST, first * INST, 1); attr(prog, "a_dim", 4, INST, first * INST + 16, 1);
    attr(prog, "a_info", 4, INST, first * INST + 32, 1, gl.UNSIGNED_BYTE, false); attr(prog, "a_col", 4, INST, first * INST + 36, 1, gl.UNSIGNED_BYTE, true);
  };
  const skirtVao = gl.createVertexArray(), skirtBuf = gl.createBuffer();
  gl.bindVertexArray(skirtVao);
  gl.bindBuffer(gl.ARRAY_BUFFER, skirtBuf); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), gl.STATIC_DRAW);
  attr(skirtProg, "a_corner", 2, 8, 0, 0);
  gl.bindVertexArray(null);
  const skirtAt = (first) => { gl.bindBuffer(gl.ARRAY_BUFFER, instBuf); attr(skirtProg, "a_c", 4, INST, first * INST, 1); attr(skirtProg, "a_dim", 4, INST, first * INST + 16, 1); attr(skirtProg, "a_top", 1, INST, first * INST + 40, 1); };
  // Polygons: walls and a flat roof, one mesh.
  // Vertex (40 bytes): position f32 x 3, normal i8 x 4, facade f32 x 2, info u8 x 4, colour u8 x 3 and face kind u8, size f32 x 2.
  const pv = [], pi = [];
  const vert = (p, n, fx, fy, info, col, kind, size) => { pv.push([p, n, fx, fy, info, col, kind, size]); return pv.length - 1; };
  parsed.polygons.forEach((poly, k) => {
    const g = poly.ring.map(([la, lo]) => place(la, lo));
    const base = Math.min(...g.map((p) => p[1])) - 0.3, top = place(...poly.ring[0])[1] + poly.eave;
    let area = 0;
    for (let i = 0; i < g.length; i++) { const p = g[i], q = g[(i + 1) % g.length]; area += p[0] * q[2] - q[0] * p[2]; }
    const ring = area < 0 ? g : [...g].reverse();
    const col = photoAlbedo(poly.colour, scale).map((v) => Math.min(1, v));
    const info = [0, poly.klass, (k * 53) % 251, 1];
    for (let i = 0; i < ring.length; i++) {
      const p = ring[i], q = ring[(i + 1) % ring.length], len = Math.hypot(q[0] - p[0], q[2] - p[2]);
      if (len < 0.05) continue;
      const n = [(q[2] - p[2]) / len, 0, -(q[0] - p[0]) / len];
      const a = vert([p[0], base, p[2]], n, 0, 0, info, col, 0, [len, top - base]), b = vert([q[0], base, q[2]], n, len, 0, info, col, 0, [len, top - base]);
      const c = vert([q[0], top, q[2]], n, len, top - base, info, col, 0, [len, top - base]), d = vert([p[0], top, p[2]], n, 0, top - base, info, col, 0, [len, top - base]);
      pi.push(a, b, c, a, c, d);
    }
    const t = triangulate([ring.map((p) => [p[0], p[2]])]);
    const first = pv.length;
    for (const p of ring) vert([p[0], top, p[2]], [0, 1, 0], 0, 0, info, col, 3, [1, 1]);
    for (let i = 0; i < t.triangles.length; i += 3) pi.push(first + t.triangles[i], first + t.triangles[i + 1], first + t.triangles[i + 2]);
  });
  const polyBuf = gl.createBuffer(), polyIdx = gl.createBuffer();
  const packed = new ArrayBuffer(pv.length * 40), dv = new DataView(packed);
  pv.forEach(([p, n, fx, fy, info, col, kind, size], k) => {
    const o = k * 40;
    dv.setFloat32(o, p[0], true); dv.setFloat32(o + 4, p[1], true); dv.setFloat32(o + 8, p[2], true);
    for (let i = 0; i < 3; i++) dv.setInt8(o + 12 + i, Math.round(n[i] * 127));
    dv.setFloat32(o + 16, fx, true); dv.setFloat32(o + 20, fy, true);
    for (let i = 0; i < 4; i++) dv.setUint8(o + 24 + i, info[i]);
    for (let i = 0; i < 3; i++) dv.setUint8(o + 28 + i, Math.round(col[i] * 255));
    dv.setUint8(o + 31, kind);
    dv.setFloat32(o + 32, size[0], true); dv.setFloat32(o + 36, size[1], true);
  });
  gl.bindBuffer(gl.ARRAY_BUFFER, polyBuf); gl.bufferData(gl.ARRAY_BUFFER, packed, gl.STATIC_DRAW);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, polyIdx); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(pi), gl.STATIC_DRAW);
  const polyVaos = [polyProg, polyShadow].map((prog) => {
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, polyBuf);
    attr(prog, "a_pos", 3, 40, 0, 0); attr(prog, "a_normal", 3, 40, 12, 0, gl.BYTE, true); attr(prog, "a_facade", 2, 40, 16, 0); attr(prog, "a_info", 4, 40, 24, 0, gl.UNSIGNED_BYTE, false);
    attr(prog, "a_col", 3, 40, 28, 0, gl.UNSIGNED_BYTE, true); attr(prog, "a_kind", 1, 40, 31, 0, gl.UNSIGNED_BYTE, false); attr(prog, "a_size", 2, 40, 32, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, polyIdx);
    gl.bindVertexArray(null);
    return vao;
  });
  const stats = { rects: R.length, polygons: parsed.polygons.length, polygonVertices: pv.length, polygonBytes: pv.length * 40 + pi.length * 4, instanceBytes: buf.byteLength, drawn: 0, cells: 0, drawCalls: 0,
    roofs: R.reduce((m, r) => ((m[r.roof] = (m[r.roof] ?? 0) + 1), m), {}), derived: R.filter((r) => r.derived).length };
  const near = (cx, cz, reach) => cells.filter((c) => {
    const dx = Math.max(c.x0 - cx, 0, cx - (c.x0 + BUILDING_CELL)), dz = Math.max(c.z0 - cz, 0, cz - (c.z0 + BUILDING_CELL));
    return Math.hypot(dx, dz) < reach;
  });
  /** Cells next to each other in the instance buffer (sorted by cell) merged into one run: one draw call each. */
  const runs = (cs) => {
    const out = [];
    for (const c of [...cs].sort((a, b) => a.start - b.start)) {
      const last = out.at(-1);
      if (last && last.start + last.count === c.start) last.count += c.count; else out.push({ start: c.start, count: c.count });
    }
    return out;
  };
  function drawWith(progs, vaosH, vaoP, cellsToDraw, range, lightVP) {
    let calls = 0;
    const [hp, pp] = progs;
    gl.useProgram(hp.p);
    gl.uniform2f(hp.uniforms.u_range, range, 0); gl.uniform1f(hp.uniforms.u_shadowPass, lightVP ? 1 : 0);
    if (lightVP) gl.uniformMatrix4fv(hp.uniforms.u_lightVP, false, lightVP);
    gl.bindVertexArray(vaosH);
    for (const c of runs(cellsToDraw)) { instAt(hp, c.start); gl.drawElementsInstanced(gl.TRIANGLES, tpl.indices.length, gl.UNSIGNED_SHORT, 0, c.count); calls++; }
    if (pi.length) {
      gl.useProgram(pp.p);
      gl.uniform2f(pp.uniforms.u_range, range, 0); gl.uniform1f(pp.uniforms.u_shadowPass, lightVP ? 1 : 0);
      if (lightVP) gl.uniformMatrix4fv(pp.uniforms.u_lightVP, false, lightVP);
      gl.bindVertexArray(vaoP); gl.drawElements(gl.TRIANGLES, pi.length, gl.UNSIGNED_INT, 0); calls++;
    }
    gl.bindVertexArray(null);
    return calls;
  }
  return {
    stats,
    draw(f, range, inView) {
      const cs = near(f.eye[0], f.eye[2], range).filter((c) => inView(f, c.x0 + BUILDING_CELL / 2, c.y + 20, c.z0 + BUILDING_CELL / 2, BUILDING_CELL * 0.72 + 60));
      stats.cells = cs.length; stats.drawn = cs.reduce((n, c) => n + c.count, 0);
      gl.disable(gl.CULL_FACE);
      stats.drawCalls = drawWith([houseProg, polyProg], vaos[0], polyVaos[0], cs, range, null);
      // The houses' ground shadows beyond the cascades (above): after the houses, so their walls hide what is behind them.
      const reach = f.tier.shadow?.cascades ? f.tier.shadow.distance : 0;
      if (f.light?.sunDir?.[1] > 0.03 && range > reach * 0.7) {
        gl.useProgram(skirtProg.p);
        gl.uniform2f(skirtProg.uniforms.u_range, range, reach);
        gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(false);
        gl.enable(gl.BLEND); gl.blendFunc(gl.ZERO, gl.SRC_COLOR);
        gl.bindVertexArray(skirtVao);
        for (const c of runs(cs.filter((c) => Math.hypot(Math.max(c.x0 - f.eye[0], 0, f.eye[0] - c.x0 - BUILDING_CELL), Math.max(c.z0 - f.eye[2], 0, f.eye[2] - c.z0 - BUILDING_CELL)) > reach * 0.7 - 1))) { skirtAt(c.start); gl.drawArraysInstanced(gl.TRIANGLE_FAN, 0, 4, c.count); stats.drawCalls++; }
        gl.bindVertexArray(null);
        gl.disable(gl.BLEND); gl.depthMask(true);
      }
      return stats.drawCalls;
    },
    drawShadow(cascade, range) {
      const [cx, , cz] = cascade.centre;
      return drawWith([houseShadow, polyShadow], vaos[1], polyVaos[1], near(cx, cz, cascade.radius + 60), range, cascade.viewProj);
    },
  };
}
