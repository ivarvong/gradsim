// The page a browser without WebGPU gets (web/webgpu.js): who gets it, and what it says.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { BROWSERS, PHONES, phoneWaits, platformOf, unsupported, webgpuMissing } from "../web/webgpu.js";

const UA = {
  mac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Safari/605.1.15",
  windows: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/110.0.0.0 Safari/537.36",
  ios: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
  android: "Mozilla/5.0 (Linux; Android 11; Pixel 4) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36",
  linux: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  chromeos: "Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/110.0.0.0 Safari/537.36",
};

test("a browser is turned away for having no WebGPU, no adapter, or only a software one", async () => {
  const nav = (adapter) => ({ gpu: { requestAdapter: async () => { if (adapter instanceof Error) throw adapter; return adapter; } } });
  assert.equal(await webgpuMissing({}), "none");
  assert.equal(await webgpuMissing(nav(null)), "adapter");
  assert.equal(await webgpuMissing(nav(new Error("blocked"))), "adapter");
  assert.equal(await webgpuMissing(nav({ info: { isFallbackAdapter: true } })), "software");
  assert.equal(await webgpuMissing(nav({ info: { vendor: "apple" } })), null);
  assert.equal(await webgpuMissing(nav({})), null, "an adapter that says nothing of itself is taken at its word");
});

test("the visitor's own device comes first, with a browser that has it", () => {
  for (const [on, userAgent] of Object.entries(UA)) {
    assert.equal(platformOf({ userAgent }), on);
    const { rows, title, text } = unsupported("none", on);
    assert.equal(rows[0].need, BROWSERS.find((b) => b.on === on).need); assert.ok(rows[0].here && !rows[1].here && rows.length === BROWSERS.length);
    assert.ok(title && /WebGPU/.test(text));
  }
  assert.equal(platformOf({ userAgent: UA.mac, maxTouchPoints: 5 }), "ios", "an iPad asks as a Mac");
  assert.equal(platformOf({ userAgent: "" }), null);
  assert.ok(unsupported("adapter", null).rows.every((r) => !r.here));
});

test("a phone waits until its picture is known to fit, unless asked to fly anyway", () => {
  const phone = { nav: { userAgent: UA.ios, maxTouchPoints: 5 }, coarse: true, anyCoarse: true, shortSide: 390 };
  assert.equal(phoneWaits({ ...phone, search: "" }), !PHONES);
  assert.equal(phoneWaits({ ...phone, search: "?r=2" }), false);
  assert.equal(phoneWaits({ nav: { userAgent: UA.mac, maxTouchPoints: 0 }, coarse: false, anyCoarse: false, shortSide: 982, search: "" }), false);
});

test("nothing large is asked for before the check", () => {
  const html = readFileSync(new URL("../web/index.html", import.meta.url), "utf8"), start = html.search(/webgpuMissing\(/);
  assert.ok(start > 0);
  for (const early of [/<link[^>]+rel="?(?:module)?preload[^>]*>/g, /fetch\(/g, /import\((?!"\.\/webgpu)/g])
    for (const m of html.matchAll(early)) assert.ok(m.index > start, "before the check: " + html.slice(m.index, m.index + 100));
});
