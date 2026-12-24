// The gradsim Worker: the telemetry sink at POST /t (worker/telemetry.js, from web/telemetry.js), a stateless MCP endpoint at POST /mcp
// (worker/mcp.js), real weather at GET /wx (worker/wx.js), immutable blobs at /blobs/<key> (worker/blobs.js), and the
// /code/ assets (cloudflare.config.ts: assets.runWorkerFirst). A hashed /code/ name the
// selected version does not have is answered from the unhashed copy of that file, no-store. Anything else that
// matches no asset is the same bare 404 the assets layer gives.
import { handleMcp } from "./mcp.js";
import { handleWx } from "./wx.js";
import { handleBlobs, BlobStore } from "./blobs.js";
import { sink } from "./telemetry.js";

export { BlobStore };
import { createSky } from "../web/sky.js";
import { catalogFromWorld, angularSeparation } from "../web/scene.js";
import { eclipseRows } from "../web/almanac/catalogue.js";

// The DE440 file and the two JSON manifests are immutable public assets. This cache is that file, not a user.
let baked = null;
function bake(env, request) {
  if (!baked) baked = loadBake(env, request);
  return baked;
}
async function loadBake(env, request) {
  const origin = new URL(request.url).origin;
  const get = async (path) => {
    const res = await env.ASSETS.fetch(new Request(origin + path));
    if (!res.ok) throw new Error(path + " " + res.status);
    return res;
  };
  const regions = await (await get("/world/regions.json")).json();
  const world = await (await get("/world/world.json")).json();
  const bytes = await (await get("/world/" + world.ephemeris.file)).arrayBuffer();
  const sky = createSky(bytes, world.ephemeris);
  // The eclipse catalogue (web/world/eclipses/): read on the first catalogue question, the paths a century at a time.
  let rows = null;
  const paths = new Map();
  return {
    eclipses: {
      rows: () => (rows ??= get("/world/eclipses/index.json").then((r) => r.json()).then(eclipseRows)),
      paths: (century) => {
        if (!paths.has(century)) paths.set(century, get(`/world/eclipses/paths/${century}.json`).then((r) => r.json()).catch(() => null));
        return paths.get(century);
      },
    },
    catalog: catalogFromWorld(regions, world.ephemeris),
    at(lat, lon, h) {
      return (ms) => {
        const s = sky.at(new Date(ms), lat, lon, h);
        return {
          sepDeg: angularSeparation({ azimuth: s.sun.azimuth, altitude: s.sun.trueAltitude }, { azimuth: s.moon.azimuth, altitude: s.moon.trueAltitude }),
          sunAlt: s.sun.trueAltitude, sunAz: s.sun.azimuth, sunR: s.sunRadius, moonR: s.moonRadius,
        };
      };
    },
  };
}

// scripts/build.mjs names a file code/<dir>/<name>.<sha256:12>.<ext> and writes the same bytes at code/<dir>/<name>.<ext>.
// During a deploy, one location can serve the new index.html while another still has the previous version, whose
// manifest has no new hash (version skew). A JS miss is answered with that copy, so the hash the page named does not 404.
// A wasm miss is not: see below.
const HASHED_CODE = /^\/code\/(.+)\.([0-9a-f]{12})\.(js|wasm)$/;

function withCache(response, cacheControl) {
  const headers = new Headers(response.headers);
  headers.set("cache-control", cacheControl);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

async function codeAsset(request, env) {
  if (request.method !== "GET" && request.method !== "HEAD") return null;
  if (!env.ASSETS) return null;
  const url = new URL(request.url);
  const hit = await env.ASSETS.fetch(request);
  // The unhashed twin changes every deploy. A direct request must revalidate; the /code/* header would pin it for a year.
  if (hit.status !== 404) return HASHED_CODE.test(url.pathname) ? hit : withCache(hit, "no-cache");
  const m = HASHED_CODE.exec(url.pathname);
  if (!m) return null;
  // Not for WebAssembly. A JS module from the neighbouring version still runs; a core from it is another build, and
  // flight states and logs are tied to the exact build (web/core-archive.js). The miss stays a 404.
  if (m[3] === "wasm") return null;
  const plain = `/code/${m[1]}.${m[3]}`;
  if (plain.includes("..")) return null;
  const fallbackUrl = new URL(request.url);
  fallbackUrl.pathname = plain;
  fallbackUrl.search = "";
  const fallback = await env.ASSETS.fetch(new Request(fallbackUrl, request));
  // no-store: the stand-in must not be cached for a year under the hashed URL it stood in for.
  if (fallback.status === 404) return null;
  return withCache(fallback, "no-store");
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === "/t") return sink(request, env);
    // Real weather (worker/wx.js): METAR, TAF and a profile, reduced to the page's weather record. Cache-Control picks the TTL.
    if (url.pathname === "/wx") return handleWx(request);
    // Immutable blobs (worker/blobs.js). DE440 shards are /blobs/de440/<file>. Reads are public; writes need the admin token.
    if (url.pathname.startsWith("/blobs/")) return handleBlobs(request, env, ctx);
    if (url.pathname === "/mcp") {
      try { return await handleMcp(request, await bake(env, request)); }
      catch (err) { return new Response(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32000, message: String(err?.message ?? err) } }), { status: 500, headers: { "content-type": "application/json", "cache-control": "no-store" } }); }
    }
    if (url.pathname.startsWith("/code/")) {
      const asset = await codeAsset(request, env);
      if (asset) return asset;
    }
    return new Response(null, { status: 404, headers: { "cache-control": "no-store" } });
  },
};
