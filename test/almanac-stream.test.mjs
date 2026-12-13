// The streamed DE440 source (web/almanac/stream.js) and its manifest (web/world/de440/manifest.json).
// The two shards that lie wholly inside the page's baked window (blocks 5424-5439 and 5440-5455) are rebuilt from the
// baked bytes, so the manifest's checksums are tested against bytes the repository already ships; a fake fetch serves
// them, and a corrupted copy must be refused.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createStreamSource, shardFileName, shardURL } from "../web/almanac/stream.js";
import { createEphemeris } from "../web/almanac/ephemeris.js";
import { repoSource } from "../bake/almanac/de440-node.mjs";

const M = JSON.parse(readFileSync(new URL("../web/world/de440/manifest.json", import.meta.url), "utf8"));
const W = JSON.parse(readFileSync(new URL("../web/world/world.json", import.meta.url), "utf8")).ephemeris;
const baked = readFileSync(new URL("../web/world/" + W.file, import.meta.url));
const REC = M.layout.recordBytes;
const shardBytes = (k) => { const [first, count] = M.shards[k]; return baked.subarray((first - W.first_block) * REC, (first - W.first_block + count) * REC); };

test("manifest: layout, every block covered once, sizes and the hosting cost stated in docs", () => {
  assert.equal(M.format, "gradsim-de440-stream/1");
  assert.equal(M.base, "/blobs/de440/", "shards are served by the blob store; the trailing slash keeps the file in that directory");
  assert.equal(shardURL(M.base, shardFileName(M.shards[0])), "/blobs/de440/b00000-n16-aa5f46c1c408.bin");
  assert.equal(shardURL("/blobs/de440", shardFileName(M.shards[0])), "/blobs/de440/b00000-n16-aa5f46c1c408.bin");
  let next = 0, bytes = 0;
  for (const [first, count, sha] of M.shards) {
    assert.equal(first, next); assert.match(sha, /^[0-9a-f]{64}$/);
    next += count; bytes += count * REC;
  }
  assert.equal(next, M.layout.blocks);
  assert.equal(bytes, M.totalBytes);
  assert.equal(M.shards.length, 785);
});

test("the shards inside the baked window match the manifest's SHA-256", () => {
  for (const k of [339, 340]) {
    const sha = createHash("sha256").update(shardBytes(k)).digest("hex");
    assert.equal(sha, M.shards[k][2], `shard ${k}`);
  }
});

test("stream source: ensure, verify, evaluate identically to the baked window; refuse a corrupted shard", async () => {
  const served = new Map([339, 340].map((k) => [shardFileName(M.shards[k]), shardBytes(k)]));
  let requests = 0;
  const fetch = async (url) => {
    requests++;
    const b = served.get(url.split("/").pop());
    return b ? { ok: true, status: 200, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) } : { ok: false, status: 404 };
  };
  const s = createStreamSource(M, { base: "https://example.invalid/de440/", fetch });
  const jd = 2461000.5;   // 2025 Nov 10, inside shard 339 (blocks 5424-5439, 2024 Dec 30 to 2026 May 26)
  await s.ensure(jd);
  const a = createEphemeris(s.source), b = createEphemeris(repoSource());
  for (const body of ["sun", "moon", "mars", "jupiter"]) assert.deepEqual(a.state(body, jd).pos, b.state(body, jd).pos);
  const n = requests;
  await s.ensure(jd);
  assert.equal(requests, n, "cached");
  assert.throws(() => s.source(100), /not loaded/);

  const bad = new Map(served);
  const k = shardFileName(M.shards[339]), copy = Buffer.from(served.get(k)); copy[100] ^= 1; bad.set(k, copy);
  const s2 = createStreamSource(M, { base: "https://example.invalid/de440/", fetch: async (url) => ({ ok: true, status: 200, arrayBuffer: async () => { const x = bad.get(url.split("/").pop()); return x.buffer.slice(x.byteOffset, x.byteOffset + x.byteLength); } }) });
  await assert.rejects(s2.ensure(2461000.5), /SHA-256/);
  await assert.rejects(createStreamSource({ ...M, base: null }, { fetch }).ensure(jd), /no base URL/);

  const urls = [];
  const hosted = createStreamSource(M, {
    fetch: async (url) => {
      urls.push(url);
      const b = served.get(url.split("/").pop());
      return b ? { ok: true, status: 200, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) } : { ok: false, status: 404 };
    },
  });
  await hosted.ensure(jd);
  assert.equal(urls[0], `/blobs/de440/${shardFileName(M.shards[339])}`);
});
