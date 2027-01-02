// The ground between the airports, near the aircraft: a box half a degree on a side with 27 m heights and a 22 by 39 m picture,
// made where the aircraft is from the country's tiles (web/country.js: the ground its wheels feel; bake/country_colour.py:
// Sentinel-2). The far field's own maps are 164 m heights and 500 m colour, which is right for the horizon and a blur
// under a Cessna. The layout is data/farfield.js's (row 0 south, one 2048^2 height map, one 1920 x 1440 colour map), so
// globe.js puts it in layers of the same arrays. Pure but for the fetches; runs in a worker (gfx/jobkinds.js "nearbox").
import { parseCountry, landAt, tileFile, unpackTile, gunzip, NOT_MADE } from "../../../country.js";
import { parseTile } from "../../../world.js";
import { slopes } from "./farfield.js";
import { fewerPosts } from "./fartravel.js";

/** The box's side and the grid its corners keep to, degrees: an aircraft is never less than 0.15 from an edge, 12 km east or west. */
export const SPAN = 0.5, GRID = 0.125, KEEP = 0.1;
/** Under a runway the drawn ground is pressed down this far (m), this far round it: 27 m posts of a sloping field stand
 *  a few decimetres above the pavement's own mesh, which lies on the ground the wheels feel (world/country-airport.js). */
const PRESS = 0.6, ROUND = 45;

const snap = (v) => Math.round((v - SPAN / 2) / GRID) * GRID;
export const nearBox = (lat, lon) => { const s = snap(lat), w = snap(lon); return { south: s, west: w, north: s + SPAN, east: w + SPAN }; };
/** Whether the aircraft has gone so far from the box's middle that another fits better (a little past half a grid step: no flutter). */
export const outgrown = (b, lat, lon) => Math.abs(lat - b.south - SPAN / 2) > KEEP || Math.abs(lon - b.west - SPAN / 2) > KEEP;

/**
 * Build a box: as fartravel.js buildBox gives it, the colour albedo in sRGB bytes and the share of water in alpha. Null
 * where any of its ground or picture has not been made: the far field stays there. Where the index has no tile it is open sea.
 * input: { country (files.js COUNTRY, its `base` a whole URL), box, every?, sharp? }: every k-th post of the maps, and with `sharp` the colour whole beside them.
 */
export async function buildNear(input, { fetchBytes = async (u) => { const r = await fetch(u); if (!r.ok) throw new Error(`${u}: HTTP ${r.status}`); return r.arrayBuffer(); }, decode } = {}) {
  decode ??= (await import("./world.js")).decodeRGBA;
  const { box, every } = input, { base, index: file, picture: shown, airports: fields } = input.country, text = (b) => JSON.parse(new TextDecoder().decode(b));
  const [index, picture, airports] = await Promise.all([fetchBytes(base + file).then(parseCountry), fetchBytes(base + shown).then(text), fetchBytes(base + fields).then(text)]);
  const per = index.perDegree, r0 = Math.floor(box.south * per + 1e-9), r1 = Math.ceil(box.north * per - 1e-9) - 1, c0 = Math.floor(box.west * per + 1e-9), c1 = Math.ceil(box.east * per - 1e-9) - 1;
  const cells = [];
  for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
    const key = r + "," + c, f = index.cells.get(key);
    if (f === NOT_MADE || (f && !picture.cells[key])) return null;
    cells.push(f ? { r, c, ground: landAt(input.country, tileFile(r, c, f)), image: landAt(input.country, picture.cells[key]) } : { r, c });
  }
  if (!cells.some((q) => q.ground)) return null;
  const n = 2048, W = 1920, H = 1440, heights = new Float32Array(n * n), data = new Uint8Array(W * H * 4), gain = picture.gain;
  // Every byte of a channel to what the renderer calls albedo (its photographs' level is higher than what the ground reflects).
  const level = gain.map((g) => Uint8Array.from({ length: 256 }, (_, k) => { const s = k / 255, l = Math.min(1, g * (s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4)); return Math.round(255 * (l <= 0.0031308 ? 12.92 * l : 1.055 * l ** (1 / 2.4) - 0.055)); }));
  const sea = [18, 38, 52, 255], tiles = [], level0 = () => { let sum = 0; for (const t of tiles) sum += t.geoid(t.south + 0.125, t.west + 0.125); return sum / tiles.length; };      // (its colour in sRGB bytes: clear deep water, CHOSEN)
  const fill = async ({ r, c, ground, image }) => {
    const [tile, img] = !ground ? [] : await Promise.all([fetchBytes(ground).then((b) => gunzip(new Uint8Array(b))).then((b) => parseTile(unpackTile(b).buffer)), fetchBytes(image).then(decode)]);
    const south = r / per, west = c / per, still = ground ? 0 : level0(); if (ground) tiles.push(tile);
    const span = (from, to, size) => [Math.max(0, Math.ceil(from * size - 0.5)), Math.min(size - 1, Math.ceil(to * size - 0.5) - 1)];
    const [i0, i1] = span((south - box.south) / SPAN, (south + 1 / per - box.south) / SPAN, n), [j0, j1] = span((west - box.west) / SPAN, (west + 1 / per - box.west) / SPAN, n);
    for (let i = i0; i <= i1; i++) { const lat = box.south + (i + 0.5) / n * SPAN; for (let j = j0; j <= j1; j++) heights[i * n + j] = ground ? tile.ground(lat, box.west + (j + 0.5) / n * SPAN).height : still; }
    // The picture's pixels are the box's, whole: a cell is 960 x 720 of them, row 0 north.
    const x0 = Math.round((west - box.west) / SPAN * W), y0 = Math.round((south - box.south) / SPAN * H), w = img?.width ?? W / 2, h = img?.height ?? H / 2;
    for (let y = Math.max(0, y0); y < Math.min(H, y0 + h); y++) for (let x = Math.max(0, x0); x < Math.min(W, x0 + w); x++) {
      const o = (y * W + x) * 4; if (!img) { data.set(sea, o); continue; }
      const q = ((h - 1 - (y - y0)) * w + x - x0) * 4;
      for (let k = 0; k < 3; k++) data[o + k] = level[k][img.data[q + k]];
      data[o + 3] = img.data[q + 3];
    }
  };
  await Promise.all(cells.filter((q) => q.ground).map(fill)); await Promise.all(cells.filter((q) => !q.ground).map(fill));
  const slope = slopes(heights, n, box);
  // The ground pressed down under the runways.
  const M = 111320, my = SPAN * M / n;
  for (const a of airports) for (const rw of a.runways) {
    const [p, q] = rw.ends, cl = Math.cos(p.lat * Math.PI / 180), xy = (e) => [(e.lon - box.west) * M * cl, (e.lat - box.south) * M], P = xy(p), Q = xy(q), L = Math.hypot(Q[0] - P[0], Q[1] - P[1]), u = [(Q[0] - P[0]) / L, (Q[1] - P[1]) / L];
    const mx = my * cl, reach = rw.width_ft * 0.3048 / 2 + ROUND, lo = [Math.min(P[0], Q[0]) - reach, Math.min(P[1], Q[1]) - reach], hi = [Math.max(P[0], Q[0]) + reach, Math.max(P[1], Q[1]) + reach];
    for (let i = Math.max(0, Math.floor(lo[1] / my)); i <= Math.min(n - 1, hi[1] / my); i++) for (let j = Math.max(0, Math.floor(lo[0] / mx)); j <= Math.min(n - 1, hi[0] / mx); j++) {
      const x = (j + 0.5) * mx - P[0], y = (i + 0.5) * my - P[1], s = x * u[0] + y * u[1], d = Math.abs(x * u[1] - y * u[0]);
      if (s > -ROUND && s < L + ROUND && d < reach) heights[i * n + j] -= PRESS;
    }
  }
  const made = fewerPosts({ size: n, heights, slopes: slope, colour: { width: W, height: H, data } }, every ?? { heights: 1, slopes: 1, colour: 1 });
  const half = (a) => { const o = new Float16Array(a.length); o.set(a); return o; };
  return { box, heights: half(made.heights), slopes: half(made.slopes), colour: made.colour, sharp: input.sharp && made.colour.data !== data ? { width: W, height: H, data } : null };
}
