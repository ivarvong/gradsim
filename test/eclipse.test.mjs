// Totality: the corona's fall, the umbral sky, the lunar limb, and Venus and Jupiter on 8 Apr 2024.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createSky } from "../web/sky.js";

const RAD = Math.PI / 180;

test("Venus and Jupiter are up at Cleveland during the 2024 totality", () => {
  const world = JSON.parse(readFileSync(new URL("../web/world/world.json", import.meta.url), "utf8"));
  const buf = readFileSync(new URL("../web/world/" + world.ephemeris.file, import.meta.url));
  const sky = createSky(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), world.ephemeris);
  const s = sky.at(new Date("2024-04-08T19:16:00Z"), 41.4993, -81.6944, 200);
  const [venus, jupiter] = s.planets;
  assert.equal(venus.name, "Venus");
  assert.equal(jupiter.name, "Jupiter");
  assert.ok(venus.altitude > 5, `Venus altitude ${venus.altitude}`);
  assert.ok(jupiter.altitude > 5, `Jupiter altitude ${jupiter.altitude}`);
  assert.ok(venus.magnitude < -3, `Venus magnitude ${venus.magnitude}`);
  assert.ok(jupiter.magnitude < -1.5 && jupiter.magnitude > -3, `Jupiter magnitude ${jupiter.magnitude}`);
  // Not on top of the Sun: both are naked-eye planets in the darkened sky, not the corona.
  const apart = (p) => Math.hypot(p.azimuth - s.sun.azimuth, p.altitude - s.sun.trueAltitude);
  assert.ok(apart(venus) > 10 && apart(jupiter) > 10, `Venus ${apart(venus)} Jupiter ${apart(jupiter)}`);
});
