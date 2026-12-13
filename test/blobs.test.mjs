// The SQLite blob store (worker/blob-store.js, worker/blobs.js): chunking, Workers Cache headers, auth failing
// closed, keys, and the DE440 manifest's upload list. node:sqlite stands in for the Durable Object's synchronous SQL API.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import worker, { BlobStore as Exported } from "../worker/index.js";
import { BlobStore, authorize, handleBlobs, keyFromPathname, tokensEqual } from "../worker/blobs.js";
import { CHUNK_BYTES, KEY_MAX, MAX_BLOB_BYTES, ensureSchema, etagMatches, etagOf, openBlob, putBlob, validateKey } from "../worker/blob-store.js";
import { createSha256 } from "../worker/sha256.js";
import { shardFileName } from "../web/almanac/stream.js";
import { DE440_SHARDS, decideHead, de440Objects, uploadBlobs } from "../scripts/upload-de440.mjs";

const M = JSON.parse(readFileSync(new URL("../web/world/de440/manifest.json", import.meta.url), "utf8"));

function memorySql() {
  const db = new DatabaseSync(":memory:");
  return {
    exec(q, ...params) {
      const stmt = db.prepare(q);
      if (/^\s*(select|with)\b/i.test(q)) {
        const rows = stmt.all(...params);
        return {
          toArray: () => rows,
          one() {
            if (rows.length !== 1) throw new Error(`expected 1 row, got ${rows.length}`);
            return rows[0];
          },
        };
      }
      stmt.run(...params);
      return { toArray: () => [], one() { throw new Error("no row"); } };
    },
    transactionSync(fn) {
      db.exec("BEGIN");
      try {
        const result = fn();
        db.exec("COMMIT");
        return result;
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
  };
}

function openStore() {
  const sql = memorySql();
  const calls = { get: 0, put: 0, delete: 0 };
  const ctx = {
    storage: { sql },
    blockConcurrencyWhile(fn) { return Promise.resolve().then(() => fn()); },
  };
  const inner = new BlobStore(ctx, {});
  const store = {
    get: (key) => { calls.get += 1; return inner.get(key); },
    head: (key) => inner.head(key),
    put: (...args) => { calls.put += 1; return inner.put(...args); },
    delete: (key) => { calls.delete += 1; return inner.delete(key); },
  };
  return { sql, store, calls, env(token) { return { BLOB_ADMIN_TOKEN: token, BLOBS: { getByName: () => store } }; } };
}

function streamOf(bytes, piece) {
  const data = bytes instanceof Uint8Array ? bytes : new TextEncoder().encode(bytes);
  const step = piece ?? (data.byteLength || 1);
  return new ReadableStream({
    start(controller) {
      for (let i = 0; i < data.byteLength; i += step) controller.enqueue(data.subarray(i, Math.min(data.byteLength, i + step)));
      controller.close();
    },
  });
}

function sha(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

const TOKEN = "test-admin-token";
const req = (path, init = {}) => new Request("https://gradsim.com" + path, init.body ? { duplex: "half", ...init } : init);

test("sha256 matches node across block boundaries and split updates", () => {
  const samples = [
    new Uint8Array(),
    new TextEncoder().encode("abc"),
    crypto.getRandomValues(new Uint8Array(63)),
    crypto.getRandomValues(new Uint8Array(64)),
    crypto.getRandomValues(new Uint8Array(65)),
    crypto.getRandomValues(new Uint8Array(200)),
    crypto.getRandomValues(new Uint8Array(1000)),
  ];
  for (const sample of samples) {
    const hasher = createSha256();
    for (let i = 0; i < sample.byteLength; i += 7) hasher.update(sample.subarray(i, Math.min(sample.byteLength, i + 7)));
    if (sample.byteLength === 0) hasher.update(sample);
    assert.equal(hasher.digest(), sha(sample));
  }
  assert.equal(CHUNK_BYTES, 4 * 1024 * 1024);
  assert.ok(CHUNK_BYTES < 8 * 1024 * 1024);
  assert.equal(MAX_BLOB_BYTES, 1024 * 1024 * 1024);
});

test("keys: traversal, null, slashes, length, and the characters a shard name uses", () => {
  const ok = ["de440/b00000-n16-aa5f46c1c408.bin", "de440/header-9ee32ba94343.bin", "cores/a21aadbe.wasm", "a"];
  for (const key of ok) assert.equal(validateKey(key).ok, true, key);
  const bad = ["", "/a", "a/", "a//b", "a/../b", "..", ".", "a/./b", "a\\b", "a b", "a\0b", "../etc/passwd", "%2e%2e", "a?".repeat(1)];
  for (const key of bad) assert.equal(validateKey(key).ok, false, JSON.stringify(key));
  assert.equal(validateKey("a".repeat(KEY_MAX)).ok, true);
  assert.equal(validateKey("a".repeat(KEY_MAX + 1)).ok, false);
  assert.equal(keyFromPathname("/blobs/de440/header-9ee32ba94343.bin").ok, true);
  assert.equal(keyFromPathname("/blobs/").ok, false);
  assert.equal(keyFromPathname("/blobs/foo/").ok, false);
  assert.equal(keyFromPathname("/other/a").ok, false);
});

test("a multi-chunk blob round-trips, including an exact multiple of the chunk size", async () => {
  const { sql, store } = openStore();
  const body = crypto.getRandomValues(new Uint8Array(20));
  const put = await store.put("cores/demo.wasm", "application/wasm", sha(body), streamOf(body, 3), { chunkBytes: 8, contentLength: body.byteLength });
  assert.equal(put.status, 201);
  const written = await put.json();
  assert.equal(written.existed, false);
  assert.equal(written.sha256, sha(body));
  const rows = sql.exec("SELECT idx, length(data) AS n FROM chunks WHERE key = ? ORDER BY idx", "cores/demo.wasm").toArray();
  assert.deepEqual(rows.map((r) => Number(r.n)), [8, 8, 4]);
  const got = await store.get("cores/demo.wasm");
  assert.equal(got.status, 200);
  assert.equal(got.headers.get("content-type"), "application/wasm");
  assert.equal(got.headers.get("content-length"), "20");
  assert.equal(got.headers.get("etag"), `"${sha(body)}"`);
  assert.equal(got.headers.get("cache-control"), "public, max-age=31536000, immutable");
  assert.deepEqual(new Uint8Array(await got.arrayBuffer()), body);

  const exact = crypto.getRandomValues(new Uint8Array(16));
  const again = await store.put("exact.bin", "application/octet-stream", null, streamOf(exact, 1), { chunkBytes: 8 });
  assert.equal(again.status, 201);
  const parts = sql.exec("SELECT length(data) AS n FROM chunks WHERE key = ? ORDER BY idx", "exact.bin").toArray();
  assert.deepEqual(parts.map((r) => Number(r.n)), [8, 8]);
  assert.deepEqual(new Uint8Array(await (await store.get("exact.bin")).arrayBuffer()), exact);

  const empty = await store.put("empty.bin", "application/octet-stream", sha(new Uint8Array()), streamOf(new Uint8Array()), { chunkBytes: 8 });
  assert.equal(empty.status, 201);
  assert.equal(sql.exec("SELECT count(*) AS n FROM chunks WHERE key = ?", "empty.bin").one().n, 0);
  const none = await store.get("empty.bin");
  assert.equal(none.headers.get("content-length"), "0");
  assert.equal((await none.arrayBuffer()).byteLength, 0);
});

test("the same bytes are idempotent; different bytes are refused; a bad sha stores nothing", async () => {
  const { sql, store } = openStore();
  const body = new Uint8Array([1, 2, 3, 4, 5]);
  const first = await store.put("de440/a.bin", "application/octet-stream", sha(body), streamOf(body), { chunkBytes: 2 });
  assert.equal(first.status, 201);
  const second = await store.put("de440/a.bin", "application/octet-stream", sha(body), streamOf(body), { chunkBytes: 2 });
  assert.equal(second.status, 200);
  assert.equal((await second.json()).existed, true);
  assert.equal(sql.exec("SELECT count(*) AS n FROM chunks WHERE key = ?", "de440/a.bin").one().n, 3, "the second put did not write another copy");
  const clash = await store.put("de440/a.bin", "application/octet-stream", null, streamOf(new Uint8Array([9, 9, 9, 9, 9])), { chunkBytes: 2 });
  assert.equal(clash.status, 409);
  assert.equal((await clash.json()).error, "immutable");
  assert.deepEqual(new Uint8Array(await (await store.get("de440/a.bin")).arrayBuffer()), body);

  const bad = await store.put("de440/b.bin", "application/octet-stream", "ab".repeat(32), streamOf(body), { chunkBytes: 2 });
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).error, "bad-sha256");
  assert.equal(sql.exec("SELECT count(*) AS n FROM blobs WHERE key = ?", "de440/b.bin").one().n, 0);
  assert.equal(sql.exec("SELECT count(*) AS n FROM chunks WHERE key = ?", "de440/b.bin").one().n, 0);
  assert.equal((await store.get("missing.bin")).status, 404);
});

test("GET and HEAD carry Content-Length, ETag and immutable Cache-Control; DELETE purges Workers Cache", async () => {
  const { env, calls } = openStore();
  const pending = [];
  const purges = [];
  const ctx = {
    waitUntil(p) { pending.push(p); },
    cache: { async purge(opts) { purges.push(opts); return { success: true }; } },
  };
  const body = new Uint8Array([7, 8, 9, 10, 11, 12]);
  const put = await handleBlobs(req("/blobs/de440/shard.bin", {
    method: "PUT",
    headers: { authorization: `Bearer ${TOKEN}`, "x-content-sha256": sha(body), "content-type": "application/octet-stream" },
    body: streamOf(body, 2),
  }), env(TOKEN), ctx);
  assert.equal(put.status, 201);
  assert.equal(put.headers.get("cache-control"), "no-store");
  assert.equal(calls.put, 1);

  const head = await handleBlobs(req("/blobs/de440/shard.bin", { method: "HEAD" }), env(TOKEN), ctx);
  assert.equal(head.status, 200);
  assert.equal(await head.text(), "");
  assert.equal(head.headers.get("etag"), `"${sha(body)}"`);
  assert.equal(head.headers.get("content-length"), "6");
  assert.equal(head.headers.get("content-type"), "application/octet-stream");
  assert.equal(head.headers.get("cache-control"), "public, max-age=31536000, immutable");
  assert.equal(calls.get, 1);

  const got = await handleBlobs(req("/blobs/de440/shard.bin"), env(TOKEN), ctx);
  assert.equal(calls.get, 2, "Workers Cache is in front of the Worker; a unit test always reads the store");
  assert.equal(got.headers.get("content-length"), "6");
  assert.deepEqual(new Uint8Array(await got.arrayBuffer()), body);
  const cached304 = await handleBlobs(req("/blobs/de440/shard.bin", { headers: { "if-none-match": `"${sha(body)}"` } }), env(TOKEN), ctx);
  assert.equal(cached304.status, 304);
  assert.equal(cached304.headers.get("cache-control"), "public, max-age=31536000, immutable");

  const missing = await handleBlobs(req("/blobs/nope.bin"), env(TOKEN), ctx);
  assert.equal(missing.status, 404);
  assert.equal(missing.headers.get("cache-control"), "no-store");

  const del = await handleBlobs(req("/blobs/de440/shard.bin", { method: "DELETE", headers: { authorization: `Bearer ${TOKEN}` } }), env(TOKEN), ctx);
  assert.equal(del.status, 204);
  await Promise.all(pending);
  assert.deepEqual(purges, [{ pathPrefixes: ["/blobs/de440/shard.bin"] }]);
  const after = await handleBlobs(req("/blobs/de440/shard.bin"), env(TOKEN), ctx);
  assert.equal(after.status, 404);
});

test("writes fail closed without a token, and a wrong token stores nothing", async () => {
  const { env, calls, store } = openStore();
  const body = new Uint8Array([1, 2, 3]);
  const put = (headers) => handleBlobs(req("/blobs/de440/a.bin", { method: "PUT", headers, body: streamOf(body) }), env(headers === "unset" ? undefined : TOKEN), {});
  assert.equal((await put({})).status, 401);
  assert.equal((await handleBlobs(req("/blobs/de440/a.bin", { method: "PUT", body: streamOf(body) }), {}, {})).status, 503);
  assert.equal((await handleBlobs(req("/blobs/de440/a.bin", { method: "PUT", headers: { authorization: "Bearer x" }, body: streamOf(body) }), { BLOB_ADMIN_TOKEN: "" }, {})).status, 503);
  const wrong = await handleBlobs(req("/blobs/de440/a.bin", { method: "DELETE", headers: { authorization: "Bearer nope" } }), env(TOKEN), {});
  assert.equal(wrong.status, 401);
  assert.equal((await wrong.json()).error, "unauthorized");
  assert.equal(calls.put, 0);
  assert.equal(calls.delete, 0);
  assert.equal((await store.get("de440/a.bin")).status, 404);
  const ok = await handleBlobs(req("/blobs/de440/a.bin", {
    method: "PUT",
    headers: { authorization: `bearer ${TOKEN}`, "content-length": "3" },
    body: streamOf(body),
  }), env(TOKEN), {});
  assert.equal(ok.status, 201);
  const pub = await handleBlobs(req("/blobs/de440/a.bin"), env(TOKEN), {});
  assert.deepEqual(new Uint8Array(await pub.arrayBuffer()), body);
  assert.equal(await tokensEqual(TOKEN, TOKEN), true);
  assert.equal(await tokensEqual("short", TOKEN), false);
  const denied = await authorize(req("/blobs/de440/a.bin"), {});
  assert.equal(denied.status, 503);
});

test("the worker route rejects a bad key before the store and answers GET from the binding", async () => {
  const { env } = openStore();
  const bad = await worker.fetch(req("/blobs/foo/"), env(TOKEN), { waitUntil() {} });
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).error, "invalid-key");
  // The URL parser resolves ".." before the worker sees the path, so this is the key "secret", not a path outside the store.
  const traversal = await worker.fetch(req("/blobs/de440/%2e%2e/secret"), env(TOKEN), { waitUntil() {} });
  assert.equal(traversal.status, 404);
  assert.equal((await traversal.json()).error, "not-found");
  // An encoded slash stays in the key and is rejected, so it cannot add a segment.
  const encodedSlash = await worker.fetch(req("/blobs/foo%2fbar"), env(TOKEN), { waitUntil() {} });
  assert.equal(encodedSlash.status, 400);
  const encodedNull = await worker.fetch(req("/blobs/de440/a%00b.bin"), env(TOKEN), { waitUntil() {} });
  assert.equal(encodedNull.status, 400);
  const unbound = await worker.fetch(req("/blobs/de440/a.bin"), {}, { waitUntil() {} });
  assert.equal(unbound.status, 503);
  assert.equal((await unbound.json()).error, "blob-store-unbound");
  const other = await worker.fetch(req("/nope"), env(TOKEN), { waitUntil() {} });
  assert.equal(other.status, 404);
  assert.equal(Exported, BlobStore);
  const post = await worker.fetch(req("/blobs/de440/a.bin", { method: "POST" }), env(TOKEN), { waitUntil() {} });
  assert.equal(post.status, 405);
  assert.equal(post.headers.get("allow"), "GET, HEAD, PUT, DELETE");
  assert.equal(post.headers.get("cache-control"), "no-store");
});

test("content-length is checked, and a declared hash that matches is stored", async () => {
  const sql = memorySql();
  ensureSchema(sql);
  const body = new Uint8Array([4, 5, 6, 7, 8]);
  const short = await putBlob(sql, "n.bin", streamOf(body), { chunkBytes: 3, contentLength: 4, contentType: "application/octet-stream" });
  assert.equal(short.status, 400);
  assert.equal(short.error, "length-mismatch");
  assert.equal(sql.exec("SELECT count(*) AS n FROM chunks").one().n, 0);
  const ok = await putBlob(sql, "n.bin", streamOf(body, 2), { chunkBytes: 3, contentLength: 5, expectedSha: sha(body).toUpperCase(), contentType: "application/octet-stream" });
  assert.equal(ok.status, 201);
  const opened = openBlob(sql, "n.bin");
  assert.equal(opened.meta.chunk_count, 2);
  assert.equal(etagMatches(etagOf(opened.meta.sha256), opened.meta.sha256), true);
  assert.equal(etagMatches(`W/"${opened.meta.sha256}"`, opened.meta.sha256), false);
});

test("DE440 manifest lists 786 blob keys under /blobs/de440 and the uploader skips matches", async () => {
  assert.equal(M.base, "/blobs/de440/");
  const objects = de440Objects(M);
  assert.equal(objects.length, DE440_SHARDS + 1);
  assert.equal(objects[0].key, `de440/${M.header.file}`);
  assert.equal(objects[0].bytes, 16288);
  assert.equal(objects[1].file, shardFileName(M.shards[0]));
  assert.equal(objects[1].bytes, 16 * M.layout.recordBytes);
  const last = objects[objects.length - 1];
  assert.equal(last.bytes, 12 * M.layout.recordBytes);
  assert.equal(last.bytes, 97728);
  assert.equal(new Set(objects.map((o) => o.key)).size, objects.length);
  for (const o of objects) assert.equal(validateKey(o.key).ok, true, o.key);

  const a = new Uint8Array([1, 2, 3, 4]);
  const b = new Uint8Array([5, 6, 7]);
  const files = [
    { key: "de440/a.bin", file: "a.bin", bytes: a.byteLength, sha256: sha(a) },
    { key: "de440/b.bin", file: "b.bin", bytes: b.byteLength, sha256: sha(b) },
  ];
  const disk = new Map([["a.bin", a], ["b.bin", b]]);
  const stored = new Map();
  let inFlight = 0;
  let maxFlight = 0;
  const fetch = async (url, init = {}) => {
    inFlight += 1;
    maxFlight = Math.max(maxFlight, inFlight);
    try {
      const key = new URL(url).pathname.slice("/blobs/".length);
      if (init.method === "HEAD") {
        const hit = stored.get(key);
        if (!hit) return new Response(null, { status: 404 });
        return new Response(null, { status: 200, headers: { "content-length": String(hit.byteLength), etag: `"${sha(hit)}"` } });
      }
      assert.equal(init.method, "PUT");
      assert.equal(init.headers.authorization, "Bearer upload-token");
      assert.equal(init.headers["x-content-sha256"], sha(init.body));
      stored.set(key, init.body);
      return new Response(null, { status: 201 });
    } finally {
      inFlight -= 1;
    }
  };
  const read = async (file) => disk.get(file.file);
  const first = await uploadBlobs(files.map((f) => ({ ...f })), { origin: "https://gradsim.com/", token: "upload-token", fetch, concurrency: 2, read });
  assert.deepEqual(first, { uploaded: 2, skipped: 0, total: 2 });
  assert.ok(maxFlight <= 2);
  const second = await uploadBlobs(files.map((f) => ({ ...f })), { origin: "https://gradsim.com", token: "upload-token", fetch, concurrency: 2, read });
  assert.deepEqual(second, { uploaded: 0, skipped: 2, total: 2 });
  stored.set("de440/a.bin", new Uint8Array([9, 9, 9, 9]));
  await assert.rejects(
    uploadBlobs(files.map((f) => ({ ...f })), { origin: "https://gradsim.com", token: "upload-token", fetch, read }),
    /different bytes/,
  );
  assert.equal(decideHead(404, new Headers(), files[0]), "upload");
  assert.equal(decideHead(200, new Headers({ "content-length": "4", etag: `"${files[0].sha256}"` }), files[0]), "skip");
  assert.equal(decideHead(200, new Headers({ etag: `"${files[0].sha256}"` }), files[0]), "skip", "a matching ETag with no Content-Length is the same bytes");
  assert.equal(decideHead(200, new Headers({ etag: `"${files[1].sha256}"` }), files[0]), "conflict");
  assert.equal(decideHead(200, new Headers({ "content-length": "4", etag: `W/"${files[0].sha256}"` }), files[0]), "conflict");
  await assert.rejects(uploadBlobs(files, { origin: "https://gradsim.com", token: "", fetch, read }), /BLOB_ADMIN_TOKEN/);
});
