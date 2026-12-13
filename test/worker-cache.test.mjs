// Workers Cache is enabled in cloudflare.config.ts. The Cache API must not appear in worker/: a hit of
// caches.default still runs the Worker and is not tiered.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../worker/", import.meta.url));
const CACHE_API = /\bcaches\s*\.\s*(default|open)\b|\bcache\s*\.\s*(match|put|delete)\s*\(/;

test("worker/ does not use the Cache API", () => {
  const files = readdirSync(ROOT).filter((name) => name.endsWith(".js")).sort();
  assert.ok(files.includes("index.js") && files.includes("blobs.js") && files.includes("wx.js"));
  for (const name of files) {
    const text = readFileSync(join(ROOT, name), "utf8");
    const hit = CACHE_API.exec(text);
    assert.equal(hit, null, `${name} uses the Cache API: ${hit?.[0]}`);
  }
});
