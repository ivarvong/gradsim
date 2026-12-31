// Continuous deployment (scripts/cd/, docs/cd.md), against a Cloudflare of its own: versions, a split, the version
// override header, and a site that serves whichever version the split or the header picks.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { cloudflare, release, settleAfter, CLASSES } from "../scripts/cd/release.mjs";
import { hashedFiles, pageText, sample, smoke } from "../scripts/cd/smoke.mjs";
import { sink } from "../worker/telemetry.js";

const sha = (b) => createHash("sha256").update(b).digest("hex");
const id = (n) => `${String(n).repeat(8)}-0000-4000-8000-000000000000`;
const OLD = id(1), NEW = id(2), OTHER = id(3);

/** A small build: a page, two modules, a core, a few files of the world. */
function build(dir, says) {
  const put = (path, body) => { mkdirSync(dirname(join(dir, path)), { recursive: true }); writeFileSync(join(dir, path), body); return path; };
  const hashed = (stem, ext, body) => { put(`code/${stem}.${ext}`, body); return put(`code/${stem}.${sha(body).slice(0, 12)}.${ext}`, body); };
  const core = hashed("sim", "wasm", "core " + says), page = hashed("page", "js", `load("${core}") // ${says}`);
  put("index.html", `<html><script type="importmap">{"imports":{"/page.js":"/${page}"}}</script> ${says} </html>`);
  put("privacy.html", "<html>privacy</html>"); put("validation.html", "<html>validation</html>");
  for (const f of ["world/world.json", "world/regions.json", "world/conus/manifest.json"]) put(f, "{}");
  for (let i = 0; i < 5; i++) put(`world/tile-${i}.bin`, "tile " + i);
  put("cores/0000aaaa.wasm", "core");
  put("world/de440/manifest.json", JSON.stringify({ base: "/blobs/de440/", header: { file: "header.bin", sha256: sha("ephemeris") } }));
  return dir;
}

/** Cloudflare and the site. builds: { version: directory }. broken(version, path): a status in place of the right answer. */
function world(builds, { broken = () => 0, slow = 0 } = {}) {
  const w = { split: [{ id: OLD, percent: 100 }], calls: [], old: null, lag: 0, stopsDeploying: 0 };
  const cf = {
    live: async () => structuredClone(w.split),
    upload: async (m) => { w.calls.push("upload " + m); return NEW; },
    deploy: async (split) => {
      w.calls.push(split.map((v) => `${v.id === OLD ? "old" : v.id === NEW ? "new" : "other"} ${v.percent}`).join(", "));
      if (w.stopsDeploying > 0) { w.stopsDeploying--; throw new Error("Cloudflare said 500"); }
      w.old = w.split; w.lag = slow; w.split = structuredClone(split);
    },
  };
  const fetch = async (url, init = {}) => {
    const path = new URL(url).pathname, pin = /="([^"]+)"/.exec(init.headers?.["cloudflare-workers-version-overrides"] ?? "")?.[1];
    const split = w.lag > 0 ? (w.lag--, w.old) : w.split;   // a place the deployment has not reached yet
    const v = split.some((x) => x.id === pin) ? pin : split.find((x) => x.percent === 100).id;
    const status = broken(v, path, w);
    if (status) return new Response("broken", { status });
    if (path === "/t") return init.method === "POST" ? new Response(null, { status: 400 }) : Response.json({ off: null }, { headers: { "cache-control": "no-store", "x-gradsim-version": v } });
    if (path === "/mcp") return Response.json({ result: { tools: [{ name: "sky" }] } });
    if (path === "/blobs/de440/header.bin") return new Response("ephemeris");
    const file = { "/": "index.html", "/privacy": "privacy.html", "/validation": "validation.html" }[path] ?? path.slice(1);
    let body; try { body = readFileSync(join(builds[v], file)); } catch { return new Response(null, { status: 404 }); }
    if (path === "/") body = String(body).replace("</html>", `<!-- Cloudflare Pages Analytics --><script defer src='https://static.cloudflareinsights.com/beacon.min.js' data-cf-beacon='{"token": "x"}'></script></html>`);
    const type = file.endsWith(".html") ? "text/html; charset=utf-8" : file.endsWith(".wasm") ? "application/wasm" : file.endsWith(".js") ? "text/javascript" : "application/octet-stream";
    return new Response(body, { headers: { "content-type": type, "cache-control": file.startsWith("code/") ? "public, max-age=31536000, immutable" : "no-cache" } });
  };
  return Object.assign(w, { cf, fetch });
}

async function run(options = {}, extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), "gradsim-cd-")), said = [], saved = [];
  try {
    const builds = { [OLD]: build(join(dir, "old"), "one"), [NEW]: build(join(dir, "new"), "two"), [OTHER]: build(join(dir, "other"), "three") };
    const w = world(builds, options);
    options.before?.(w);
    const code = await release({
      cf: w.cf, message: "abc", wait: async () => { options.meanwhile?.(w); }, log: (s) => said.push(s), save: (s) => saved.push(s),
      check: (version, pinned) => smoke({ origin: "https://site", version, pinned, built: builds[NEW], fetch: w.fetch, least: 2, tries: 1 }), ...extra,
    });
    return { code, w, said: said.join("\n"), saved };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test("a good release: 0 %, the smoke test, 100 %, the live site; nothing is left to settle", async () => {
  const { code, w, saved } = await run();
  assert.equal(code, 0);
  assert.deepEqual(w.calls, ["upload abc", "old 100, new 0", "new 100"]);
  assert.deepEqual(saved, [{ before: OLD, id: NEW }, null]);
});

test("a deployment that is slow to spread is waited for, at 0 % and at 100 %", async () => {
  const { code, w } = await run({ slow: 40 });
  assert.equal(code, 0); assert.equal(w.calls.at(-1), "new 100");
});

for (const [what, path] of [["a missing module", /^\/code\/page\./], ["a page that errors", /^\/$/], ["a Worker that throws", /^\/mcp$/], ["a core that is not there", /\.wasm$/]])
  test(`${what} in the new version: no visitor gets it, and the old one has everything again`, async () => {
    const { code, w, said } = await run({ broken: (v, p) => (v === NEW && path.test(p) ? 500 : 0) });
    assert.equal(code, 1);
    assert.deepEqual(w.calls, ["upload abc", "old 100, new 0", "old 100"]);
    assert.deepEqual(w.split, [{ id: OLD, percent: 100 }]);
    assert.match(said, /smoke test failed at 0 %/);
  });

test("a fault that shows only with all the traffic: the previous version comes back by itself", async () => {
  const { code, w, said } = await run({ broken: (v, p, w) => (v === NEW && w.split.length === 1 && p === "/" ? 503 : 0) });
  assert.equal(code, 1);
  assert.deepEqual(w.calls, ["upload abc", "old 100, new 0", "new 100", "old 100"]);
  assert.match(said, /live site is not right/); assert.match(said, new RegExp(`${OLD} has all the traffic again`));
});

test("a fault that comes and goes does not count as right", async () => {
  let n = 0;
  const { code, w } = await run({ broken: (v, p) => (v === NEW && p === "/" && ++n % 3 === 0 ? 500 : 0) });
  assert.equal(code, 1); assert.deepEqual(w.split, [{ id: OLD, percent: 100 }]);
});

test("an override that is not applied is noticed: the old version answering for the new one is no pass", async () => {
  const { code, w, said } = await run({}, { spread: 4 });
  assert.equal(code, 0, said);
  const old = await run({ before(w) { const f = w.fetch; w.fetch = (u, i = {}) => f(u, { ...i, headers: {} }); } });
  assert.equal(old.code, 1); assert.match(old.said, /was answered by version/); assert.deepEqual(old.w.split, [{ id: OLD, percent: 100 }]);
});

test("the way back is tried three times, and says so when it fails", async () => {
  const twice = await run({ broken: (v, p) => (v === NEW && p === "/" ? 500 : 0), meanwhile(w) { if (w.calls.length === 2) w.stopsDeploying = 2; } });
  assert.equal(twice.code, 1); assert.deepEqual(twice.w.calls.slice(2), ["old 100", "old 100", "old 100"]); assert.deepEqual(twice.w.split, [{ id: OLD, percent: 100 }]);
  const never = await run({ broken: (v, p) => (v === NEW && p === "/" ? 500 : 0), meanwhile(w) { if (w.calls.length === 2) w.stopsDeploying = 9; } });
  assert.equal(never.code, 2); assert.match(never.said, /COULD NOT GO BACK/); assert.deepEqual(never.saved.at(-1), { before: OLD, id: NEW });
});

test("nothing is uploaded while a release by hand is under way, or when main has moved on", async () => {
  const split = await run({ before(w) { w.split = [{ id: OLD, percent: 90 }, { id: OTHER, percent: 10 }]; } });
  assert.equal(split.code, 1); assert.deepEqual(split.w.calls, []);
  const stale = await run({}, { newest: async () => false });
  assert.equal(stale.code, 1); assert.deepEqual(stale.w.calls, []);
  let asked = 0;
  const overtaken = await run({}, { newest: async () => ++asked === 1 });
  assert.equal(overtaken.code, 1); assert.deepEqual(overtaken.w.calls, ["upload abc", "old 100, new 0", "old 100"]);
});

test("a leftover at 0 % does not stop the next release", async () => {
  const { code, w } = await run({ before(w) { w.split = [{ id: OLD, percent: 100 }, { id: OTHER, percent: 0 }]; } });
  assert.equal(code, 0); assert.deepEqual(w.split, [{ id: NEW, percent: 100 }]);
});

test("a deployment made by hand during the smoke test stands", async () => {
  const { code, w, said } = await run({ meanwhile(w) { if (w.calls.length === 2 && ++w.looks === 2) w.split = [{ id: OTHER, percent: 100 }, { id: NEW, percent: 0 }]; }, before(w) { w.looks = 0; } });
  assert.equal(code, 1); assert.deepEqual(w.split[0], { id: OTHER, percent: 100 }); assert.match(said, /Theirs stands/);
});

test("a cancelled run goes back, and one that was killed is settled afterwards", async () => {
  const stop = { asked: false };
  const { code, w } = await run({ meanwhile(w) { if (w.calls.at(-1) === "new 100") stop.asked = true; } }, { stop });
  assert.equal(code, 1); assert.equal(w.calls.at(-1), "old 100");
  const state = { before: OLD, id: NEW }, log = () => {};
  for (const [split, after] of [[[{ id: NEW, percent: 100 }], OLD], [[{ id: OLD, percent: 100 }, { id: NEW, percent: 0 }], OLD], [[{ id: OTHER, percent: 100 }], OTHER]]) {
    const w = world({}); w.split = split;
    assert.equal(await settleAfter({ cf: w.cf, state, log }), 0); assert.deepEqual(w.split, [{ id: after, percent: 100 }]);
  }
  const quiet = world({}); assert.equal(await settleAfter({ cf: quiet.cf, state: null, log }), 0); assert.deepEqual(quiet.calls, []);
});

test("Cloudflare's command line: what is asked of it, and what is read from its answers", async () => {
  const asked = [], answers = {
    list: "A new version of cf is out.\n" + JSON.stringify({ deployments: [{ id: "d", versions: [{ version_id: OLD, percentage: 100 }] }, { id: "c", versions: [{ version_id: OTHER, percentage: 100 }] }] }),
    create: `Uploaded gradsim (12.3 sec)\nWorker Version ID: ${NEW}\n`,
  };
  const cf = cloudflare({ worker: "gradsim", run: async (a) => { asked.push(a); return answers[a[2]] ?? ""; } });
  assert.deepEqual(await cf.live(), [{ id: OLD, percent: 100 }]);
  assert.equal(await cf.upload("m"), NEW);
  await cf.deploy([{ id: OLD, percent: 100 }, { id: NEW, percent: 0 }]);
  assert.deepEqual(asked[1], ["workers", "versions", "create", "--prebuilt", "--message", "m"]);
  assert.deepEqual(asked[2], ["workers", "deployments", "create", "--worker", "gradsim", "--strategy", "percentage", "--versions", JSON.stringify([{ version_id: OLD, percentage: 100 }, { version_id: NEW, percentage: 0 }])]);
  answers.create = "--dry-run: exiting now."; await assert.rejects(cf.upload("m"), /named no version/);
});

test("what the smoke test reads: the page without the edge's script, the hashed files, a steady sample", () => {
  assert.equal(pageText("<p>a  b</p>\n<!-- Cloudflare Pages Analytics --><script defer src='https://static.cloudflareinsights.com/beacon.min.js'></script><!-- End Cloudflare Pages Analytics -->"), "<p>ab</p>");
  assert.notEqual(pageText("<script src=evil.js></script>"), "");
  assert.deepEqual(hashedFiles(['"/code/a/b.0123456789ab.js" "code/sim.ba9876543210.wasm" "/code/a/b.js"']), [["/code/a/b.0123456789ab.js", "0123456789ab"], ["/code/sim.ba9876543210.wasm", "ba9876543210"]]);
  assert.deepEqual(sample([0, 1, 2, 3, 4, 5, 6, 7, 8, 9], 3), [0, 3, 6]);
});

test("the Worker says which version answered, and the live Durable Object classes are the configuration's", async () => {
  const r = await sink(new Request("https://gradsim.com/t"), { VERSION: { id: NEW } });
  assert.equal(r.headers.get("x-gradsim-version"), NEW);
  assert.equal((await sink(new Request("https://gradsim.com/t"), {})).headers.get("x-gradsim-version"), null);
  const exported = readFileSync(new URL("../cloudflare.config.ts", import.meta.url), "utf8").split(/\n    exports: \{/)[1].split("\n    },")[0];
  assert.deepEqual([...exported.matchAll(/(\w+): exports\.durableObject/g)].map((m) => m[1]), CLASSES);
});
