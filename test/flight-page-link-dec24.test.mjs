// Links copied from the site as it stood on 24 December 2026 (commit 3744ce2, core e5362b2e), before the Cessna's stalls,
// inertia and flap trim were matched to NASA's: that page, run under test/support/page.mjs, flew three seconds from each
// start and wrote test/fixtures/links-dec24.json with sim.link(). Its rule for the start and its first guess have changed
// since (spawn-trim.js APPROACH_DEC_24, practice.js DOWNWIND_DEC_24), so each link must still open on its own core, at its
// own instant, bit for bit. (None carries its log: with the lead-in's rows these links were over the page's length limit.)
// Never regenerate the fixture from a later page.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { supported, boot, frames } from "./support/page.mjs";

const links = JSON.parse(readFileSync(new URL("fixtures/links-dec24.json", import.meta.url), "utf8"));
const skip = supported ? false : "this node cannot replace a module (module.registerHooks)";
const only = process.env.GRADSIM_LINK_DEC24;

// The page keeps its flight in module state, as a tab does: one process a link.
if (only === undefined) {
  for (const [i, l] of links.entries()) test(`a link from the live site of 24 December opens exactly: ${l.start}, ${l.scenario ?? "calm"}`, { skip }, () => {
    const { NODE_TEST_CONTEXT, ...env } = process.env;
    const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url)], { env: { ...env, GRADSIM_LINK_DEC24: String(i) }, encoding: "utf8" });
    assert.equal(r.status, 0, r.stdout + r.stderr);
  });
} else {
  const l = links[Number(only)], sim = await boot(l.url), state = sim.state();
  assert.equal(state.note, null, "exactly, not approximately: " + JSON.stringify(state.note));
  assert.equal(state.restored, true);
  assert.equal(sim.core.build, l.build, "on the core that flew it");
  assert.equal(sim.core.get("tick"), l.tick);
  assert.equal(String(sim.core.fingerprint()), l.fingerprint);
  process.exit(0);
}
