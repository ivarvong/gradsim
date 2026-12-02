// A hashed /code/ URL must not 404 while a deploy is still spreading. The Worker answers the miss from the
// unhashed twin and marks that response no-store, so the stand-in is not cached for a year under the hashed name.
import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../worker/index.js";

const HASH = "0123456789ab";

function assets(files) {
  const seen = [];
  return {
    seen,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      seen.push(path);
      const body = files[path];
      if (body == null) return new Response(null, { status: 404, headers: { "cache-control": "public, max-age=31536000, immutable" } });
      return new Response(body, {
        status: 200,
        headers: { "content-type": path.endsWith(".wasm") ? "application/wasm" : "text/javascript", "cache-control": "public, max-age=31536000, immutable", etag: '"asset"' },
      });
    },
  };
}

const get = (path, env, method = "GET") => worker.fetch(new Request("https://gradsim.com" + path, { method }), env);

test("a hashed hit is the immutable file", async () => {
  const env = { ASSETS: assets({ [`/code/gfx/tone.${HASH}.js`]: "new" }) };
  const res = await get(`/code/gfx/tone.${HASH}.js`, env);
  assert.equal(res.status, 200);
  assert.equal(await res.text(), "new");
  assert.equal(res.headers.get("cache-control"), "public, max-age=31536000, immutable");
  assert.deepEqual(env.ASSETS.seen, [`/code/gfx/tone.${HASH}.js`]);
});

test("a hashed miss is the unhashed twin, and the browser must not store it", async () => {
  const env = { ASSETS: assets({ "/code/gfx/tone.js": "previous", "/code/sim.wasm": "wasm-bytes" }) };
  const res = await get(`/code/gfx/tone.${HASH}.js?x=1`, env);
  assert.equal(res.status, 200);
  assert.equal(await res.text(), "previous");
  assert.equal(res.headers.get("content-type"), "text/javascript");
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal(res.headers.get("cache-control").includes("immutable"), false);
  assert.deepEqual(env.ASSETS.seen, [`/code/gfx/tone.${HASH}.js`, "/code/gfx/tone.js"]);

  const wasm = await get(`/code/sim.${HASH}.wasm`, env);
  assert.equal(wasm.status, 200);
  assert.equal(await wasm.text(), "wasm-bytes");
  assert.equal(wasm.headers.get("content-type"), "application/wasm");
  assert.equal(wasm.headers.get("cache-control"), "no-store");
});

test("a miss of both names is a bare 404, and the unhashed path is not fetched twice", async () => {
  const env = { ASSETS: assets({}) };
  const res = await get(`/code/missing.${HASH}.js`, env);
  assert.equal(res.status, 404);
  assert.equal(await res.text(), "");
  assert.deepEqual(env.ASSETS.seen, [`/code/missing.${HASH}.js`, "/code/missing.js"]);

  const plainStore = assets({});
  const plain = await get("/code/missing.js", { ASSETS: plainStore });
  assert.equal(plain.status, 404);
  assert.deepEqual(plainStore.seen, ["/code/missing.js"]);
});

test("the unhashed twin, fetched directly, revalidates instead of pinning for a year", async () => {
  const store = assets({ "/code/gfx/tone.js": "current" });
  const res = await get("/code/gfx/tone.js", { ASSETS: store });
  assert.equal(res.status, 200);
  assert.equal(await res.text(), "current");
  assert.equal(res.headers.get("cache-control"), "no-cache");
  assert.deepEqual(store.seen, ["/code/gfx/tone.js"]);
});

test("only GET and HEAD read /code/, and a non-asset path stays a 404", async () => {
  const env = { ASSETS: assets({ [`/code/gfx/tone.${HASH}.js`]: "new" }) };
  const post = await get(`/code/gfx/tone.${HASH}.js`, env, "POST");
  assert.equal(post.status, 404);
  assert.deepEqual(env.ASSETS.seen, []);
  const head = await get(`/code/nope.${HASH}.js`, env, "HEAD");
  assert.equal(head.status, 404);
  assert.equal(await head.text(), "");
  const other = await get("/favicon.ico", env);
  assert.equal(other.status, 404);
  assert.deepEqual(env.ASSETS.seen, [`/code/nope.${HASH}.js`, "/code/nope.js"]);
  const beacon = await get("/t", env);
  assert.equal(beacon.status, 405);
});
