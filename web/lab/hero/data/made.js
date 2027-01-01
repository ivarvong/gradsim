// A region made on the way: what loadHeroWorld gives for a baked place, worked out from the country's own files for a square about
// the aircraft, wherever its ground has been made. The heights are the posts the wheels feel (web/country.js); what stands on
// them comes from ESA WorldCover (bake/country_cover.py): trees by their share of every arc second, and what the rest of it is.
//
// The square moves with the aircraft (renderer.js follow). Its posts and cells are the arc seconds of the whole globe, counted from the
// equator and Greenwich (`i0`, `j0`), and a tree is drawn from the number of its cell (veg/place.js): the same tree stands in the same
// place in every square that holds it, so a move shows only at the far edge. Pure but for the fetches; runs in a worker
// (gfx/jobkinds.js "made").
import { parseCountry, tileFile, unpackTile, gunzip, NOT_MADE } from "../../../country.js";
import { parseTile } from "../../../world.js";
import { terrainMaps } from "../terrain-maps.js";
import { makeFrame } from "./frame.js";
import { noFine } from "./region.js";
import { noise2, canopyBytes } from "../veg/place.js";
import { unpackRoads, roadMap, FINE } from "./road-map.js";
import { placeHouses } from "./houses.js";

/** Cells along a side: a quarter of a degree, as a baked region. The square is moved in whole blocks of STEP cells, so that the trees' tiles stay whole, once the aircraft is DRIFT of them from its middle. */
export const SIDE = 900, STEP = 16, DRIFT = 11;
const HOUR = 3600;
/** The square about a place: { south, west } in arc seconds, whole blocks. */
export const squareAt = (lat, lon) => { const s = (v) => Math.round((v * HOUR - SIDE / 2) / STEP) * STEP; return { south: s(lat), west: s(lon) }; };
/** Whether the aircraft has gone far enough from the middle for another square. */
export const left = (q, lat, lon) => Math.abs(lat * HOUR - q.south - SIDE / 2) > DRIFT * STEP || Math.abs(lon * HOUR - q.west - SIDE / 2) > DRIFT * STEP;

/** bake/country_cover.py `pack` undone: SIDE x SIDE bytes, row 0 south. */
export function unpackCover(d) {
  if (d.length !== SIDE * SIDE) throw new Error("a cover tile has the wrong length");
  const out = new Uint8Array(d);
  for (let i = 0; i < SIDE; i++) for (let j = 1, k = i * SIDE + 1; j < SIDE; j++, k++) out[k] = out[k - 1] + d[k];
  return out;
}
// The low half of a cover byte (bake/country_cover.py KINDS) as the land cover's classes (NLCD), which is what the parts ask for.
const CLASS = [71, 82, 22, 52, 31, 11, 95, 12, 31], TREES = 41, WATER = 11;
/** How tall a wood is, m, by where it is: there is no lidar of the whole country here. CHOSEN from the forest inventory's site heights: closed eastern hardwoods, the Rockies' lodgepole, the Sierra and the coast, the dry basins between. */
export function woodHeight(lat, lon, height) {
  if (lon > -97) return lat > 46 ? 16 : 20;
  if (lon < -118.5) return height > 300 ? 26 : 16;
  return height > 1500 ? 15 : 9;
}
/** How much of a wood is evergreen, in stands of them, [1] unused, and elsewhere (canopy.groundShare 0, 2, 3): the West's woods are pine, fir and spruce, the East's broadleaved with pine among them. CHOSEN from the forest inventory's forest-type groups. */
export const evergreens = (lat, lon) => (lon < -103 ? [1, 0.97, 0.93, 0.93] : lon < -94 ? [0.3, 0.1, 0.04, 0.02] : [0.42, 0.15, 0.06, 0.02]);
/** Under a runway the drawn ground is pressed down this far (m), this far round it: the pavement is a mesh of its own (world/country-airport.js) and lies on the ground the wheels feel, whose posts are 30 m apart. */
const PRESS = 0.6, ROUND = 45, FREE = 75, FREE_END = 300;

/**
 * { south, west, roads (road-map.js) and houses (houses.js), or null, terrain, canopy, landcover, maps, woods }: `terrain`, `canopy` and `landcover` as loadHeroWorld's (without geoidAt: `lattice`), `maps` as
 * terrain-maps.js, `woods` their texture (veg/place.js canopyBytes). Null where part of the square's ground has not been made.
 * input: { country (files.js COUNTRY, its `base` a whole URL), south, west (arc seconds), origin [lat, lon] }.
 */
export async function buildMade(input, { fetchBytes = async (u) => { const r = await fetch(u); if (!r.ok) throw new Error(`${u}: HTTP ${r.status}`); return r.arrayBuffer(); } } = {}) {
  const { country, south, west, origin } = input, { base } = country, text = (b) => JSON.parse(new TextDecoder().decode(b)), n = SIDE + 1;
  const [index, picture, airports] = await Promise.all([fetchBytes(base + country.index).then(parseCountry), fetchBytes(base + country.picture).then(text), fetchBytes(base + country.airports).then(text)]);
  const cell = HOUR / index.perDegree, r0 = Math.floor(south / cell), r1 = Math.floor((south + SIDE - 1) / cell), c0 = Math.floor(west / cell), c1 = Math.floor((west + SIDE - 1) / cell), cells = [];
  for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
    const key = r + "," + c, f = index.cells.get(key);
    if (f === NOT_MADE || (f && !picture.cover?.[key])) return null;
    cells.push({ r, c, ground: f && base + tileFile(r, c, f), cover: f && base + picture.cover[key], roads: f && picture.roads?.[key] && base + picture.roads[key] });      // (no file: open water, at the geoid)
  }
  if (!cells.some((q) => q.ground)) return null;
  const heights = new Float32Array(n * n), cover = new Uint8Array(SIDE * SIDE).fill(5), tiles = [], lines = [];
  await Promise.all(cells.map(async (q) => {
    if (!q.ground) return;
    const [tile, kinds, roads] = await Promise.all([fetchBytes(q.ground).then((b) => gunzip(new Uint8Array(b))).then((b) => parseTile(unpackTile(b).buffer)), fetchBytes(q.cover).then((b) => gunzip(new Uint8Array(b))).then(unpackCover),
      q.roads ? fetchBytes(q.roads).then((b) => gunzip(new Uint8Array(b))).then(unpackRoads) : []]);
    tiles.push(tile);
    const oi = q.r * cell - south, oj = q.c * cell - west;      // the tile's first post in the square
    if (roads.length) lines.push({ i: oi, j: oj, roads });
    for (let i = Math.max(0, oi); i <= Math.min(SIDE, oi + cell); i++) for (let j = Math.max(0, oj); j <= Math.min(SIDE, oj + cell); j++) heights[i * n + j] = tile.height(i - oi, j - oj);
    for (let i = Math.max(0, oi); i < Math.min(SIDE, oi + cell); i++) { const a = Math.max(0, oj), b = Math.min(SIDE, oj + cell); cover.set(kinds.subarray((i - oi) * SIDE + a - oj, (i - oi) * SIDE + b - oj), i * SIDE + a); }
  }));
  // The geoid over the square: the lattice of the tile nearest its middle, whose edge values reach on into the sea's.
  const mid = [(south + SIDE / 2) / HOUR, (west + SIDE / 2) / HOUR], near = tiles.sort((a, b) => Math.hypot(a.south + 0.125 - mid[0], a.west + 0.125 - mid[1]) - Math.hypot(b.south + 0.125 - mid[0], b.west + 0.125 - mid[1]));
  const at = (la, lo) => (near.find((t) => la >= t.south - 1e-9 && la <= t.south + 0.25 + 1e-9 && lo >= t.west - 1e-9 && lo <= t.west + 0.25 + 1e-9) ?? near[0]).geoid(la, lo), L = 9, lattice = new Float32Array(L * L);
  for (let a = 0; a < L; a++) for (let b = 0; b < L; b++) lattice[a * L + b] = at((south + a / (L - 1) * SIDE) / HOUR, (west + b / (L - 1) * SIDE) / HOUR);
  const geoidAt = latticeAt(lattice, L);
  for (const q of cells) if (!q.ground) {
    const oi = q.r * cell - south, oj = q.c * cell - west, has = (r, c) => cells.some((o) => o.ground && o.r === r && o.c === c);
    // (A post on the edge of a tile that is there is that tile's.)
    for (let i = Math.max(0, oi + (has(q.r - 1, q.c) ? 1 : 0)); i <= Math.min(SIDE, oi + cell - (has(q.r + 1, q.c) ? 1 : 0)); i++) for (let j = Math.max(0, oj + (has(q.r, q.c - 1) ? 1 : 0)); j <= Math.min(SIDE, oj + cell - (has(q.r, q.c + 1) ? 1 : 0)); j++) heights[i * n + j] = geoidAt(i / SIDE, j / SIDE);
  }

  const frame = makeFrame(...origin), step = 1 / HOUR, [x0, , z0] = frame.toW(south / HOUR, west / HOUR), dx = step * frame.mEast, dz = -step * frame.mNorth;
  const terrain = { rows: n, cols: n, heights, x0, z0, dx, dz, geoid: lattice.reduce((a, b) => a + b, 0) / lattice.length };
  // ---- what stands on it
  const canopy = { rows: SIDE, cols: SIDE, height: new Float32Array(SIDE * SIDE), cover: new Float32Array(SIDE * SIDE), groundShare: new Uint8Array(SIDE * SIDE).fill(1), water: new Uint8Array(SIDE * SIDE), row0: "south", calibration: { evergreen_by_share_level: evergreens(mid[0], mid[1]) }, x0: x0 + dx / 2, z0: z0 + dz / 2, dx, dz, i0: south, j0: west, assumed: "height by region" };
  const classes = new Uint8Array(n * n), tall = woodHeight(mid[0], mid[1], heights[(n * n) >> 1]);
  const hash = (a, b) => { let h = Math.imul(a | 0, 374761393) ^ Math.imul(b | 0, 668265263); h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
  for (let i = 0, k = 0; i < SIDE; i++) for (let j = 0; j < SIDE; j++, k++) {
    const share = (cover[k] >> 4) / 15, kind = CLASS[cover[k] & 15], gi = south + i, gj = west + j;
    classes[i * n + j] = share > 0.5 ? TREES : kind;
    let c = share * 0.9;
    // Streets and gardens have trees too small for a 10 m map to call trees: one cell in five of a town.
    if (kind === 22 && share < 0.3 && hash(gi, gj) < 0.2) c = Math.max(c, 0.3);
    if (kind === WATER && share < 0.5) { canopy.water[k] = 255; continue; }
    if (c < 0.08) continue;
    // Stands of a few hundred metres, older and younger, and cell by cell a little of either.
    const stand = noise2(gj / 14, gi / 14, 5) * 0.7 + noise2(gj / 4, gi / 4, 9) * 0.3;
    canopy.cover[k] = c; canopy.height[k] = (share > 0.5 ? tall : tall * 0.7) * (0.62 + 0.62 * stand) * (0.9 + 0.2 * hash(gj, gi));
    canopy.groundShare[k] = stand > 0.74 ? 0 : 2;       // where the evergreens stand together
  }
  for (let i = 0; i < n; i++) classes[i * n + SIDE] = classes[i * n + SIDE - 1];
  classes.copyWithin(SIDE * n, (SIDE - 1) * n, SIDE * n);
  // ---- the runways: the ground pressed down under them, no tree beside them or before their ends
  const strips = [];      // [ax, az, ux, uz, length, half width], m: where no blade of grass grows
  for (const a of airports) for (const rw of a.runways) {
    const P = frame.toW(rw.ends[0].lat, rw.ends[0].lon), Q = frame.toW(rw.ends[1].lat, rw.ends[1].lon), far = FREE_END + 60;
    const [lx, hx] = [Math.min(P[0], Q[0]) - far, Math.max(P[0], Q[0]) + far], [lz, hz] = [Math.min(P[2], Q[2]) - far, Math.max(P[2], Q[2]) + far];
    if (hx < x0 || lx > x0 + SIDE * dx || hz < z0 + SIDE * dz || lz > z0) continue;
    const L = Math.hypot(Q[0] - P[0], Q[2] - P[2]), u = [(Q[0] - P[0]) / L, (Q[2] - P[2]) / L], half = rw.width_ft * 0.3048 / 2;
    strips.push([P[0], P[2], ...u, L, half]);
    for (let i = Math.max(0, Math.floor((hz - z0) / dz)); i <= Math.min(SIDE, (lz - z0) / dz); i++) for (let j = Math.max(0, Math.floor((lx - x0) / dx)); j <= Math.min(SIDE, (hx - x0) / dx); j++) {
      const x = x0 + j * dx - P[0], z = z0 + i * dz - P[2], s = x * u[0] + z * u[1], d = Math.abs(x * u[1] - z * u[0]);
      if (s > -ROUND && s < L + ROUND && d < half + ROUND) heights[i * n + j] -= PRESS;
      if (s > -FREE_END && s < L + FREE_END && d < half + FREE && i < SIDE && j < SIDE) { const k = i * SIDE + j; canopy.cover[k] = canopy.height[k] = 0; if (classes[i * n + j] === TREES) classes[i * n + j] = 71; }
    }
  }
  lines.sort((a, b) => a.i - b.i || a.j - b.j);
  const map = lines.length ? roadMap(lines, SIDE, dx, -dz) : null, roads = map && { ...map, x0: x0 + dx / FINE / 2, z0: z0 + dz / FINE / 2, dx: dx / FINE, dz: dz / FINE };
  const lift = (x, z) => { const a = Math.min(SIDE - 1e-3, Math.max(0, x / dx)), b = Math.min(SIDE - 1e-3, Math.max(0, z / -dz)), j = a | 0, i = b | 0, u = a - j, v = b - i, k = i * n + j; return (heights[k] * (1 - u) + heights[k + 1] * u) * (1 - v) + (heights[k + n] * (1 - u) + heights[k + n + 1] * u) * v; };
  const clear = (i, j) => { const x = x0 + (j + 0.5) * dx, z = z0 + (i + 0.5) * dz; return !strips.some(([ax, az, ux, uz, L, half]) => { const s = (x - ax) * ux + (z - az) * uz; return s > -250 && s < L + 250 && Math.abs((x - ax) * uz - (z - az) * ux) < half + 70; }); };
  const houses = map && placeHouses({ lines, map: map.levels[0], side: SIDE, built: (i, j) => CLASS[cover[i * SIDE + j] & 15] === 22 && clear(i, j), ground: lift, south, west, mx: dx, mz: -dz });
  return { south, west, roads, houses, woods: await canopyBytes(canopy), terrain, canopy, landcover: { rows: n, cols: n, classes }, lattice, strips, maps: terrainMaps({ terrain, fine: noFine(terrain), canopy }) };
}
/** Bilinear over an L x L lattice at (a, b), each 0..1. */
export const latticeAt = (v, L = Math.sqrt(v.length)) => (a, b) => {
  const p = Math.min(Math.max(a, 0), 1) * (L - 1), q = Math.min(Math.max(b, 0), 1) * (L - 1), i = Math.min(p | 0, L - 2), j = Math.min(q | 0, L - 2), y = p - i, x = q - j, k = i * L + j;
  return (v[k] * (1 - x) + v[k + 1] * x) * (1 - y) + (v[k + L] * (1 - x) + v[k + L + 1] * x) * y;
};
