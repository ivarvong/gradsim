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
 * (the caller keeps its own far ground). { manifest, tiers: { inner, outer }: { box, size, heights (Float32, row 0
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
  const [inner, outer, det] = await Promise.all([tier("inner"), tier("outer"), file(man.detail.file).then(decodeRGBA)]);
  return { manifest: man, tiers: { inner, outer }, detail: { size: det.width, data: flip(det, 4), mpp: man.detail.metres_per_pixel } };
}
