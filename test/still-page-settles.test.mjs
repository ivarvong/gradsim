// A paused page stops drawing once its world is in. It has to say so (sim:world) whichever frame that was: the Safari check and the
// telemetry wait for it.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as page from "./support/page.mjs";

test("a paused page that has its world says so, though no 32nd frame follows", { skip: !page.supported }, async () => {
  const marks = [], was = performance.mark;
  try {
    const sim = await page.boot("?mode=flight", { width: 400, height: 800, coarse: true, setup() { performance.mark = (m) => { marks.push(m); }; } });
    sim.pause(true);      // (as the briefing does)
    for (let n = 0; n < 20; n++) { page.frames(1); await page.idle(1); }
    assert.ok(sim.paused()); assert.ok(marks.includes("sim:world"), marks.filter((m) => /^sim:(ready|world|frame1)$/.test(m)).join());
  } finally { performance.mark = was; }
});
