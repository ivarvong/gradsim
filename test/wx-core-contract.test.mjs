// The wx lines the page writes, for every preset at every field, kept in test/fixtures/wx/scenarios.txt. The core's
// test (core/tests/atmos.rs, the_pages_weather_parses_and_builds) parses and builds each one, so a change on either
// side that breaks the other fails a test. Regenerate after a deliberate change: WX_WRITE=1 node --test this file.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { PRESETS, FIELDS, presetWeather } from "../web/wx/presets.js";
import { scenarioLines } from "../web/wx/map.js";
import { handleWx } from "../worker/wx.js";
import { decodeMetar } from "../web/wx/metar.js";

const FIXTURE = new URL("./fixtures/wx/scenarios.txt", import.meta.url);

function scenarios() {
  const out = [];
  for (const p of PRESETS) {
    for (const place of Object.keys(FIELDS)) {
      const w = presetWeather(p.id, place);
      out.push(`# ${p.id} at ${place} ${w.lat} ${w.lon}\n${scenarioLines(w).join("\n")}`);
    }
  }
  return out.join("\n\n") + "\n";
}

test("the page's wx lines are the ones the core is tested against", () => {
  const now = scenarios();
  if (process.env.WX_WRITE) writeFileSync(FIXTURE, now);
  assert.equal(readFileSync(FIXTURE, "utf8"), now, "regenerate with WX_WRITE=1 and run the core's test");
});

// An archived hour end to end: /wx over the recorded IEM fixtures (KHPN 2024-07-24 00Z, its METAR and the KOKX
// sounding) to the wx lines, kept with the METAR's own values (test/fixtures/wx/archived.txt) for the core's test
// (core/tests/atmos.rs, the_air_at_the_field_is_the_metars): the air the core flies at the field against the report.
const ARCHIVED = new URL("./fixtures/wx/archived.txt", import.meta.url);
const fx = (name) => readFileSync(new URL(`./fixtures/wx/${name}`, import.meta.url));
test("an archived hour's wx lines and its METAR, for the core", async () => {
  const upstream = async (url) => {
    const u = new URL(url);
    if (u.pathname === "/cgi-bin/request/asos.py") return new Response(fx("iem_asos_hpn.csv"));
    if (u.pathname === "/cgi-bin/request/taf.py") return new Response(fx("iem_taf_khpn.csv"));
    if (u.pathname === "/json/raob.py") return new Response(fx("iem_raob_okx.json"));
    throw new Error("unexpected " + url);
  };
  const res = await handleWx(new Request("https://gradsim.test/wx?station=KHPN&time=2024-07-24T00:00Z"), { fetch: upstream, cache: null, now: Date.parse("2026-12-12T23:05:00Z") });
  const b = await res.json();
  const m = decodeMetar(b.metar.raw);
  const w = m.wind;
  const head = `# KHPN 2024-07-24T00:00Z ${b.record.lat} ${b.record.lon} | ${b.metar.raw}\n# metar ${m.temperature} ${m.dewpoint} ${m.altimeter.hPa} ${w.dir} ${w.speed}`;
  const now = `${head}\n${[].concat(b.scenario).join("\n")}\n`;
  if (process.env.WX_WRITE) writeFileSync(ARCHIVED, now);
  assert.equal(readFileSync(ARCHIVED, "utf8"), now, "regenerate with WX_WRITE=1 and run the core's test");
});
