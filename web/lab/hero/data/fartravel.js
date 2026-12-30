// The far field away from home: a latitude-longitude box of heights and colour, built where the aircraft is going from the
// continental base (web/world/conus: Blue Marble at 650 m a pixel, ETOPO heights at 2.4 km
// posts, 16.9 to 56.2 N, 135 to 56.3 W). Same layout and conventions as data/farfield.js's tiers (row 0 south, one 2048^2
// height map and one 1920 x 1440 colour map), so globe.js can put it in a layer of the same arrays. Pure but for the
// fetches; runs in a worker (gfx/jobkinds.js "farbox"): 10 s on one busy cloud core, none of it the
// page's; it is asked for 60 km before it is needed, a minute's flight at Mach 3.2.
import { decodeHeight } from "../../../world/conus.js";
import { slopes, monthRatio, toLin, linToSrgb } from "./farfield.js";
import { thin } from "../fit.js";

/** Half the box, degrees: past the horizon from 85,000 ft (575 km: 5.2 degrees of latitude) with 250 km to spare. */
export const HALF = { lat: 7.5, lon: 10 };
/** Metres from the airport over which the colour goes from the north-eastern calibration to the continental one, 2 c / (1 +
 *  c), as the first flight page had it. Blue Marble has this region's forest at a quarter of its photograph's albedo (farfield.json
 *  albedo.ratio_luminance 4.7), and desert not at all: under one gain either the forest is black or the desert burns out.
 *  The gain here is that ratio in luminance with Blue Marble's own hue, a little less yellow [E]. */
export const HOME_FADE = [500e3, 1300e3], HOME_GAIN = [5.4, 5.4, 8.0];
const DETAIL_MONTH = 11;   // the one month in the repository at 650 m (the others are 2.6 or 5 km): the rest are its detail in their colour

/** A tier or a box with every k-th post of each of its maps (fit.js far, farTravel), new arrays where k > 1: { heights, slopes, colour: { data } }. */
export function fewerPosts(t, every) {
  const n = t.size, c = t.colour;
  return { heights: thin(t.heights, n, n, 1, every.heights).data, slopes: thin(t.slopes, n, n, 2, every.slopes).data, colour: { data: thin(c.data, c.width, c.height, 4, every.colour).data } };
}

/** The box about (lat, lon), kept on the colour map's own pixel grid. */
export function boxAbout(lat, lon) {
  const q = 2 * HALF.lon / 1920, r = (x) => Math.round(x / q) * q, s = r(lat - HALF.lat), w = r(lon - HALF.lon);
  return { south: s, north: s + 2 * HALF.lat, west: w, east: w + 2 * HALF.lon };
}
/** Whether every point the eye can see at `reach` metres lies in the box, `margin` metres from its edge. */
export function covers(box, lat, lon, reach, margin = 0) {
  const d = (reach + margin) / 111200, e = d / Math.max(0.2, Math.cos((Math.abs(lat) + d) * Math.PI / 180));
  return lat - d >= box.south && lat + d <= box.north && lon - e >= box.west && lon + e <= box.east;
}

/** One layer's tiles over a box as one image: { at row 0 = north edge `north`, `deg` a pixel }. */
async function mosaic(base, man, layerName, z, box, fetchBytes, decode, channels, posts) {
  const layer = layerName === "terrain" ? man.layers.terrain : man.layers.color.months[layerName], text = (b) => new TextDecoder().decode(b);
  const ix = JSON.parse(text(await fetchBytes(base + layer.index.file))), s = 180 / 2 ** z, E = man.extent, packs = new Map();
  const C = posts ? man.scheme.terrain_posts - 1 : man.scheme.image.size - 2 * man.scheme.image.gutter, G = posts ? 0 : man.scheme.image.gutter;
  const lim = (v, a, b) => Math.min(b, Math.max(a, v));
  const X = (lon) => Math.floor((lim(lon, E.west, E.east - 1e-6) + 180) / s), Y = (lat) => Math.floor((90 - lim(lat, E.south + 1e-6, E.north)) / s);
  const x0 = X(box.west), x1 = X(box.east), y0 = Y(box.north), y1 = Y(box.south), w = (x1 - x0 + 1) * C + (posts ? 1 : 0), h = (y1 - y0 + 1) * C + (posts ? 1 : 0);
  const out = posts ? new Float32Array(w * h) : new Uint8Array(w * h * channels), jobs = [];
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const e = ix.levels[z]?.[x + "/" + y]; if (!e) continue;
    const name = ix.packs[e[3]]; if (!packs.has(name)) packs.set(name, fetchBytes(base + name));
    jobs.push(packs.get(name).then((p) => decode(p.slice(e[4], e[4] + e[5]))).then((im) => {
      const n = posts ? C + 1 : C, ox = (x - x0) * C, oy = (y - y0) * C;
      for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
        const q = 4 * ((r + G) * im.width + c + G), k = (oy + r) * w + ox + c;
        if (posts) out[k] = decodeHeight(im.data[q], im.data[q + 1], im.data[q + 2], man.encodings.terrain); else for (let j = 0; j < channels; j++) out[k * channels + j] = im.data[q + j];
      }
    }));
  }
  await Promise.all(jobs);
  // Row r's centre: posts stand on the tile's edge, pixels half a pixel in.
  const deg = s / C, half = posts ? 0 : 0.5;
  return { out, w, h, row: (lat) => (90 - y0 * s - lat) / deg - half, col: (lon) => (lon + 180 - x0 * s) / deg - half };
}

/** Heights resampled to n x n pixel centres of the box (row 0 south) by a separable Catmull-Rom: the 2.4 km posts bend
 *  into slopes instead of facets. */
function resample(M, box, n) {
  const taps = (f, size) => { const i = Math.floor(f), t = f - i, w = [((-t + 2) * t - 1) * t / 2, ((3 * t - 5) * t * t + 2) / 2, ((-3 * t + 4) * t + 1) * t / 2, (t - 1) * t * t / 2]; return { k: [-1, 0, 1, 2].map((d) => Math.min(size - 1, Math.max(0, i + d))), w }; };
  const cols = Array.from({ length: n }, (_, j) => taps(M.col(box.west + (j + 0.5) / n * (box.east - box.west)), M.w));
  const mid = new Float32Array(M.h * n);
  for (let r = 0; r < M.h; r++) for (let j = 0; j < n; j++) { const { k, w } = cols[j], o = r * M.w; mid[r * n + j] = M.out[o + k[0]] * w[0] + M.out[o + k[1]] * w[1] + M.out[o + k[2]] * w[2] + M.out[o + k[3]] * w[3]; }
  const out = new Float32Array(n * n);
  for (let i = 0; i < n; i++) {
    const { k, w } = taps(M.row(box.south + (i + 0.5) / n * (box.north - box.south)), M.h), [a, b, c, d] = k.map((r) => r * n);
    for (let j = 0; j < n; j++) out[i * n + j] = mid[a + j] * w[0] + mid[b + j] * w[1] + mid[c + j] * w[2] + mid[d + j] * w[3];
  }
  return out;
}

const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
/** Blue Marble's linear colour to the renderer's albedo; `home` 0..1: how much the north-eastern calibration counts. */
export function albedoOf(c, gain, home) {
  const x = c * gain, near = x / (1 + 3 * x);   // measured on forest (c 0.02): bright ground (c 0.1) comes out as the continental one's
  return near * home + 2 * c / (1 + c) * (1 - home);
}

/**
 * Build a box: { box, size, heights (Float16), slopes (Float16 x 2), colour { width, height, data } }, the colour as
 * albedo in sRGB bytes (no gain to apply), the water fraction in alpha.
 * input: { base (web/world/ URL), box, month, home: { lat, lon }, every? }. `every`: thinned to it (fewerPosts), here and not in the page.
 */
export async function buildBox(input, { fetchBytes = async (u) => { const r = await fetch(u); if (!r.ok) throw new Error(`${u}: HTTP ${r.status}`); return r.arrayBuffer(); }, decode } = {}) {
  decode ??= (await import("./world.js")).decodeRGBA;
  const { box, month, home, every } = input, base = input.base + "conus/", man = JSON.parse(new TextDecoder().decode(await fetchBytes(base + "manifest.json")));
  const DM = String(DETAIL_MONTH), n = 2048, W = 1920, H = 1440;
  const [T, C, ratio] = await Promise.all([
    mosaic(base, man, "terrain", man.layers.terrain.depth, box, fetchBytes, decode, 0, true),
    mosaic(base, man, DM, man.layers.color.months[DM].depth, box, fetchBytes, decode, 4, false),
    month === DETAIL_MONTH ? null : monthRatio(input.base, month, DETAIL_MONTH, box, fetchBytes, decode, true)]);
  const h = resample(T, box, n), heights = new Float16Array(h), slope = new Float16Array(slopes(h, n, box));
  const data = new Uint8Array(W * H * 4), K = 8, gw = W / K + 2, gh = H / K + 2, R = new Float32Array(gw * gh * 4), RAD = Math.PI / 180;
  // The month's colour over November's and the distance from home vary slowly: on an 1/8 lattice.
  for (let i = 0; i < gh; i++) for (let j = 0; j < gw; j++) {
    const lat = box.south + (i * K + 0.5) / H * (box.north - box.south), lon = box.west + (j * K + 0.5) / W * (box.east - box.west);
    R.set(ratio ? ratio(lat, lon) : [1, 1, 1], (i * gw + j) * 4);
    R[(i * gw + j) * 4 + 3] = 1 - smooth(...HOME_FADE, Math.hypot(lat - home.lat, (lon - home.lon) * Math.cos((lat + home.lat) / 2 * RAD)) * 111200);
  }
  const O = C.out, cw = C.w, c4 = [0, 0, 0, 0];
  for (let i = 0; i < H; i++) {
    const y = Math.min(C.h - 1.001, Math.max(0, C.row(box.south + (i + 0.5) / H * (box.north - box.south)))), r = Math.floor(y), fy = y - r, gi = Math.floor(i / K), gy = i / K - gi;
    for (let j = 0; j < W; j++) {
      const x = Math.min(cw - 1.001, Math.max(0, C.col(box.west + (j + 0.5) / W * (box.east - box.west)))), q = Math.floor(x), fx = x - q, k = (r * cw + q) * 4, dn = cw * 4;
      const wa = (1 - fx) * (1 - fy), wb = fx * (1 - fy), wc = (1 - fx) * fy, wd = fx * fy;
      for (let c = 0; c < 3; c++) c4[c] = toLin[O[k + c]] * wa + toLin[O[k + 4 + c]] * wb + toLin[O[k + dn + c]] * wc + toLin[O[k + dn + 4 + c]] * wd;
      const gj = Math.floor(j / K), gx = j / K - gj, a = (gi * gw + gj) * 4, up = gw * 4, o = (i * W + j) * 4;
      const at = (c) => (R[a + c] * (1 - gx) + R[a + 4 + c] * gx) * (1 - gy) + (R[a + up + c] * (1 - gx) + R[a + up + 4 + c] * gx) * gy, near = at(3);
      for (let c = 0; c < 3; c++) data[o + c] = linToSrgb(albedoOf(c4[c] * at(c), HOME_GAIN[c], near));
      data[o + 3] = Math.round(O[k + 3] * wa + O[k + 7] * wb + O[k + dn + 3] * wc + O[k + dn + 7] * wd);
    }
  }
  const made = { box, size: n, heights, slopes: slope, colour: { width: W, height: H, data } };
  return every ? { box, ...fewerPosts(made, every) } : made;
}
