// The flight's files, asked for before the code that reads them is there. Left to themselves the loaders wait for one
// another (the manifest, then the terrain, then the renderer's modules, then the far field, then the airport), and on a
// connection with 60 ms to the server the wire stood idle for longer than it carried anything. `askForFlight` names
// what the first picture needs and starts it all at once; what comes in behind that picture follows when the first
// files are down, so that it takes nothing from them. A loader then asks bytes(url) and is given the download already
// under way, or a new one where nobody asked early (another page, a test, a file that failed).
//
// What counts as first is checked against a budget: web/gfx/load-budget.data.js, test/load-budget.test.mjs.
const asked = new Map();
const key = (url) => new URL(url, globalThis.location?.href ?? "http://localhost/").href;
const read = async (url, o) => { const r = await fetch(url, o); if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`); return r.arrayBuffer(); };

/** Start downloading `url` now, once. */
function ask(url, priority) {
  const k = key(url);
  if (!asked.has(k)) { const p = read(url, priority ? { priority } : undefined); p.catch(() => asked.delete(k)); asked.set(k, p); }
  return asked.get(k);
}
// The large files have one reader each: handed over, they are not kept (a phone's page has 350 MB in all, lab/hero/fit.js).
const ONCE = /\.(webp|png|wasm)$|simobj|simbld|canopy-|\.land\.gz$/;
/** The file's bytes: the download under way, or one started here (`priority`: "low" for what a picture does not wait for). */
export function bytes(url, priority = null) {
  const k = key(url), p = asked.get(k), o = priority ? { priority } : undefined;
  if (p && ONCE.test(k)) asked.delete(k);
  return p ? p.catch(() => read(url, o)) : read(url, o);
}
export const json = async (url) => JSON.parse(new TextDecoder().decode(await bytes(url)));
/** A JSON file asked for now and kept for whoever wants it next (index.html: the manifest that names the rest). */
export const askJson = async (url, priority) => JSON.parse(new TextDecoder().decode(await ask(url, priority)));
/** Let go of what was asked early (once the world is in: nothing reads it again). */
export const forget = () => asked.clear();
const flights = new Map();

/** What the first picture is drawn from, by its name in the world's manifest. */
export const FIRST = ["terrain", "ephemeris", "fine_terrain", "landcover", "canopy", "water", "roads", "imagery", "airport_surfaces"];
/** What finish() (lab/hero/renderer.js) brings in behind it. */
export const THEN = ["objects", "buildings", "streets"];
/**
 * The ground of the whole country (web/country.js, bake/country.py `publish`, which names these): the index of its tiles,
 * the continent's coarse tile under what has not been made, and the tile under each world's own start. `home`: the squares that
 * are in `base` (south, west, north, east, by row and column); the others are at `far` (country.js landAt). Every file is named by what is in it. An index is kept for as long as a flight flown over it should replay.
 */
export const COUNTRY = { base: "world/country/", index: "country-e95c874609c5c922.simland", coarse: "world/conus/conus-180s-229b9c4d414e.simtile.bin",
  before: ["country-096cfe579dc04142.simland"],      // (to January 2: HPN's 30 squares alone; flight-page.js, a link to a flight of then)
  home: [162, -298, 166, -293], far: "https://gradsim-land.ivar.workers.dev/",
  picture: "picture-e0f175bee3f5.json", airports: "airports-4bc78ca1149b.json",   // what is drawn of it (lab/hero/data/near.js, world/country-airport.js)
  under: { "world/": "164_-295-e9d6638704eb4b0a.land.gz" } };
const BAKED = "lab/hero/world/baked/";   // of Westchester's own photograph: only a surveyed airport reads them

/** The directory of the world a flight is in: { base, start } (regions.json; Westchester without a place). */
export function flightWorld(place, regions) {
  const r = place ? regions?.regions.find((x) => x.id === place) : null;
  if (!r || !r.modes.includes("flight") || !r.start) return { base: "world/", start: null };
  const k = r.manifest.lastIndexOf("/");
  return { base: k < 0 ? "world/" : "world/" + r.manifest.slice(0, k + 1), start: r.start };
}

/** The region a flight can be flown in whose start is nearest to a place: its id. */
export function nearestWorld(regions, { lat, lon }) {
  const far = (r) => Math.hypot(r.focus.lat - lat, (r.focus.lon - lon) * Math.cos(lat * Math.PI / 180));
  return regions.regions.filter((r) => r.modes.includes("flight")).reduce((a, b) => (far(b) < far(a) ? b : a)).id;
}

/** Ask for a flight's files (`base`: flightWorld's), once. A file that fails is left to the loader that needs it. */
export function askForFlight(base, vehicle = "c172") { if (!flights.has(base)) flights.set(base, askAll(base, vehicle)); return flights.get(base); }
async function askAll(base, vehicle) {
  const first = [ask("sim.wasm")], baked = [];
  if (vehicle === "c172" && COUNTRY.under[base]) first.push(...[COUNTRY.base + COUNTRY.index, COUNTRY.coarse, COUNTRY.base + COUNTRY.under[base]].map((f) => ask(f)));
  const far = askJson(base + "farfield.json").then((f) => Promise.all([f.tiers.inner.heights, f.tiers.outer.heights, f.tiers.inner.colour, f.tiers.outer.colour, f.detail.file].map((n) => ask(`${base}${f.dir}/${n}`))));
  const world = await askJson(base + "world.json");
  for (const k of FIRST) if (world[k]) first.push(ask(base + world[k].file));
  if (world.airport_surfaces) for (const n of ["water-naip", "apron-naip"]) baked.push(askJson(BAKED + n + ".json").then((m) => ask(BAKED + m.file)));
  await Promise.allSettled([...first, far, ...baked]);
  for (const k of THEN) if (world[k]) ask(base + world[k].file, "low");
  // The trees' two photograph maps, by their manifest (the name is lab/hero/veg/vegmap.js's own where Westchester's world has none). No other
  // place has them: there the trees stand by the land cover, and a name asked for would be a 404.
  const name = world.vegmap?.file ?? (base === "world/" ? (await import("./lab/hero/veg/vegmap.js")).VEGMAP_MANIFEST : null);
  if (!name) return;
  const veg = await askJson(base + name, "low");
  for (const m of [veg.runtime, veg.runtime_ndvi]) if (m) ask(base + m.file, "low");
}
