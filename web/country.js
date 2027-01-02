// The whole country's ground, for the host: which tile covers a place, what its file is called, and how it unpacks to the
// bytes the core reads. The core (core/src/country.rs) reads the same index and the same tiles and decides what the
// ground is; this module only fetches, and answers the page's own questions (where to draw a mark, where a glide path is).
// bake/country.py writes both kinds of file. No DOM.
import { parseTile } from "./world.js";

const HEAD = 64 + 4 * 6 * 6;

/** The index file, read: `{ root, perDegree, cells }`; `cells` maps "row,column" to a fingerprint in hex. */
export function parseCountry(buffer) {
  const dv = new DataView(buffer), hex = (at) => dv.getBigUint64(at, true).toString(16).padStart(16, "0");
  if (new TextDecoder().decode(new Uint8Array(buffer, 0, 8)) !== "SIMLAND1") throw new Error("not a country's index");
  const n = dv.getUint32(12, true), first = 48 + 4 * dv.getUint32(40, true) * dv.getUint32(44, true);
  if (buffer.byteLength !== first + 12 * n + 8) throw new Error("the country's index has the wrong length");
  const cells = new Map();
  for (let i = 0, at = first; i < n; i++, at += 12) cells.set(dv.getInt16(at, true) + "," + dv.getInt16(at + 2, true), hex(at + 4));
  return { root: hex(buffer.byteLength - 8), perDegree: dv.getUint32(8, true), cells };
}

/** The file of a tile, by its cell and its fingerprint: a tile made again is another file. */
export const tileFile = (row, column, fingerprint) => `${row}_${column}-${fingerprint}.land.gz`;

/**
 * Where a square's file is. The squares around HPN come with the site; every other is on a host of its own (`far`, land/README.md), which a
 * release of the site never sends again. `country`: files.js COUNTRY. `file`: `<row>_<column>-...`, of any kind.
 */
export function landAt({ base, far = null, home = null }, file) {
  const [r, c] = far && home ? file.match(/^(-?\d+)_(-?\d+)-/).slice(1).map(Number) : [];
  return (r === undefined || (r >= home[0] && c >= home[1] && r <= home[2] && c <= home[3]) ? base : far) + file;
}

/** No tile has this fingerprint: the cell is land and has not been made. */
export const NOT_MADE = "0".repeat(16);

/** The core's bytes of a tile from its packed ones, after gzip (bake/country.py `pack`). */
export function unpackTile(packed) {
  const n = new DataView(packed.buffer, packed.byteOffset).getUint32(8, true), posts = n * n;
  if (packed.length !== HEAD + 8 + 2 * posts) throw new Error("a packed tile has the wrong length");
  const out = new Uint8Array(HEAD + 2 * posts + 8), heights = new Uint16Array(posts);
  const low = packed.subarray(HEAD + 8, HEAD + 8 + posts), high = packed.subarray(HEAD + 8 + posts);
  for (let i = 0, k = 0; i < n; i++) for (let j = 0; j < n; j++, k++) {
    const z = low[k] | high[k] << 8, d = (z >>> 1) ^ -(z & 1);
    heights[k] = d + (i ? heights[k - n] + (j ? heights[k - 1] - heights[k - n - 1] : 0) : j ? heights[k - 1] : 0);
  }
  out.set(packed.subarray(0, HEAD)); out.set(new Uint8Array(heights.buffer), HEAD); out.set(packed.subarray(HEAD, HEAD + 8), HEAD + 2 * posts);
  return out;
}

export async function gunzip(bytes) {
  // A host may have undone the gzip already (Content-Encoding): the magic says.
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return bytes;
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
}

/**
 * The field called `name` ("KDXR", "DXR", "44N") among the country's airports, and the end to start from: { airport, runway, end,
 * other } as world.js runwayEnd gives a region's, its longest runway's first end. Null when it is not there.
 */
export function fieldOf(airports, name) {
  const plain = name.replace(/^K(?=[A-Z0-9]{3}$)/, ""), airport = airports.find((a) => a.id === name) ?? airports.find((a) => a.id === plain);
  const runway = airport?.runways.reduce((a, b) => (b.length_ft > a.length_ft ? b : a));
  return runway ? { airport: { name: airport.city, ...airport }, runway, end: runway.ends[0], other: runway.ends[1] } : null;
}

/**
 * The ground a flight needs, kept ahead of it. `fetchBytes(file)` resolves to an ArrayBuffer; `core` has had
 * `setCountry(index)`. `ahead` cells are kept loaded on every side of the aircraft and `keep` let go beyond.
 * What this does and when never changes the flight: the core refuses a step it has no ground for (GroundWanted), and
 * the page waits. It only decides whether the page ever has to.
 */
export class GroundStream {
  constructor(core, index, fetchBytes, { ahead = 1, keep = 2 } = {}) {
    this.core = core; this.index = index instanceof ArrayBuffer ? parseCountry(index) : index; this.fetchBytes = fetchBytes;
    this.ahead = ahead; this.keep = keep; this.pinned = []; this.indexBytes = index instanceof ArrayBuffer ? index : null; this.coarse = null; this.tiles = new Map(); this.coming = new Map(); this.bytes = 0; this.failed = null; this.again = 0;
  }
  cell(lat, lon) { const k = this.index.perDegree; return [Math.floor(lat * k), Math.floor(lon * k)]; }
  /** Whether a place is land that has been made ("land"), land that has not ("not made"), or open water ("sea"). */
  what(lat, lon) { const f = this.index.cells.get(this.cell(lat, lon).join()); return f === undefined ? "sea" : f === NOT_MADE ? "not made" : "land"; }
  /**
   * Bring one cell: resolves when the core has it. False for the sea and for ground that has not been made. What is brought
   * ahead of the flight gives way to the picture's own files; what the flight stands still for (`now`) does not.
   */
  bring(row, column, now = false) {
    const key = row + "," + column, fingerprint = this.index.cells.get(key);
    if (fingerprint === undefined || fingerprint === NOT_MADE) return Promise.resolve(false);
    if (this.tiles.has(key)) return Promise.resolve(true);
    if (!this.coming.has(key)) this.coming.set(key, (async () => {
      try {
        const packed = new Uint8Array(await this.fetchBytes(tileFile(row, column, fingerprint), now ? null : "low"));
        this.bytes += packed.length;
        const raw = unpackTile(await gunzip(packed));
        this.core.countryTile(raw);
        if (this.pins?.has(key)) this.pinned.push(raw);
        this.tiles.set(key, parseTile(raw.buffer)); this.failed = null;
        return true;
      } catch (e) { this.failed = e; throw e; } finally { this.coming.delete(key); }
    })());
    return this.coming.get(key);
  }
  /** The cells around a place, nearest first. Resolves when all have come. */
  around(lat, lon, reach = this.ahead) {
    const [r, c] = this.cell(lat, lon), want = [];
    for (let i = -reach; i <= reach; i++) for (let j = -reach; j <= reach; j++) want.push([r + i, c + j]);
    return Promise.all(want.sort((a, b) => Math.hypot(a[0] - r, a[1] - c) - Math.hypot(b[0] - r, b[1] - c)).map(([i, j]) => this.bring(i, j)));
  }
  /**
   * The ground a flight starts on and first flies over, kept for good: `metres` about a place. A reset is not a time to wait,
   * however far away the last flight ended (`home`). Resolves when it is here.
   */
  pin(lat, lon, metres, now = false) {
    const d = metres / 111320, e = d / Math.cos(lat * Math.PI / 180), [r0, c0] = this.cell(lat - d, lon - e), [r1, c1] = this.cell(lat + d, lon + e), all = [];
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) all.push([r, c]);
    this.pins = new Set(all.map(String));
    return Promise.all(all.map(([r, c]) => this.bring(r, c, now)));
  }
  /** Give the core the pinned ground again: call before a flight starts. */
  home() { for (const raw of this.pinned) this.core.countryTile(raw); this.at = null; }
  /** What another core needs to be over the same ground near home (gfx/jobkinds.js "approach"). */
  get same() { return { index: this.indexBytes, coarse: this.coarse, tiles: this.pinned }; }
  /** Call as the flight goes: brings what is near and lets go of what is far. Never waits; a failure is tried again after five seconds. */
  follow(lat, lon) {
    const at = this.cell(lat, lon).join();
    if (at === this.at && !(this.failed && performance.now() > this.again)) return;
    this.at = at; this.again = performance.now() + 5000;
    this.around(lat, lon).catch(() => {});
    const [r, c] = this.cell(lat, lon);
    for (const key of this.tiles.keys()) { const [i, j] = key.split(",").map(Number); if (!this.pins?.has(key) && (Math.abs(i - r) > this.keep || Math.abs(j - c) > this.keep)) this.tiles.delete(key); }
    this.core.keepGround(lat, lon, this.keep);
  }
  /** The core has refused a step: bring what it asked for. Resolves to whether all of it exists. */
  async wanted() { return (await Promise.all(this.core.wantedGround().map(([r, c]) => this.bring(r, c, true)))).every(Boolean); }
  /** `{ height, geoid }` at a place (m), or null where its tile is not here. */
  ground(lat, lon) { return this.tiles.get(this.cell(lat, lon).join())?.ground(lat, lon) ?? null; }
}

/** Put a core over the country: `same` from a GroundStream. */
export function overCountry(core, { index, coarse, tiles }) {
  core.setCountry(index);
  if (coarse) core.setCoarseTile(coarse);
  for (const t of tiles) core.countryTile(t);
}

/**
 * The country's ground under a flight that starts at a place, or null where it cannot be: a core from before it, or a start
 * that no tile has been made for. `country`: files.js COUNTRY; `fetchBytes(url, priority)`. Resolves when the flight can
 * start: the tiles within `metres` of the start are here. Those within `later` follow by themselves and are kept too.
 */
export async function openCountry(core, { country, lat, lon, fetchBytes, metres = 8000, later = 20000 }) {
  if (!core.hasCountry) return null;
  const [index, coarse] = await Promise.all([fetchBytes(country.base + country.index), fetchBytes(country.coarse)]);
  const stream = new GroundStream(core, index, (file, priority) => fetchBytes(landAt(country, file), priority));
  if (stream.what(lat, lon) !== "land") return null;
  stream.coarse = coarse; stream.file = country.index;
  overCountry(core, { index, coarse, tiles: [] });
  await stream.pin(lat, lon, metres, true);
  if (later > metres) stream.pin(lat, lon, later).catch(() => {});
  return stream;
}
