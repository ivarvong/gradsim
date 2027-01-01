// The aircraft leaves a region while that region's photograph is still on its way: the land changes, and nothing waits for the photograph.
import { test } from "node:test";
import assert from "node:assert/strict";
import { relative } from "node:path";
import { fileURLToPath } from "node:url";
import * as page from "./support/page.mjs";
import { installGpuStub } from "./support/gpu-stub.mjs";

const WEB = fileURLToPath(new URL("../web/", import.meta.url));

test("a region left while its photograph loads is let go of, and the page settles on the land after it", { skip: !page.supported }, async () => {
  const alive = setInterval(() => {}, 50), lost = []; let unsettled = () => [];
  const noted = (e) => lost.push(String(e)); process.on("unhandledRejection", noted);
  page.drawing.real = true;
  try {
    const sim = await page.boot("?mode=flight&lat=41.06&lon=-73.828&h=900&t=2026-06-21T16:00:00Z", { extra: "&acd=0.1", setup($) {
      installGpuStub($); globalThis.gradsimBoot = new Proxy({}, { get: (_, k) => (k === "watch" ? (f) => { unsettled = f; } : () => {}) });
      const get = fetch;      // the photograph's tiles never come
      globalThis.fetch = (url, o) => (/imagery-[0-9a-f]+\/\d/.test(String(url)) ? new Promise(() => {}) : get(String(url).startsWith("file:") ? relative(WEB, fileURLToPath(String(url))) : new URL(url, "http://localhost/").pathname.slice(1), o));
    } });
    const made = () => sim.inspect("hero").ground.made;
    for (const t = Date.now(); !(made() && !unsettled().some((w) => w === "land" || w === "imagery")) && Date.now() - t < 60000;) { sim.scene(true); page.frames(1, 16.7); await new Promise((r) => setTimeout(r, 5)); }
    assert.ok(made(), "other land is there"); assert.deepEqual(unsettled().filter((w) => w === "land" || w === "imagery"), []); assert.deepEqual(lost, []);
  } finally { process.off("unhandledRejection", noted); clearInterval(alive); page.drawing.real = false; }
});
