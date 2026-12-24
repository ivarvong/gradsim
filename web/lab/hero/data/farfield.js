// The far field's data (bake/hero_far.py -> web/world/farfield.json): two latitude-longitude tiers about the region,
// inner (4 x 3 degrees) and outer (16 x 12), each with heights above the WGS-84 ellipsoid (3DEP, ETOPO where 3DEP has
// none), Blue Marble October colour with the MODIS water fraction in alpha; and the detail texture (a high-pass of
// the region's own NAIP photograph). CPU arrays here; globe.js makes the GPU side.
// Conventions as data/world.js: row 0 = SOUTH; a tier's pixel (i, j) has its centre at latitude south + (i + 0.5) dLat,
// longitude west + (j + 0.5) dLon. Every file is hash-checked against the manifest.
import { decodeHeight } from "../../../world/conus.js";

const A = 6378137.0, F = 1 / 298.257223563, E2 = F * (2 - F), RAD = Math.PI / 180;
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

/** Metres per radian of latitude (meridian radius M) and of longitude (N cos lat) at latitude lat (degrees). */
export function radii(lat) {
  const s = Math.sin(lat * RAD), w = Math.sqrt(1 - E2 * s * s);
  return { M: A * (1 - E2) / (w * w * w), N: A / w, east: A / w * Math.cos(lat * RAD) };
}

/**
 * Derivative map (dh/deast, dh/dsouth in true metres: the ground's own slope, not W's) of a tier's heights, row 0 south.
 * Central differences; per row the east spacing is the true one at that latitude.
 */
export function slopes(h, size, box) {
  const o = new Float32Array(size * size * 2);
  const dLat = (box.north - box.south) / size, dLon = (box.east - box.west) / size;
  for (let i = 0; i < size; i++) {
    const lat = box.south + (i + 0.5) * dLat, r = radii(lat);
    const dx = dLon * RAD * r.east, dz = -dLat * RAD * r.M;     // south is +z: one row north is -dz metres south
    const im = Math.max(i - 1, 0), ip = Math.min(i + 1, size - 1);
    for (let j = 0; j < size; j++) {
      const jm = Math.max(j - 1, 0), jp = Math.min(j + 1, size - 1);
      o[(i * size + j) * 2] = (h[i * size + jp] - h[i * size + jm]) / ((jp - jm) * dx);
      o[(i * size + j) * 2 + 1] = (h[ip * size + j] - h[im * size + j]) / ((ip - im) * dz);
    }
  }
  return o;
}

/**
 * Load the far field. base: web/world/ URL with its trailing slash. Returns null when there is no farfield.json
 * (the caller keeps its own far ground). root: web/world/ itself, when base is a region's directory in it. { manifest, tiers: { inner, outer }: { box, size, heights (Float32, row 0
 * south), slopes, colour: { width, height, data (RGBA bytes, row 0 south) } }, detail: { size, data, mpp } }.
 */
export async function loadFarField(base, opts = {}) {
  const fetchBytes = opts.fetchBytes ?? (async (u) => { const r = await fetch(u); if (!r.ok) throw new Error(`${u}: HTTP ${r.status}`); return r.arrayBuffer(); });
  const decodeRGBA = opts.decode;   // data/world.js decodeRGBA (exact, never premultiplied: the colour has alpha 0 on land)
  let man;
  try { man = JSON.parse(new TextDecoder().decode(await fetchBytes(base + "farfield.json"))); } catch (e) { console.warn("far field: no farfield.json, the old far ground is used:", e.message); return null; }
  const dir = base + man.dir + "/";
  const file = async (name) => {
    const b = await fetchBytes(dir + name), want = man.files[name]?.sha256;
    if (want && globalThis.crypto?.subtle) { const got = hex(await crypto.subtle.digest("SHA-256", b)); if (got !== want) throw new Error(`far field: ${name} does not match farfield.json`); }
    return b;
  };
  const flip = (img, ch) => {   // file row 0 = north -> row 0 = south
    const { width: w, height: h, data } = img, o = new Uint8Array(w * h * ch);
    for (let i = 0; i < h; i++) for (let j = 0; j < w; j++) for (let c = 0; c < ch; c++) o[((h - 1 - i) * w + j) * ch + c] = data[(i * w + j) * 4 + c];
    return o;
  };
  const S = man.heights.size, enc = { scale: man.heights.scale, offset: man.heights.offset };
  const tier = async (name) => {
    const t = man.tiers[name];
    const [hb, cb] = await Promise.all([file(t.heights), file(t.colour)]);
    const hi = await decodeRGBA(hb), d = hi.data, heights = new Float32Array(S * S);
    for (let i = 0; i < S; i++) for (let j = 0; j < S; j++) { const q = ((S - 1 - i) * S + j) * 4; heights[i * S + j] = decodeHeight(d[q], d[q + 1], d[q + 2], enc); }
    const ci = await decodeRGBA(cb);
    return { name, box: t.box, size: S, heights, slopes: slopes(heights, S, t.box), colour: { width: ci.width, height: ci.height, data: flip(ci, 4) } };
  };
  const month = opts.month ?? man.colour.month;
  const [inner, outer, det, ratio] = await Promise.all([tier("inner"), tier("outer"), file(man.detail.file).then(decodeRGBA),
    month === man.colour.month ? null : monthRatio(opts.root ?? base, month, man.colour.month, man.tiers.outer.box, fetchBytes, decodeRGBA).catch((e) => { console.warn("far field: no monthly colour, October is drawn:", e); return null; })]);
  if (ratio) for (const t of [inner, outer]) applyRatio(t, ratio);
  return { manifest: man, month: ratio ? month : man.colour.month, tiers: { inner, outer }, detail: { size: det.width, data: flip(det, 4), mpp: man.detail.metres_per_pixel } };
}

export const toLin = Float32Array.from({ length: 256 }, (_, k) => { const c = k / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
const LUT = 16384, toSrgb = Uint8Array.from({ length: LUT + 1 }, (_, k) => { const c = k / LUT; return Math.round(255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055)); });
/** A linear value (0..1) as an sRGB byte. */
export const linToSrgb = (v) => toSrgb[Math.round(Math.min(1, Math.max(0, v)) * LUT)];

/**
 * The sim month's colour from the October 500 m tiers: the far field's bake has Blue Marble October only (one 44 MB
 * source tile a month), so another month is October x (month / October) of the continental base's own Blue Marble
 * tiles (web/world/conus, 5 km, every month), per channel in linear light, bilinear: the season's change at 5 km, the
 * detail of October's 500 m. Returns at(lat, lon) -> [r, g, b] ratios (clamped to 1/4..4).
 * `level`: compare the two months at the coarser one's level (data/fartravel.js: November is kept at 650 m, and a ratio
 * of a 5 km pixel to a 650 m one would be noise).
 */
export async function monthRatio(base, month, ref, box, fetchBytes, decode, level = false) {
  const cb = base + "conus/", text = (b) => new TextDecoder().decode(b);
  const man = JSON.parse(text(await fetchBytes(cb + "manifest.json")));
  const img = man.scheme.image, C = img.size - 2 * img.gutter, G = img.gutter, packs = new Map();
  const mosaic = async (mm) => {
    const layer = man.layers.color.months[String(mm).padStart(2, "0")];
    if (!layer) throw new Error("no Blue Marble month " + mm);
    const z = level ? Math.min(...[month, ref].map((m) => man.layers.color.months[String(m).padStart(2, "0")]?.depth ?? 0)) : layer.depth, s = 180 / 2 ** z, ix = JSON.parse(text(await fetchBytes(cb + layer.index.file)));
    const tx0 = Math.floor((box.west + 180) / s), tx1 = Math.floor((box.east + 180) / s), ty0 = Math.floor((90 - box.north) / s), ty1 = Math.floor((90 - box.south) / s);
    const w = (tx1 - tx0 + 1) * C, h = (ty1 - ty0 + 1) * C, out = new Float32Array(w * h * 3);
    const jobs = [];
    for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) {
      const e = ix.levels[z]?.[tx + "/" + ty];
      if (!e) continue;
      const name = ix.packs[e[3]];
      if (!packs.has(name)) packs.set(name, fetchBytes(cb + name));
      jobs.push(packs.get(name).then((p) => decode(p.slice(e[4], e[4] + e[5]))).then((im) => {
        for (let r = 0; r < C; r++) for (let c = 0; c < C; c++) for (let q = 0; q < 3; q++) out[(((ty - ty0) * C + r) * w + (tx - tx0) * C + c) * 3 + q] = toLin[im.data[4 * ((r + G) * im.width + c + G) + q]];
      }));
    }
    await Promise.all(jobs);
    // Pixel (r, c) centre: latitude 90 - ty0 s - (r + 0.5) s / C, longitude tx0 s - 180 + (c + 0.5) s / C.
    return { out, w, h, at(lat, lon, q) {
      const y = Math.min(h - 1.001, Math.max(0, (90 - ty0 * s - lat) / s * C - 0.5)), x = Math.min(w - 1.001, Math.max(0, (lon + 180 - tx0 * s) / s * C - 0.5));
      const i = Math.floor(y), j = Math.floor(x), fy = y - i, fx = x - j, k = (i * w + j) * 3 + q;
      return (out[k] * (1 - fx) + out[k + 3] * fx) * (1 - fy) + (out[k + w * 3] * (1 - fx) + out[k + w * 3 + 3] * fx) * fy;
    } };
  };
  const [M, R] = await Promise.all([mosaic(month), mosaic(ref)]);
  return (lat, lon) => [0, 1, 2].map((q) => Math.min(4, Math.max(0.25, (M.at(lat, lon, q) + 2e-3) / (R.at(lat, lon, q) + 2e-3))));
}

/** Multiply a tier's colour (sRGB bytes, row 0 south) by the month ratio, in linear light; the ratio is taken on a
 *  1/8-resolution lattice and interpolated (it is a 5 km field). */
function applyRatio(t, ratio) {
  const { width: w, height: h, data } = t.colour, b = t.box, K = 8;
  const gw = Math.ceil(w / K) + 1, gh = Math.ceil(h / K) + 1, g = new Float32Array(gw * gh * 3);
  for (let i = 0; i < gh; i++) for (let j = 0; j < gw; j++) {
    const lat = b.south + Math.min(h, i * K + 0.5) / h * (b.north - b.south), lon = b.west + Math.min(w, j * K + 0.5) / w * (b.east - b.west);
    g.set(ratio(lat, lon), (i * gw + j) * 3);
  }
  for (let i = 0; i < h; i++) {
    const gi = Math.min(gh - 2, Math.floor(i / K)), fy = i / K - gi;
    for (let j = 0; j < w; j++) {
      const gj = Math.min(gw - 2, Math.floor(j / K)), fx = j / K - gj, a = (gi * gw + gj) * 3, p = (i * w + j) * 4;
      for (let q = 0; q < 3; q++) {
        const r = (g[a + q] * (1 - fx) + g[a + 3 + q] * fx) * (1 - fy) + (g[a + gw * 3 + q] * (1 - fx) + g[a + gw * 3 + 3 + q] * fx) * fy;
        data[p + q] = toSrgb[Math.min(LUT, Math.round(Math.min(1, toLin[data[p + q]] * r) * LUT))];
      }
    }
  }
}
