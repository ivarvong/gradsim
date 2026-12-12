// The named weather presets (web/wx/presets.js): synthetic records that go through the same mapping as fetched ones.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PRESETS, presetWeather, FIELDS, synthSounding } from "../web/wx/presets.js";
import { encodeWx, decodeWx } from "../web/wx/blob.js";
import { mapWeather } from "../web/wx/map.js";
import { checkContract } from "./support/wxcontract.mjs";

test("every preset is a short record whose lines meet the contract, at every flyable field", () => {
  for (const p of PRESETS) {
    for (const place of Object.keys(FIELDS)) {
      const w = presetWeather(p.id, place);
      const text = encodeWx(w);
      assert.ok(text.length < 300, `${p.id}: ${text.length} characters`);
      assert.deepEqual(decodeWx(text).state, w);
      const m = mapWeather(w);
      checkContract(m.scenario);
      assert.equal(w.elevation, FIELDS[place].elevation);
      assert.equal(m.scenario[0].split(" ")[2], String(FIELDS[place].elevation));
    }
    console.log(`${p.id}: ${encodeWx(presetWeather(p.id)).length} characters`);
  }
});

test("each preset looks like its name", () => {
  const get = (id) => mapWeather(presetWeather(id));
  const cavu = get("cavu");
  assert.equal(cavu.clouds.cover + cavu.clouds.deck, 0);
  assert.equal(cavu.briefing.category, "VFR");
  assert.ok(!cavu.scenario.some((l) => l.startsWith("wx thermals")), "thermals off: no line");
  const hot = get("summer-thermals");
  assert.equal(hot.clouds.cover, 0.38);
  assert.equal(hot.clouds.base, 134 + 2000, "cumulus at the LCL, 125 m/K x 16 K");
  assert.ok(hot.briefing.densityAltitudeFt > 2000, `density altitude ${hot.briefing.densityAltitudeFt} ft`);
  assert.ok(hot.scenario.includes("wx thermals 203 auto"));
  assert.ok(hot.scenario.includes("wx gust 14"));
  const marine = get("marine-layer");
  assert.equal(marine.clouds.deck, 1);
  assert.equal(marine.briefing.category, "IFR", "OVC008");
  assert.ok(marine.clouds.deckThick >= 150 && marine.clouds.deckThick <= 450, `deck ${marine.clouds.deckThick} m: the saturated layer under the inversion`);
  assert.equal(marine.atmosphere.mist, true);
  const front = get("cold-front-gusty");
  assert.ok(front.scenario.includes("wx turbulence 404 moderate"));
  assert.ok(front.scenario.includes("wx gust 34"));
  assert.equal(front.atmosphere.precipitation.kind, "rain");
  const haze = get("inversion-haze");
  assert.ok(haze.atmosphere.hazeScale > 2);
  assert.equal(haze.briefing.category, "MVFR", "3 SM");
  assert.ok(haze.briefing.carbIcing.band !== "none", "3/0 C is in the chart's bands");
  const burst = get("microburst");
  assert.ok(burst.scenario.includes("wx microburst 3000 0 22.0 1100 35 120"));
  assert.ok(burst.clouds.towers >= 0.6, "CB and thunderstorms nearby");
});

test("the synthetic sounding follows its layers", () => {
  const s = synthSounding({ t: 20, temp: [[1000, 10], [2000, -5]], jump: [], spread: [[0, 5], [2000, 15]], wind: [[0, 270, 10], [2000, 90, 10]] }, 100);
  const at = (agl) => s.find((l) => l.h === 100 + agl);
  assert.equal(at(900).t, 11);
  assert.equal(at(1500).t, 12.5, "warming 5 K/km above 1 km");
  assert.equal(at(1500).td, 12.5 - 12.5);
  assert.equal(at(900).kt, 1, "opposite winds interpolate by components: 10 - 20 x 0.45");
});
