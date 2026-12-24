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

});

test("a hashed wasm miss is a 404: the twin is another build of the core, and is never served for the one asked for", async () => {
  const env = { ASSETS: assets({ "/code/sim.wasm": "another-build", "/code/ext/autopilot.wasm": "another-autopilot", [`/code/sim.${HASH}.wasm`]: "this-build" }) };
  const hit = await get(`/code/sim.${HASH}.wasm`, env);
  assert.equal(await hit.text(), "this-build");
  assert.equal(hit.headers.get("cache-control"), "public, max-age=31536000, immutable");
  env.ASSETS.seen.length = 0;
  for (const path of ["/code/sim.ba9876543210.wasm", "/code/ext/autopilot.ba9876543210.wasm"]) {
    const miss = await get(path, env);
    assert.equal(miss.status, 404);
    assert.equal(await miss.text(), "");
    assert.equal(miss.headers.get("cache-control"), "no-store");
  }
  assert.deepEqual(env.ASSETS.seen, ["/code/sim.ba9876543210.wasm", "/code/ext/autopilot.ba9876543210.wasm"], "the unhashed twin is not even fetched");
  // The twin asked for by its own name is still itself, revalidated.
  const twin = await get("/code/sim.wasm", env);
  assert.equal(await twin.text(), "another-build");
  assert.equal(twin.headers.get("cache-control"), "no-cache");
});

test("a miss of both names is a bare 404, and the unhashed path is not fetched twice", async () => {
  const env = { ASSETS: assets({}) };
  const res = await get(`/code/missing.${HASH}.js`, env);
  assert.equal(res.status, 404);
  assert.equal(await res.text(), "");
  assert.equal(res.headers.get("cache-control"), "no-store");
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
  assert.equal(post.headers.get("cache-control"), "no-store");
  assert.deepEqual(env.ASSETS.seen, []);
  const head = await get(`/code/nope.${HASH}.js`, env, "HEAD");
  assert.equal(head.status, 404);
  assert.equal(await head.text(), "");
  assert.equal(head.headers.get("cache-control"), "no-store");
  const other = await get("/favicon.ico", env);
  assert.equal(other.status, 404);
  assert.equal(other.headers.get("cache-control"), "no-store");
  assert.deepEqual(env.ASSETS.seen, [`/code/nope.${HASH}.js`, "/code/nope.js"]);
  const beacon = await get("/t", env);
  assert.equal(beacon.status, 200); assert.equal(beacon.headers.get("cache-control"), "no-store");   // the page asks whether usage data starts off
  assert.equal(beacon.headers.get("cache-control"), "no-store");
});
