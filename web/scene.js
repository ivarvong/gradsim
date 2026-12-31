// A scene is a URL. This module is the contract the page and the Worker share: parse a query into one
// scene, or reject it; build the canonical query back. No DOM, no network. Coverage comes from the bake
// (`catalogFromWorld`), so a wider ephemeris or a new region is a data change, not a parser change.
//
// Kinds, and only these: "home" (the launcher), "flight", "observe", "orbit".
// A field that does not apply to the kind is absent. Illegal combinations are errors, never dropped.
//
// The query is how a scene starts. A flight may also carry any later instant in the fragment (`#s=`, state-url.js):
// `parseScene` takes the fragment as its third argument and puts what it says in `scene.state`. A fragment that
// cannot be this scene's state is `{ ok: false, error }` there: the scene still opens as the query starts it, and the
// page says why the state was not restored.

import { trainingLayers } from "./training.js";
import { fleet, aircraftFor } from "./aircraft/fleet.js";
import { decodeState, stateText, logText, summary, scenarioHash } from "./state-url.js";
import { orbitText, decodeOrbit, orbitSummary } from "./orbit-link.js";
import { decodeWx } from "./wx/blob.js";
import { wxScenarioText, WEATHER_DIRECTIVES } from "./wx/map.js";
import { PRESETS as WX_PRESETS, FIELDS as WX_FIELDS, presetWeather } from "./wx/presets.js";

/** The contract a built URL was written under (`v`). An absent `v` is 1; a later one is refused, not guessed at. */
export const URL_VERSION = 1;
/** The Cessna's scenario presets (README, "The Cessna 172P", Scenario): weather, the day and a failure. `scenario=<id>`. */
export const SCENARIOS = [
  { id: "calm", label: "Calm, standard day", text: "" },
  { id: "xwind", label: "10 kt crosswind", text: "wind surface 250 10\nwind 3000 270 15" },
  { id: "gusty", label: "Gusty 15G25 with turbulence", text: "wind surface 250 15\nwind 3000 270 22\ngusts 25 7\nturbulence 3 wind" },
  { id: "hot", label: "Hot and high: 40 C, 993 hPa", text: "day 993 25" },
  { id: "efato", label: "Engine failure after take-off (400 ft)", text: "fail engine above 400" },
];

const DAY = 86400000;
const FOV = { min: 1.5, max: 100 };
const TOKEN = /^[A-Za-z0-9_.,:+-]{1,64}$/;
const INSTANT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})Z$/;
const DECIMAL = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

/** Tool flags the page already understands. They ride along; they do not choose a kind by themselves
 *  except that a query of only these (no scene key) is the flight page, as those URLs always were. */
export const TOOL_KEYS = ["quality", "tier", "fps", "report", "bench", "count", "gpuTrace", "telemetry", "governor", "pace", "late", "present", "benchTiers", "benchFrames", "visual", "ab", "gear", "chute", "annhold", "globe", "clouds", "tiles", "ldr", "mission", "pilot", "r", "q", "worlddata", "veg", "world", "noworld", "wdbg", "mats", "photo06", "plk", "plamp", "srcoat", "srrough", "ltm", "ltmt", "ltmk", "ground"];
/** Flags for measuring in this tab only (gfx/recorder.js, tools/baseline.py): accepted, never part of the scene, so a
 *  shared or rewritten link does not carry them. Like the tool flags, a query of only these is the flight page. */
export const MEASURE_KEYS = ["rec", "hz", "split", "budget", "burn", "otlp", "plant"];
/** The scene layers a link may switch (`hide`, `show`: against each mode's own defaults). The ids links have carried since the first renderer; lab/hero/renderer.js knows which of its own each one is. */
export const LAYERS = ["sky", "globe", "horizon", "terrain", "imagery", "landcover", "water", "roads", "runways", "markings", "lights", "night", "clouds", "objects", "skyline"];
const SCENE_KEYS = ["mode", "place", "airport", "preset", "vehicle", "installation", "start", "scenario", "wx", "wxs", "wet", "hide", "show", "paused", "lat", "lon", "h", "ref", "bearing", "el", "fov", "vis", "view", "t", "rate", "live", "alt", "spd", "fpa", "prop", "warp", "setup"];
const ENUM_TOOLS = { quality: ["low", "medium", "high"], tier: ["low", "medium", "high"] };

const OHIO = { lat: 41.4993, lon: -81.6944, t: "2024-04-08T19:12:00Z", bearing: 222, el: 48.5, fov: 2, h: 200, rate: 20 };

/** Block edges in, usable window out: one day inside each end, the same rule as web/sky.js. */
export function usableWindow(covers) {
  const a = Date.parse(covers[0]) + DAY, b = Date.parse(covers[1]) - DAY;
  return [stamp(a), stamp(b)];
}

function stamp(ms) {
  return new Date(ms).toISOString().replace(".000Z", "Z");
}

/**
 * The catalog the parser checks against. `regions` is regions.json, `ephemeris` a world's ephemeris entry
 * (the root world's: its file name has no directory).
 */
export function catalogFromWorld(regions, ephemeris) {
  return {
    regions: regions.regions.map((r) => ({
      id: r.id, name: r.name, bounds: { ...r.bounds }, modes: [...r.modes], tz: r.tz,
      focus: { ...r.focus }, start: r.start ?? null, note: r.note ?? null,
    })),
    presets: (regions.presets ?? []).map((p) => ({
      id: p.id, name: p.name, place: p.place, lat: p.lat, lon: p.lon, height: p.height,
      heightRef: p.heightRef, bearing: p.bearing, elevation: p.elevation, fov: p.fov, rate: p.rate,
      start: p.start, visibility: p.visibility ?? null,
    })),
    defaultPlace: regions.default,
    ephemeris: {
      file: ephemeris.file.replace(/^\.\.\//, ""),
      covers: [...ephemeris.covers],
      usable: usableWindow(ephemeris.covers),
      firstBlock: ephemeris.first_block,
      blocks: ephemeris.blocks,
      blockBytes: ephemeris.block_bytes,
    },
    vehicles: fleet.map(({ id, name }) => ({ id, name })),
    scenarios: SCENARIOS.map((sc) => ({ id: sc.id, name: sc.label, text: sc.text })),
    weather: WX_PRESETS.map((p) => ({ id: p.id, name: p.label, time: p.time, synthetic: true })),
    modes: ["flight", "observe", "orbit"],
    orbit: { mu: 3.986004418e14, radius: 6378137, dt: 1, dryKg: 600, exhaust: 3000, defaultAlt: 400000, defaultProp: 400, setups: ["leo", "hohmann"] },
    notedEvents: [
      { id: "ohio-total-2024-04-08", name: "Total solar eclipse over Ohio", t: "2024-04-08T19:14:00Z", lat: OHIO.lat, lon: OHIO.lon, kind: "total-solar", region: "conus" },
      { id: "spain-iceland-2026-08-12", name: "Total solar eclipse, Iceland and Spain", t: "2026-08-12T17:47:00Z", lat: 64.1466, lon: -21.9426, kind: "total-solar", region: null },
    ],
  };
}

const fail = (code, message, hint = null) => ({ ok: false, error: hint ? { code, message, hint } : { code, message } });

function area(b) {
  return (b.north - b.south) * (b.east - b.west);
}
function contains(b, lat, lon) {
  return lat >= b.south && lat <= b.north && lon >= b.west && lon <= b.east;
}
function regionById(catalog, id) {
  return catalog.regions.find((r) => r.id === id) ?? null;
}
function smallest(regions) {
  return [...regions].sort((a, b) => area(a.bounds) - area(b.bounds))[0] ?? null;
}

/** Fraction of the solar disc covered by the Moon. 0 when the discs do not meet, 1 when the Moon hides the Sun. Geometric areas, no limb darkening. */
export function solarDiscCovered(sepDeg, sunR, moonR) {
  if (!(sepDeg >= 0) || !(sunR > 0) || !(moonR > 0)) return 0;
  const d = sepDeg, R = sunR, r = moonR;
  if (d >= R + r) return 0;
  if (d <= Math.abs(R - r)) return r >= R ? 1 : (r * r) / (R * R);
  const R2 = R * R, r2 = r * r, d2 = d * d;
  const a = Math.acos(Math.min(1, Math.max(-1, (d2 + R2 - r2) / (2 * d * R))));
  const b = Math.acos(Math.min(1, Math.max(-1, (d2 + r2 - R2) / (2 * d * r))));
  const areaDisc = R2 * a + r2 * b - 0.5 * Math.sqrt(Math.max(0, (-d + r + R) * (d + r - R) * (d - r + R) * (d + r + R)));
  return Math.min(1, Math.max(0, areaDisc / (Math.PI * R2)));
}

/** "none", "partial", "annular" or "total". */
export function eclipseKind(sepDeg, sunR, moonR) {
  if (!(sepDeg >= 0) || !(sunR > 0) || !(moonR > 0) || sepDeg >= sunR + moonR) return "none";
  if (sepDeg <= Math.abs(sunR - moonR)) return moonR >= sunR ? "total" : "annular";
  return "partial";
}

/** Angular separation in degrees of two bodies `{ azimuth, altitude }` in degrees, same axes as web/gfx/light.js `direction`. */
export function angularSeparation(a, b) {
  const v = (az, el) => {
    const A = az * Math.PI / 180, E = el * Math.PI / 180;
    return [Math.cos(E) * Math.sin(A), Math.sin(E), -Math.cos(E) * Math.cos(A)];
  };
  const u = v(a.azimuth, a.altitude), w = v(b.azimuth, b.altitude);
  const d = u[0] * w[0] + u[1] * w[1] + u[2] * w[2];
  return Math.acos(Math.max(-1, Math.min(1, d))) * 180 / Math.PI;
}

/**
 * The earliest solar eclipse in [fromMs, toMs] at which the Sun is up and the discs meet.
 * `at(ms)` returns { sepDeg, sunAlt, sunR, moonR }. Returns null when the window has none.
 */
export function findSolarEclipse({ fromMs, toMs, at }) {
  const step = 2 * 3600000;
  let best = null;
  for (let t = fromMs; t <= toMs; t += step) {
    const s = at(t);
    if (!(s.sunAlt > 0) || !(s.sepDeg < s.sunR + s.moonR + 1.5)) continue;
    const hit = refineEclipse(t, at);
    if (!hit) continue;
    if (!best || hit.t < best.t) best = hit;
    t = hit.t + 25 * DAY;
  }
  return best;
}

function refineEclipse(t, at) {
  let best = null;
  for (let u = t - 8 * 3600000; u <= t + 8 * 3600000; u += 60000) {
    const s = at(u);
    if (!(s.sunAlt > 0)) continue;
    if (!best || s.sepDeg < best.sepDeg) {
      best = { t: u, sepDeg: s.sepDeg, sunAlt: s.sunAlt, sunR: s.sunR, moonR: s.moonR };
      if (Number.isFinite(s.sunAz)) best.sunAz = s.sunAz;
    }
  }
  if (!best || best.sepDeg >= best.sunR + best.moonR) return null;
  return { ...best, time: stamp(best.t), kind: eclipseKind(best.sepDeg, best.sunR, best.moonR), covered: solarDiscCovered(best.sepDeg, best.sunR, best.moonR) };
}

function toolsOf(q) {
  const tools = {};
  for (const k of TOOL_KEYS) if (q.has(k)) tools[k] = q.get(k);
  return tools;
}

function decimal(raw, code, label) {
  if (!DECIMAL.test(raw)) return fail(code, `${label} is not a number (${raw}).`);
  const n = Number(raw);
  if (!Number.isFinite(n)) return fail(code, `${label} is not a finite number.`);
  return n;
}

function instant(raw, catalog) {
  if (!INSTANT.test(raw)) return fail("bad-time", `${raw} is not a UTC instant (YYYY-MM-DDTHH:MM:SSZ).`);
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms)) return fail("bad-time", `${raw} is not a real calendar time.`);
  const [lo, hi] = catalog.ephemeris.usable;
  if (ms < Date.parse(lo) || ms > Date.parse(hi)) {
    return fail("outside-ephemeris", `${raw} is outside the baked ephemeris. The usable window is ${lo} to ${hi} (one day inside the DE440 blocks in world.json).`);
  }
  return stamp(ms);
}

function outsideMessage(catalog, lat, lon) {
  const spain = catalog.notedEvents.find((e) => e.region === null);
  const where = catalog.regions.map((r) => `${r.id} (${r.bounds.south} to ${r.bounds.north} N, ${r.bounds.west} to ${r.bounds.east} E)`).join("; ");
  const extra = spain ? ` ${spain.name} at ${spain.t} is inside the ephemeris and outside every region.` : "";
  return `No baked ground covers ${lat} N, ${lon} E. Regions: ${where}.${extra}`;
}

function flightRefused(catalog, place) {
  const flyable = catalog.regions.filter((r) => r.modes.includes("flight")).map((r) => `${r.id} (${r.name})`).join(", ");
  const watch = `?mode=observe&place=conus&lat=${OHIO.lat}&lon=${OHIO.lon}&h=${OHIO.h}&bearing=${OHIO.bearing}&el=${OHIO.el}&fov=${OHIO.fov}&t=${OHIO.t}&rate=${OHIO.rate}`;
  const ohio = parseScene(`?mode=flight&place=bkl&lat=${OHIO.lat}&lon=${OHIO.lon}&h=3000&t=2024-04-08T19:16:00Z&view=cockpit`, catalog);
  const where = ohio.ok
    ? " The 8 Apr 2024 eclipse can be flown from bkl."
    : " Ohio is inside conus, so the 8 Apr 2024 eclipse can be watched from there and not flown.";
  return fail("flight-not-baked", `${place.name} (${place.id}) cannot be flown: airplane mode needs a runway, and this region has none. Flyable regions: ${flyable}.${where}`, watch);
}

/**
 * Parse a search string (`?a=b` or `a=b`) against `catalog`, and the fragment (`#s=...`) when the URL has one.
 * `{ ok: true, scene }` or `{ ok: false, error: { code, message, hint? } }`. A fragment never fails the scene:
 * `scene.state` is its summary (`{ ok: true, text, vehicle, tick, build, terrain, ... }`) or `{ ok: false, error }`.
 */
export function parseScene(search, catalog, hash = "") {
  const parsed = parseQuery(search, catalog);
  const text = stateText(hash);
  if (parsed.ok && text !== null) parsed.scene.state = stateFor(parsed.scene, text, catalog);
  // How the flight got to that instant, when the link had room for it (`&l=`, state-url.js). The page checks it.
  if (parsed.ok && parsed.scene.state?.ok && logText(hash)) parsed.scene.state.log = logText(hash);
  // An instant of an orbit (`#o=`, orbit-link.js): the burn log since the spawn the query names. `scene.orbit`.
  const orbit = orbitText(hash);
  if (parsed.ok && orbit !== null) {
    if (parsed.scene.kind !== "orbit") parsed.scene.orbit = { ok: false, error: { code: "orbit-state-without-orbit", message: "This link carries an orbit, and its scene is not Orbit mode. It was not used.", hint: HINT } };
    else { const d = decodeOrbit(orbit); parsed.scene.orbit = d.ok ? orbitSummary(orbit, d.orbit) : d; }
  }
  return parsed;
}

const HINT = "The link's starting scene was opened instead.";

/** What the fragment says, held against the scene the query names. */
function stateFor(scene, text, catalog) {
  const refuse = (code, message) => ({ ok: false, error: { code, message, hint: HINT } });
  if (scene.kind !== "flight") return refuse("state-without-flight", "This link carries a flight state, and its scene is not a flight. The state was not used.");
  const decoded = decodeState(text);
  if (!decoded.ok) return decoded;
  const head = decoded.state.header;
  if (head.vehicle !== scene.vehicle) return refuse("state-vehicle", `The flight state in this link is a ${head.vehicle}'s, and the link opens a ${scene.vehicle}. It was not restored.`);
  if (head.vehicle === "c172") {
    const sc = catalog.scenarios.find((x) => x.id === scene.scenario);
    // With weather the scenario is the preset's other lines and the wx lines; a station still to be fetched is checked by the page.
    const w = weatherOf(scene);
    const text = w?.record ? wxScenarioText(sc?.text, w.record) : sc?.text;
    if (sc && !w?.fetch && scenarioHash(text) !== head.scenario) return refuse("state-scenario", `The flight state in this link was not flown in the “${sc.id}” scenario${w ? " and weather" : ""} the link names. It was not restored.`);
  }
  return summary(text, decoded.state);
}

function parseQuery(search, catalog) {
  const q = new URLSearchParams(String(search ?? "").replace(/^\?/, ""));
  for (const k of q.keys()) {
    if (k !== "v" && !SCENE_KEYS.includes(k) && !TOOL_KEYS.includes(k) && !MEASURE_KEYS.includes(k)) return fail("unknown-parameter", `Unknown parameter “${k}”.`);
  }
  if (q.has("v") && q.get("v") !== String(URL_VERSION)) {
    return fail("bad-version", `This link says scene version “${q.get("v")}”. This page reads version ${URL_VERSION}; a link from a later version may mean something else, so it was not opened.`);
  }
  for (const [k, ok] of Object.entries(ENUM_TOOLS)) {
    if (q.has(k) && !ok.includes(q.get(k))) return fail("bad-parameter", `${k} must be ${ok.join(", ")}.`);
  }
  for (const k of [...TOOL_KEYS, ...MEASURE_KEYS]) {
    if (!q.has(k)) continue;
    const v = q.get(k);
    if (v === "" || !TOKEN.test(v)) return fail("bad-parameter", `${k} has an empty or illegal value.`);
  }
  const tools = toolsOf(q);
  const sceneKey = SCENE_KEYS.some((k) => q.has(k));
  let mode = q.get("mode");
  if (mode === "observer") mode = "observe";
  if (mode === "") return fail("bad-mode", "mode is empty.");
  if (mode !== null && !catalog.modes.includes(mode)) return fail("bad-mode", `Unknown mode “${q.get("mode")}”. Modes: ${catalog.modes.join(", ")}.`);
  if (!sceneKey) {
    if (!Object.keys(tools).length && !MEASURE_KEYS.some((k) => q.has(k))) return { ok: true, scene: { kind: "home", tools } };
    return { ok: true, scene: { kind: "flight", vehicle: "c172", place: catalog.defaultPlace, start: "runway", scenario: "calm", wet: null, view: null, time: null, lat: null, lon: null, h: null, ref: "ellipsoid", tools, hide: [], show: [] } };
  }
  if (mode === null) {
    // What only an aircraft has chooses flight, also with a place: `?vehicle=sr71&place=kbab` is the SR-71 at Beale.
    if (q.has("vehicle") || q.has("installation") || q.has("start") || q.has("view") || q.has("scenario") || q.has("wet") || q.has("wx") || q.has("wxs")) mode = "flight";
    else if (q.has("place") || q.has("preset")) mode = "observe";
    else if (q.has("setup") || q.has("alt") || q.has("spd") || q.has("fpa") || q.has("prop") || q.has("warp")) mode = "orbit";
    else return fail("needs-mode", "A position, a time or a rate needs a mode: flight, observe or orbit.");
  }
  if (mode === "orbit") return parseOrbit(q, tools, catalog);
  const parsed = mode === "flight" ? parseFlight(q, tools, catalog) : parseObserve(q, tools, catalog);
  if (!parsed.ok) return parsed;
  // Layers switched against the mode's defaults. They change the picture, so they are scene, not tool flags.
  for (const k of ["hide", "show"]) {
    const ids = q.has(k) ? q.get(k).split(",") : [];
    const allowed = mode === "flight" ? [...LAYERS, ...trainingLayers.map(l => l.id)] : LAYERS;
    const bad = ids.find((id) => !allowed.includes(id));
    if (bad !== undefined) return fail("bad-parameter", `${k} lists layers by id, and “${bad}” is not one. Layers: ${allowed.join(", ")}.`);
    if (new Set(ids).size !== ids.length) return fail("bad-parameter", `${k} names a layer twice.`);
    parsed.scene[k] = ids;
  }
  const both = parsed.scene.hide.find((id) => parsed.scene.show.includes(id));
  if (both) return fail("illegal-combination", `The layer “${both}” is in both hide and show.`);
  return parsed;
}

function parseOrbit(q, tools, catalog) {
  for (const k of ["place", "preset", "vehicle", "installation", "start", "scenario", "wx", "wxs", "wet", "hide", "show", "paused", "lat", "lon", "h", "ref", "bearing", "el", "fov", "vis", "view", "t", "rate", "live"]) {
    if (q.has(k)) return fail("illegal-combination", `orbit mode has no ${k}. The sandbox is one craft and a point-mass planet, not a place on the baked Earth.`);
  }
  const setup = q.get("setup") ?? "leo";
  if (!catalog.orbit.setups.includes(setup)) return fail("bad-parameter", `setup must be ${catalog.orbit.setups.join(" or ")}.`);
  const alt = q.has("alt") ? decimal(q.get("alt"), "bad-parameter", "alt") : catalog.orbit.defaultAlt;
  if (alt && typeof alt === "object") return alt;
  const spd = q.has("spd") ? decimal(q.get("spd"), "bad-parameter", "spd") : null;
  if (spd && typeof spd === "object") return spd;
  const fpa = q.has("fpa") ? decimal(q.get("fpa"), "bad-parameter", "fpa") : 0;
  if (typeof fpa === "object") return fpa;
  const prop = q.has("prop") ? decimal(q.get("prop"), "bad-parameter", "prop") : catalog.orbit.defaultProp;
  if (typeof prop === "object") return prop;
  const warp = q.has("warp") ? decimal(q.get("warp"), "bad-parameter", "warp") : 1;
  if (typeof warp === "object") return warp;
  if (!(alt >= 1 && alt <= 2e8)) return fail("bad-parameter", "alt is metres above the sphere, from 1 to 2e8.");
  if (spd !== null && !(spd >= 0 && spd <= 2e4)) return fail("bad-parameter", "spd is m/s, from 0 to 20000.");
  if (!(fpa >= -90 && fpa <= 90)) return fail("bad-parameter", "fpa is the flight-path angle in degrees, from -90 to 90.");
  if (!(prop >= 0 && prop <= 1e6)) return fail("bad-parameter", "prop is propellant in kilograms, from 0 to 1e6.");
  if (!Number.isInteger(warp) || warp < 1 || warp > 100000) return fail("bad-parameter", "warp is an integer number of 1-second steps per frame, from 1 to 100000.");
  return { ok: true, scene: { kind: "orbit", setup, alt, spd, fpa, prop, warp, tools } };
}

function parseFlight(q, tools, catalog) {
  for (const k of ["preset", "bearing", "el", "fov", "vis", "rate", "live", "alt", "spd", "fpa", "prop", "warp", "setup"]) {
    if (q.has(k)) return fail("illegal-combination", `flight mode has no ${k}.`);
  }
  if (q.has("paused")) return fail("illegal-combination", "flight mode has no paused: a link to an instant of a flight (its #s= fragment) always opens paused.");
  const vehicle = q.get("vehicle") ?? "c172";
  if (!catalog.vehicles.some((v) => v.id === vehicle)) return fail("bad-vehicle", `Unknown vehicle “${vehicle}”. Vehicles: ${catalog.vehicles.map((v) => v.id).join(", ")}.`);
  let selected;
  try { selected = aircraftFor(vehicle, q.get("installation")); }
  catch (error) { return fail("illegal-combination", error.message); }
  const start = q.get("start") ?? "runway";
  const practice = ["downwind", "power180", "ils"].includes(start);
  // Any airport of the country whose ground has been made (docs/country.md): the page looks it up, by the FAA's name or ICAO's.
  const airport = q.has("airport") ? q.get("airport").toUpperCase() : null;
  if (airport !== null && !/^K?[A-Z0-9]{3,4}$/.test(airport)) return fail("bad-parameter", "airport is an airport's name, as KDXR or DXR.");
  if (airport !== null && (vehicle !== "c172" || q.has("place") || q.has("lat") || q.has("mission") || start === "ils")) return fail("illegal-combination", "An airport start is a Cessna's, on its own: no place, position, mission or ILS with it.");
  if (!practice && start !== "runway" && start !== "final") return fail("bad-parameter", "Unknown start. Choose runway, final, downwind, power180 or ils.");
  if (practice && (vehicle !== "c172" || q.has("mission") || q.has("lat"))) return fail("illegal-combination", "Practice starts require a C172 at an airport without a mission.");
  const view = q.get("view");
  if (view !== null && !["cockpit", "chase", "tower", "eye"].includes(view)) return fail("bad-parameter", "view must be cockpit, chase, tower or eye.");
  // The scenario is the Cessna's air and its failures. The SR-71 flies the standard atmosphere and takes none.
  const scenario = q.get("scenario") ?? "calm";
  if (!catalog.scenarios.some((sc) => sc.id === scenario)) return fail("bad-parameter", `scenario must be ${catalog.scenarios.map((sc) => sc.id).join(", ")}.`);
  if (q.has("scenario") && !selected.aircraft.scenarios) return fail("illegal-combination", `The ${vehicle} takes no scenario: the scenarios are the Cessna's weather and failures.`);
  let wet = null;
  if (q.has("wet")) {
    wet = decimal(q.get("wet"), "bad-parameter", "wet");
    if (typeof wet === "object") return wet;
    if (!(wet >= 0 && wet <= 1)) return fail("bad-parameter", "wet is the runway's wetness, from 0 (dry) to 1 (soaked).");
  }
  const placed = placeFor(q, catalog, "flight");
  if (!placed.ok) return placed;
  if (start === "ils" && !["hpn", "kbab", "kjac"].includes(placed.place.id)) return fail("illegal-combination", "No ILS has been modelled for this runway.");
  const weather = parseWeather(q, vehicle, scenario);
  if (!weather.ok) return weather;
  let time = null;
  if (q.has("t") || weather.time) {
    // Without t, the light is the weather's own hour.
    time = instant(q.get("t") ?? weather.time, catalog);
    if (typeof time === "object") return time;
  }
  if (q.has("ref") && !["ellipsoid", "ground", "msl"].includes(q.get("ref"))) return fail("bad-parameter", "ref must be ellipsoid, ground or msl.");
  if (q.has("h")) {
    const h = decimal(q.get("h"), "bad-parameter", "h");
    if (typeof h === "object") return h;
    if (!(h >= -500 && h <= 100000)) return fail("bad-parameter", "h is metres, from -500 to 100000.");
  }
  const scene = { kind: "flight", vehicle, ...(q.has("installation") ? { installation: selected.cockpit.id } : {}), place: placed.place.id, start, scenario, wet, view, time, lat: placed.lat, lon: placed.lon, h: placed.h, ref: placed.ref, tools };
  if (weather.wx) scene.wx = weather.wx;
  if (weather.wxs) scene.wxs = weather.wxs;
  if (airport !== null) scene.airport = airport;
  return { ok: true, scene };
}

const WX_STATION = /^([A-Z][A-Z0-9]{3})(?:@(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})Z)?$/;

/**
 * The Cessna's weather (docs/deeplinks.md, "Real weather"): `wx` is live, a station (KHPN, the latest report), a
 * station at an hour (KHPN@2024-07-24T00:00Z) or a named preset (web/wx/presets.js); `wxs` is a fetched record
 * (web/wx/blob.js) that makes the link fly the same air with no fetch. A wx scenario keeps the scenario preset's
 * other lines (load, fuel, engine, runway, fail) and drops its weather (day, wind, gusts, turbulence); a preset that is
 * only weather cannot be combined with it.
 */
function parseWeather(q, vehicle, scenario) {
  if (!q.has("wx") && !q.has("wxs")) return { ok: true, wx: null, wxs: null, time: null };
  if (!aircraftFor(vehicle).aircraft.weather) return fail("illegal-combination", `The ${vehicle} flies the standard atmosphere: wx and wxs are the Cessna's weather.`);
  const sc = SCENARIOS.find((x) => x.id === scenario);
  const lines = sc.text.split("\n").filter((l) => l.trim());
  if (lines.length && lines.every((l) => WEATHER_DIRECTIVES.includes(l.trim().split(/\s+/)[0]))) {
    return fail("illegal-combination", `scenario=${scenario} is only weather, and wx is the weather. Leave scenario out (calm), or use one with a failure (efato).`);
  }
  const raw = q.get("wx");
  let kind = null, station = null, at = null, m;
  if (raw === null) kind = "record";
  else if (raw === "live") kind = "live";
  else if (WX_PRESETS.some((p) => p.id === raw)) kind = "preset";
  else if ((m = WX_STATION.exec(raw))) {
    kind = "station"; station = m[1];
    if (m[2]) {
      at = m[2] + ":00Z";
      if (!Number.isFinite(Date.parse(at)) || new Date(at).toISOString().slice(0, 16) !== m[2]) return fail("bad-parameter", `wx: ${m[2]}Z is not a real UTC hour.`);
    }
  } else {
    return fail("bad-parameter", `wx must be live, a station (KHPN), a station at an hour (KHPN@2024-07-24T00:00Z) or a preset: ${WX_PRESETS.map((p) => p.id).join(", ")}.`);
  }
  let wxs = null, time = at;
  if (q.has("wxs")) {
    const d = decodeWx(q.get("wxs"));
    if (!d.ok) return fail(d.error.code, d.error.message);
    if (kind === "preset") return fail("illegal-combination", `wx=${raw} is a preset, its own weather; wxs is a fetched one. Not both.`);
    if (kind === "live") return fail("illegal-combination", "wx=live follows the current hour, and wxs is one hour's weather. A link to fetched weather names its station and hour (wx=KHPN@2024-07-24T00:00Z).");
    if (station && station !== d.state.station) return fail("wx-mismatch", `wx names ${station}, and the weather in wxs is ${d.state.station}'s.`);
    if (at && Math.abs(Date.parse(at) / 1000 - d.state.time) > 5400) return fail("wx-mismatch", `wx names ${raw.slice(5)}Z, and the weather in wxs is from ${new Date(d.state.time * 1000).toISOString().slice(0, 16)}Z.`);
    wxs = q.get("wxs");
    time ??= new Date(d.state.time * 1000).toISOString().replace(".000Z", "Z");
  }
  if (kind === "preset") time = WX_PRESETS.find((p) => p.id === raw).time;
  return { ok: true, wx: raw, wxs, time };
}

/**
 * The weather a flight scene flies: `{ record }` (a decoded wxs, or a preset at the scene's field), `{ fetch }` (the
 * Worker URL that resolves a station or live), or null for the scenario preset's own air.
 */
export function weatherOf(scene) {
  if (scene.kind !== "flight" || (!scene.wx && !scene.wxs)) return null;
  if (scene.wxs) { const d = decodeWx(scene.wxs); return d.ok ? { record: d.state } : null; }
  if (WX_PRESETS.some((p) => p.id === scene.wx)) return { record: presetWeather(scene.wx, scene.place, scene.time ? Date.parse(scene.time) / 1000 : null) };
  // live: the latest report at the flight's own field.
  const [station, hour] = scene.wx === "live" ? [WX_FIELDS[scene.place]?.station ?? "KHPN", null] : scene.wx.split("@");
  return { fetch: `/wx?station=${station}&time=${hour ? hour.replace(/Z$/, "") + ":00Z" : "live"}`, live: !hour };
}

function parseObserve(q, tools, catalog) {
  for (const k of ["vehicle", "installation", "start", "scenario", "wx", "wxs", "wet", "view", "alt", "spd", "fpa", "prop", "warp", "setup"]) {
    if (q.has(k)) return fail("illegal-combination", `observe mode has no ${k}.`);
  }
  const preset = q.has("preset") ? catalog.presets.find((p) => p.id === q.get("preset")) ?? null : null;
  if (q.has("preset") && !preset) return fail("bad-preset", `Unknown preset “${q.get("preset")}”.`);
  if (q.has("live") && q.get("live") !== "1") return fail("bad-parameter", "live must be 1.");
  if (q.has("paused") && q.get("paused") !== "1") return fail("bad-parameter", "paused must be 1.");
  if (q.get("paused") === "1" && q.get("live") === "1") return fail("illegal-combination", "live=1 follows the clock, so it cannot be paused.");
  let time = null;
  if (q.has("t")) {
    time = instant(q.get("t"), catalog);
    if (typeof time === "object") return time;
  } else if (preset?.start) {
    time = instant(preset.start, catalog);
    if (typeof time === "object") return time;
  }
  if (q.get("live") === "1" && q.has("t")) return fail("illegal-combination", "live=1 follows the clock, so t cannot be set.");
  const paused = q.get("paused") === "1";
  const live = !paused && (q.get("live") === "1" || (time === null && !preset));
  const placed = placeFor(q, catalog, "observe", preset);
  if (!placed.ok) return placed;
  const numOr = (key, fallback, label, lo, hi) => {
    if (!q.has(key) && fallback === undefined) return null;
    const raw = q.has(key) ? q.get(key) : null;
    const n = raw === null ? fallback : decimal(raw, "bad-parameter", label);
    if (typeof n === "object") return n;
    if (n === null) return null;
    if (!(n >= lo && n <= hi)) return fail("bad-parameter", `${label} must be from ${lo} to ${hi}.`);
    return n;
  };
  const bearing = numOr("bearing", preset?.bearing ?? 0, "bearing", 0, 360);
  if (typeof bearing === "object") return bearing;
  const el = numOr("el", preset?.elevation ?? 0, "el", -89, 89);
  if (typeof el === "object") return el;
  const fov = numOr("fov", preset?.fov ?? 60, "fov", FOV.min, FOV.max);
  if (typeof fov === "object") return fov;
  const rate = numOr("rate", preset?.rate ?? 1, "rate", -100000, 100000);
  if (typeof rate === "object") return rate;
  let vis = null;
  if (q.has("vis") || preset?.visibility != null) {
    vis = numOr("vis", preset?.visibility ?? null, "vis", 1, 400);
    if (typeof vis === "object") return vis;
  }
  return {
    ok: true,
    scene: {
      kind: "observe", place: placed.place.id, preset: preset?.id ?? null,
      lat: placed.lat, lon: placed.lon, h: placed.h, ref: placed.ref,
      bearing, el, fov, vis, time, rate, live, paused, tools,
    },
  };
}

function placeFor(q, catalog, mode, preset = null) {
  let place = null;
  if (q.has("place")) {
    place = regionById(catalog, q.get("place"));
    if (!place) return fail("bad-place", `Unknown place “${q.get("place")}”. Places: ${catalog.regions.map((r) => r.id).join(", ")}.`);
  } else if (preset) {
    place = regionById(catalog, preset.place);
  }
  let lat = null, lon = null;
  if (q.has("lat") || q.has("lon")) {
    if (!q.has("lat") || !q.has("lon")) return fail("bad-parameter", "lat and lon are a pair.");
    lat = decimal(q.get("lat"), "bad-parameter", "lat");
    if (typeof lat === "object") return lat;
    lon = decimal(q.get("lon"), "bad-parameter", "lon");
    if (typeof lon === "object") return lon;
    if (!(lat >= -90 && lat <= 90)) return fail("bad-parameter", "lat must be from -90 to 90.");
    if (!(lon >= -180 && lon <= 180)) return fail("bad-parameter", "lon must be from -180 to 180.");
  } else if (preset) {
    lat = preset.lat; lon = preset.lon;
  }
  if (!place && lat !== null) {
    place = smallest(catalog.regions.filter((r) => r.modes.includes(mode) && contains(r.bounds, lat, lon)));
    if (!place) {
      const any = smallest(catalog.regions.filter((r) => contains(r.bounds, lat, lon)));
      if (any && mode === "flight") return flightRefused(catalog, any);
      return fail("outside-coverage", outsideMessage(catalog, lat, lon));
    }
  }
  if (!place) place = regionById(catalog, catalog.defaultPlace);
  if (!place.modes.includes(mode)) return mode === "flight" ? flightRefused(catalog, place) : fail("mode-not-baked", `${place.name} has no ${mode} mode.`);
  if (lat !== null && !contains(place.bounds, lat, lon)) return fail("outside-place", `${lat}, ${lon} is outside ${place.id} (${place.bounds.south} to ${place.bounds.north} N, ${place.bounds.west} to ${place.bounds.east} E).`);
  const ref = q.get("ref") ?? preset?.heightRef ?? "ellipsoid";
  if (!["ellipsoid", "ground", "msl"].includes(ref)) return fail("bad-parameter", "ref must be ellipsoid, ground or msl.");
  let h = null;
  if (q.has("h")) {
    h = decimal(q.get("h"), "bad-parameter", "h");
    if (typeof h === "object") return h;
  } else if (preset) h = preset.height;
  if (h !== null && !(h >= -500 && h <= 100000)) return fail("bad-parameter", "h is metres, from -500 to 100000.");
  return { ok: true, place, lat, lon, h, ref };
}

const ORDER = ["mode", "place", "preset", "vehicle", "installation", "start", "scenario", "wx", "wxs", "wet", "view", "setup", "lat", "lon", "h", "ref", "bearing", "el", "fov", "vis", "hide", "show", "t", "rate", "live", "paused", "alt", "spd", "fpa", "prop", "warp", "v", ...TOOL_KEYS];

/**
 * Canonical query, including the leading `?`, and the state fragment (`#s=...`) when the scene carries a good one.
 * Defaults are omitted, and `v` says which defaults those were. The default place is the catalog's: without a
 * catalog a flight's place is always written.
 */
export function buildUrl(scene, catalog = null) {
  const p = new URLSearchParams();
  const put = (k, v) => { if (v !== null && v !== undefined && v !== "") p.set(k, String(v)); };
  if (scene.kind === "home") { /* tools only */ }
  else if (scene.kind === "flight") {
    put("mode", "flight");
    if (scene.place && scene.place !== catalog?.defaultPlace) put("place", scene.place);
    put("airport", scene.airport);
    if (scene.vehicle && scene.vehicle !== "c172") put("vehicle", scene.vehicle);
    put("installation", scene.installation);
    if (scene.start && scene.start !== "runway") put("start", scene.start);
    if (scene.scenario && scene.scenario !== "calm") put("scenario", scene.scenario);
    put("wx", scene.wx); put("wxs", scene.wxs);
    put("wet", scene.wet);
    put("view", scene.view);
    put("lat", scene.lat); put("lon", scene.lon);
    put("h", scene.h);
    if (scene.ref && scene.ref !== "ellipsoid") put("ref", scene.ref);
    put("t", scene.time);
  } else if (scene.kind === "observe") {
    put("mode", "observe");
    put("place", scene.place);
    put("preset", scene.preset);
    put("lat", scene.lat); put("lon", scene.lon); put("h", scene.h);
    if (scene.ref && scene.ref !== "ellipsoid") put("ref", scene.ref);
    if (scene.bearing) put("bearing", scene.bearing);
    if (scene.el) put("el", scene.el);
    if (scene.fov !== 60 && scene.fov != null) put("fov", scene.fov);
    put("vis", scene.vis);
    // live follows the clock, so it carries no t. A preset has its own start, and live=1 is what keeps the clock.
    if (scene.live) { if (scene.preset) put("live", "1"); }
    else put("t", scene.time);
    if (scene.rate !== 1 && scene.rate != null) put("rate", scene.rate);
    if (scene.paused && !scene.live) put("paused", "1");
  } else if (scene.kind === "orbit") {
    put("mode", "orbit");
    if (scene.setup && scene.setup !== "leo") put("setup", scene.setup);
    if (scene.alt !== 400000) put("alt", scene.alt);
    put("spd", scene.spd);
    if (scene.fpa) put("fpa", scene.fpa);
    if (scene.prop !== 400) put("prop", scene.prop);
    if (scene.warp !== 1) put("warp", scene.warp);
  }
  if (scene.kind === "flight" || scene.kind === "observe") for (const k of ["hide", "show"]) if (scene[k]?.length) put(k, scene[k].join(","));
  if (scene.kind !== "home") put("v", URL_VERSION);
  for (const [k, v] of Object.entries(scene.tools ?? {})) put(k, v);
  const keys = [...p.keys()];
  keys.sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b));
  const out = new URLSearchParams();
  for (const k of keys) out.set(k, p.get(k));
  // URLSearchParams encodes ":" as %3A. A time is easier to read, and to copy, with the colon left as itself.
  const s = out.toString().replace(/%3A/g, ":").replace(/%2C/g, ",").replace(/%40/g, "@");
  const state = scene.kind === "flight" && scene.state?.ok && scene.state.text ? "#s=" + scene.state.text + (scene.state.log ? "&l=" + scene.state.log : "")
    : scene.kind === "orbit" && scene.orbit?.ok && scene.orbit.text ? "#o=" + scene.orbit.text : "";
  return (s ? "?" + s : "?") + state;
}

/** One sentence a person can read. No claim the picture does not support. */
export function describeScene(scene, catalog) {
  if (scene.kind === "home") return "The launcher. No scene is selected.";
  if (scene.kind === "orbit") {
    const what = scene.setup === "hohmann" ? "a Hohmann transfer from a 400 km circle toward 800 km" : `${Math.round(scene.alt / 1000)} km${scene.spd == null ? " circular" : `, ${Math.round(scene.spd)} m/s`}`;
    const start = `Orbit sandbox: ${what}. Steps are ${catalog?.orbit?.dt ?? 1} s, warp ${scene.warp}.`;
    const o = scene.orbit;
    if (!o) return start;
    if (!o.ok) return `${start} The link also carries an orbit that cannot be used: ${o.error.message}`;
    return `${start} The link carries that orbit ${o.tick} s later, after ${o.burns} burn${o.burns === 1 ? "" : "s"}, with ${o.propellant.toFixed(1)} kg of propellant left (core build ${o.build}, fingerprint ${o.fingerprint}): the page plays the burns again and must arrive on that fingerprint.`;
  }
  if (scene.kind === "flight") {
    const place = regionById(catalog, scene.place);
    const air = (scene.scenario && scene.scenario !== "calm" ? `, scenario ${scene.scenario}` : "") + (scene.wx ? `, weather ${scene.wx}` : scene.wxs ? ", weather from the link" : "");
    const start = `Airplane mode: ${scene.vehicle} at ${place?.name ?? scene.place}, starting ${scene.start}${air}${scene.time ? " with the light of " + scene.time : ""}.`;
    const st = scene.state;
    if (!st) return start;
    if (!st.ok) return `${start} The link also carries a flight state that cannot be used: ${st.error.message}`;
    return `${start} The link carries the flight ${st.seconds.toFixed(1)} s later (tick ${st.tick}), saved by core build ${st.build} over terrain ${st.terrain}: the page restores that instant, paused, on that build and terrain only.`;
  }
  const place = regionById(catalog, scene.place);
  const where = scene.lat == null ? (place?.name ?? scene.place) : `${scene.lat}, ${scene.lon} (${place?.name ?? scene.place})`;
  return `Sky mode: looking from ${where}${scene.time ? " at " + scene.time : ""}.`;
}

/** The Ohio totality URLs. `fly` is a C172 at about 9,000 ft. `above` is the SR-71 at its cruise altitude, for the umbra seen from above. */
export function ohioEclipse(catalog) {
  const watch = { kind: "observe", place: "conus", preset: null, lat: OHIO.lat, lon: OHIO.lon, h: OHIO.h, ref: "ellipsoid", bearing: OHIO.bearing, el: OHIO.el, fov: OHIO.fov, vis: null, time: OHIO.t, rate: OHIO.rate, live: false, tools: {} };
  const fly = parseScene(`?mode=flight&vehicle=c172&place=bkl&lat=${OHIO.lat}&lon=${OHIO.lon}&h=3000&t=2024-04-08T19:16:00Z&view=cockpit`, catalog);
  const above = parseScene(`?mode=flight&vehicle=sr71&place=bkl&lat=${OHIO.lat}&lon=${OHIO.lon}&h=22860&t=2024-04-08T19:16:00Z&view=chase`, catalog);
  return {
    watch: buildUrl(watch, catalog), watchScene: watch,
    fly: fly.ok ? buildUrl(fly.scene, catalog) : null, flyError: fly.ok ? null : fly.error,
    above: above.ok ? buildUrl(above.scene, catalog) : null,
  };
}
