// The wx lines the page writes, for every preset at every field, kept in test/fixtures/wx/scenarios.txt. The core's
// test (core/tests/atmos.rs, the_pages_weather_parses_and_builds) parses and builds each one, so a change on either
// side that breaks the other fails a test. Regenerate after a deliberate change: WX_WRITE=1 node --test this file.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { PRESETS, FIELDS, presetWeather } from "../web/wx/presets.js";
import { scenarioLines } from "../web/wx/map.js";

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
