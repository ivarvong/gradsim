import { test } from "node:test";
import assert from "node:assert/strict";
import { SCENARIOS } from "../web/scene.js";
import { PRESET_IDS, presetWeather } from "../web/wx/presets.js";
import { flightSky } from "../web/wx/flight.js";
import { heroSky, sceneryWind } from "../web/gfx/flight-renderer.js";

test("scenery follows the same preset wind as the aircraft, including a reset to calm", () => {
  const wind = id => sceneryWind(SCENARIOS.find(sc => sc.id === id).text);
  const knot = 1852 / 3600;
  assert.deepEqual(wind("xwind"), { surface: { dir: 250, speed: 10 * knot, gust: 0 }, aloft: [270, 15 * knot] });
  assert.deepEqual(wind("gusty"), { surface: { dir: 250, speed: 15 * knot, gust: 0.4 }, aloft: [270, 22 * knot] });
  assert.deepEqual(wind("calm"), { surface: { dir: 0, speed: 0, gust: 0 }, aloft: [0, 0] });
});

test("the sky a report asks for: its clouds, and haze that hides the ground at its visibility", () => {
  // Contrast falls to 2 % (Koschmieder) at the visibility: the renderer's haze (MIE_KM a unit) and the clear air's own, per km.
  const MIE_KM = 4.44e-3, AIR = 0.013558;
  for (const id of PRESET_IDS) {
    const record = presetWeather(id), { clouds, mie } = heroSky(record, record.elevation), km = 3.912 / (mie * MIE_KM + AIR);
    assert.ok(clouds && mie >= 1 && mie <= 400, id);
    if (mie > 1 && mie < 400) assert.ok(Math.abs(km / flightSky(record, record.elevation).visibility - 1) < 0.02, `${id}: ${km} km`);
  }
  assert.equal(heroSky(null, 134).clouds, null, "fair weather at Westchester is the renderer's own");
  assert.equal(heroSky(null, 1964).clouds.base, 1500 + 1964 - 134, "and rides with the field elsewhere");
});
