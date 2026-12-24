// The continental world: tile addressing, projections, level of detail, culling, the streaming scheduler, the frame
// chooser, night-light photometry, horizon dip and depth precision. Pure modules, node only.
import { test } from "node:test";
import assert from "node:assert/strict";

const RAD = Math.PI / 180;

const view = (fovDeg, w = 1280, h = 800) => { const t = Math.tan(fovDeg * RAD / 2), a = w / h; return { tan: [-t * a, t * a, -t, t], K: h / 2 / t }; };

test("the SR-71's ground anywhere: the coarse CONUS physics tile in the core's terrain chain (tile, else coarse, else level)", async () => {
  const { readFileSync } = await import("node:fs");
  const { loadCore } = await import("../web/sim-host.js");
  const here = (p) => new URL("../web/" + p, import.meta.url);
  const core = await loadCore(readFileSync(here("sim.wasm")));
  core.setTerrainTile(readFileSync(here("world/N40.95W073.85-1s-d04d1ec43d1b.simtile.bin")));
  const man = JSON.parse(readFileSync(here("world/conus/manifest.json")));
  core.setCoarseTile(readFileSync(here("world/conus/" + man.physics.file)));
  core.setTerrainOutside(0);
  core.setVehicle("sr71");
  // Ground heights (MSL) the core sees 1,000 m under a spawn: Denver's mile (the Capitol step, 1,609 m; the posting
  // averages), Salina (1,220 ft = 372 m), and level ground off the map.
  for (const [lat, lon, msl, tol] of [[39.74, -104.99, 1609, 40], [38.84, -97.61, 372, 25]]) {
    core.init({ lat, lon, heading: 0, spawn: { kind: "airborne", height: 1000, speed: 250 } });
    const s = core.snapshot();
    assert.ok(Math.abs(s.altitude_msl - 1000 - msl) < tol, `${lat},${lon}: ${s.altitude_msl - 1000}`);
  }
  core.init({ lat: 30, lon: -60, heading: 0, spawn: { kind: "airborne", height: 1000, speed: 250 } });
  assert.equal(core.snapshot().altitude, 1000);
});
