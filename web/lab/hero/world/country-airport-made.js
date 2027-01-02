// A country airport as numbers, for country-airport.js: made in a worker (gfx/jobkinds.js "countryairport") from its record
// and the country's own tiles, so that the pavement drawn is the ground the wheels feel.
import { parseCountry, landAt, tileFile, unpackTile, gunzip } from "../../../country.js";
import { parseTile } from "../../../world.js";
import { setOrigin, makeFrame } from "../data/frame.js";

/** (x, z) in W -> the height of the ground there, m above the ellipsoid, from raw tiles; 0 where none reaches. */
export function sampler(tiles, frame) {
  const read = tiles.map((t) => parseTile(t));
  return (x, z) => {
    const [lat, lon] = frame.toGeo(x, z), t = read.find((q) => lat >= q.south && lon >= q.west && lat <= q.south + (q.rows - 1) * q.step && lon <= q.west + (q.cols - 1) * q.step);
    return t ? t.ground(lat, lon).height : 0;
  };
}

/** { country (files.js COUNTRY, its `base` a whole URL), airport, origin, maxTexture } -> { airport (data/objects.js's, its pavement worked out), tiles (the raw tiles it stands on) }. */
export async function airportOf({ country, airport, origin, maxTexture }, fetchBytes = async (u) => { const r = await fetch(u); if (!r.ok) throw new Error(`${u}: HTTP ${r.status}`); return r.arrayBuffer(); }) {
  const frame = setOrigin(makeFrame(...origin)), index = parseCountry(await fetchBytes(country.base + country.index)), per = index.perDegree, room = 0.01;
  const ends = airport.runways.flatMap((r) => r.ends), of = (k) => ends.map((e) => e[k]), cells = [];
  for (let r = Math.floor((Math.min(...of("lat")) - room) * per); r <= Math.floor((Math.max(...of("lat")) + room) * per); r++)
    for (let c = Math.floor((Math.min(...of("lon")) - room) * per); c <= Math.floor((Math.max(...of("lon")) + room) * per); c++) cells.push([r, c]);
  const tiles = await Promise.all(cells.map(async ([r, c]) => unpackTile(await gunzip(new Uint8Array(await fetchBytes(landAt(country, tileFile(r, c, index.cells.get(r + "," + c))))))).buffer));
  const ground = sampler(tiles, frame), manifest = { airports: [airport] };
  const { loadHeroObjects } = await import("../data/objects.js"), { loadAirportData } = await import("./airport-data.js"), { pavementNumbers } = await import("./airport-pavement-made.js");
  const made = await loadHeroObjects("", { only: ["airport"], manifest, paintSpec: null, fetchBytes, groundAt: (lat, lon) => { const [x, , z] = frame.toW(lat, lon); return ground(x, z); } });
  made.airport.pavements.made = pavementNumbers(made.airport.pavements, await loadAirportData({ objects: made, manifest }), ground, maxTexture);
  return { airport: made.airport, tiles };
}
