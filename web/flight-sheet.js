// The Flight sheet's four questions (which vehicle, from where, in what air, in what light): the answers it offers, and the
// address of the flight they add up to. Pure: no DOM, no core. web/flight-page.js puts them on the screen.
//
// An option is [value, words]. A flight opened from a link can hold something the sheet does not offer (a practice start, an
// archived hour's weather, an engine failure): it is then listed too, first, so that the sheet never says something untrue.
import { SCENARIOS, buildUrl } from "./scene.js";
import { fleet } from "./aircraft/fleet.js";
import { PRESETS } from "./wx/presets.js";

const listed = (options, value, words) => (options.some(([v]) => v === value) ? options : [[value, words], ...options]);

export const vehicleOptions = () => fleet.map((v) => [v.id, v.name]);

/** "Westchester County" from "Westchester County Airport (HPN)", "Beale AFB" from "Beale Air Force Base (KBAB), California". */
export const placeName = (name) => name.split(",")[0].replace(/ \([A-Z0-9]{3,4}\)$/, "").replace(/ Airport$/, "").replace(/ Air Force Base$/, " AFB");

/** Starts the fleet does not offer by name, as links have them. */
const LINKED = { downwind: "downwind", power180: "power-off 180", ils: "ILS final", view: "in the air" };

/**
 * Every field that can be flown from, each with the vehicle's own starts. The value is "place/start". `home`: the default place's runway.
 * `field`: the airport a link starts from, { id, name, runway }: its starts come first, as "@KDXR/start". `chosen`: a start picked on
 * the Airports sheet and not yet flown, [value, words].
 */
export function startOptions(catalog, vehicle, place, start, { home = "16", field = null, chosen = null } = {}) {
  const { starts } = fleet.find((v) => v.id === vehicle), at = catalog.regions.find((r) => r.id === place);
  const options = catalog.regions.filter((r) => r.modes.includes("flight")).flatMap((r) => Object.entries(starts)
    .map(([id, words]) => [`${r.id}/${id}`, `${placeName(r.name)}, ${words ?? "runway " + (r.start?.runway ?? home)}`]));
  if (chosen && !options.some(([v]) => v === chosen[0]) && !chosen[0].startsWith(`@${field?.id}/`)) options.unshift(chosen);
  if (field) return [...Object.entries(starts).map(([id, words]) => [`@${field.id}/${id}`, `${placeName(field.name)}, ${words ?? "runway " + field.runway}`]), ...options];
  return listed(options, `${place}/${start}`, `${placeName(at.name)}, ${LINKED[start] ?? start}`);
}

const AIR = { calm: "Calm", xwind: "10 kt crosswind", gusty: "Gusts to 25 kt", hot: "Hot, 40 °C" };
/** Scenarios by their id, and real weather as "wx:live". `wx`: the weather the flight has from its link or a report, or null. */
export function weatherOptions(scenario, wx) {
  const options = [["calm", AIR.calm], ["wx:live", "Today's, from the nearest report"], ...Object.entries(AIR).slice(1)];
  if (!wx) return listed(options, scenario, SCENARIOS.find((s) => s.id === scenario).label);
  const [station, hour] = wx.split("@"), preset = PRESETS.find((p) => p.id === wx);
  return listed(options, "wx:" + wx, preset ? preset.label : wx === "record" ? "From the link" : hour ? `${station}, ${hour.slice(5, 16).replace("T", " ")}Z` : station);
}

const HOUR = 3600000, DAY = 24 * HOUR, STEP = 5 * 60000;
/** The four lights of the day that holds `ms` where the vehicle is (`lon`, degrees): UTC ms by name, from the Sun's altitude in degrees at an instant. */
export function dayTimes(ms, lon, sunAltitude) {
  const shift = lon / 360 * DAY, from = Math.floor((ms + shift) / DAY) * DAY - shift, sun = [];
  for (let t = from; t <= from + DAY; t += STEP) sun.push([t, sunAltitude(t)]);
  const noon = sun.reduce((a, b) => (b[1] > a[1] ? b : a)), dark = sun.reduce((a, b) => (b[1] < a[1] ? b : a));
  // Low enough for the light to be a sunrise's, high enough to be on the ground: 3 degrees.
  const low = (part) => part.reduce((a, b) => (Math.abs(b[1] - 3) < Math.abs(a[1] - 3) ? b : a))[0];
  return { sunrise: low(sun.filter(([t]) => t <= noon[0])), noon: noon[0], sunset: low(sun.filter(([t]) => t >= noon[0])), night: dark[0] };
}
/** `at`: the hour a link or the T key has set, UTC ms, or null when the light is the clock's own (or one of the four, by name). */
export function timeOptions(at) {
  const options = [["now", "Now"], ["sunrise", "Sunrise"], ["noon", "Noon"], ["sunset", "Sunset"], ["night", "Night"]];
  return at === null ? options : [["set", new Date(at).toISOString().slice(0, 16).replace("T", " ") + "Z"], ...options];
}

/** The address of the flight `pick` ({ vehicle, start, weather }, each optional) asks for, from the one in `scene` (scene.js). */
export function flightAddress(scene, pick, catalog) {
  const next = { ...scene, kind: "flight", lat: null, lon: null, h: null, ref: "ellipsoid", state: null };
  if (pick.vehicle && pick.vehicle !== scene.vehicle) {
    const to = fleet.find((v) => v.id === pick.vehicle);
    Object.assign(next, { vehicle: to.id, installation: null, view: null, start: next.start in to.starts ? next.start : "runway" });
    if (to.id !== "c172") next.airport = null;   // the country's ground is the Cessna's
    if (!to.scenarios) Object.assign(next, { scenario: "calm", wet: null });
    if (!to.weather) Object.assign(next, { wx: null, wxs: null });
  }
  if (pick.start) {
    const [from, start] = pick.start.split("/");
    Object.assign(next, from.startsWith("@") ? { airport: from.slice(1), start } : { place: from, airport: null, start });
  }
  if (pick.weather?.startsWith("wx:")) Object.assign(next, { wx: pick.weather.slice(3), wxs: null, scenario: "calm", time: null });
  else if (pick.weather) Object.assign(next, { scenario: pick.weather, wx: null, wxs: null });
  return buildUrl(next, catalog);
}
