// The gradsim Worker: the telemetry sink at POST /t (web/telemetry.js), a stateless MCP endpoint at POST /mcp
// (worker/mcp.js), the /code/ assets (cloudflare.config.ts: assets.runWorkerFirst), and a cached proxy for the
// dated MODIS tiles the altitude mosaic asks for. A hashed /code/ name the selected version does not have is
// answered from the unhashed copy of that file, no-store. Anything else that matches no asset is the same bare
// 404 the assets layer gives.
import { handleMcp } from "./mcp.js";
import { createSky } from "../web/sky.js";
import { catalogFromWorld, angularSeparation } from "../web/scene.js";
//
// Privacy: no IP, no User-Agent string, no cookies, no request headers are stored. The server adds country, colo and
// HTTP protocol from request.cf and a coarse browser and OS family parsed here. Row layout: docs/deploy.md, "Telemetry".

const SCHEMA = "1";
const MAX_BODY = 8192;          // bytes; a larger body is refused (413)
const MAX_EVENTS = 8;           // per request (a pagehide sends perf + session + at most a few errors)
const ORIGINS = new Set(["https://gradsim.com", "https://gradsim.ivar.workers.dev"]);
const TYPES = new Set(["load", "perf", "env", "error", "session"]);

// Per event type: the client's field names, in order, for blobs 14..20 and doubles 1..20 (docs/deploy.md, "Telemetry").
const LAYOUT = {
  load: { b: ["cache", "nav", "tier"], d: ["ttfb", "dcl", "loadev", "frame1", "ready", "world", "navBytes", "bytes", "reqs", "fromCache", "reval", "navBody"] },
  perf: { b: ["tier", "view"], d: ["frames", "p50", "p95", "p99", "over33", "over50", "fps", "max", "heap", "heapLimit", "secs", "seq"] },
  env: { b: ["gpuVendor", "input", "vp", "motion"], d: ["dpr", "cores", "mem", "maxTex", "maxRb", "maxSamples", "max3d", "maxUnits", "floatRt", "touch"] },
  error: { b: ["kind", "msg", "src"], d: ["n", "at"] },
  session: { b: ["end"], d: ["dur", "flying", "live", "visible"] },
};
const COMMON = ["dev", "mode", "craft", "region"];   // client blobs 8..11, on every event; blob13 is the GPU (also common)

const empty = (status) => new Response(null, { status, headers: { "cache-control": "no-store" } });

/** Printable ASCII only, trimmed to n characters (strings come from the page, so treat them as hostile). */
function str(v, n) {
  if (typeof v !== "string") return "";
  return v.replace(/[^\x20-\x7e]/g, "?").slice(0, n);
}
function num(v) {
  return typeof v === "number" && Number.isFinite(v) ? Math.max(-1e12, Math.min(1e12, v)) : 0;
}

function browserOf(ua) {
  if (/HeadlessChrome|Lighthouse|bot|crawl|spider/i.test(ua)) return "headless";
  if (/Edg\//.test(ua)) return "edge";
  if (/SamsungBrowser/.test(ua)) return "samsung";
  if (/Firefox\/|FxiOS/.test(ua)) return "firefox";
  if (/CriOS|Chrome\//.test(ua)) return "chrome";
  if (/Safari\//.test(ua) && /Version\//.test(ua)) return "safari";
  if (/AppleWebKit/.test(ua)) return "webview";
  return "other";
}
function osOf(ua) {
  if (/iPhone|iPod/.test(ua)) return "ios";
  if (/iPad/.test(ua)) return "ipados";
  if (/Android/.test(ua)) return "android";
  if (/CrOS/.test(ua)) return "chromeos";
  if (/Mac OS X|Macintosh/.test(ua)) return "macos";
  if (/Windows/.test(ua)) return "windows";
  if (/Linux/.test(ua)) return "linux";
  return "other";
}

async function sink(request, env) {
  if (request.method !== "POST") return new Response(null, { status: 405, headers: { allow: "POST" } });
  const origin = request.headers.get("origin");
  if (origin && !ORIGINS.has(origin)) return empty(403);
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > MAX_BODY) return empty(413);
  // Read at most MAX_BODY + 1 bytes even when the length is not declared (chunked).
  const reader = request.body?.getReader();
  if (!reader) return empty(400);
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY) { await reader.cancel(); return empty(413); }
    chunks.push(value);
  }
  let body;
  try {
    const bytes = new Uint8Array(size);
    let at = 0;
    for (const c of chunks) { bytes.set(c, at); at += c.byteLength; }
    body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return empty(400);
  }
  if (!body || body.v !== 1 || typeof body.s !== "string" || !/^[0-9a-z]{12}$/.test(body.s)) return empty(400);
  const events = body.e;
  if (!Array.isArray(events) || events.length === 0 || events.length > MAX_EVENTS) return empty(400);
  if (!events.every((ev) => ev && typeof ev === "object" && TYPES.has(ev.t))) return empty(400);

  const cf = request.cf ?? {};
  const ua = request.headers.get("user-agent") ?? "";
  const server = [str(cf.country ?? "", 2) || "XX", str(cf.colo ?? "", 4), str(cf.httpProtocol ?? "", 12), browserOf(ua), osOf(ua)];
  const version = str(env.VERSION?.id ?? "", 8);
  const common = body.c && typeof body.c === "object" ? body.c : {};
  for (const ev of events) {
    const layout = LAYOUT[ev.t];
    const blobs = [SCHEMA, ev.t, ...server, ...COMMON.map((k) => str(common[k], 16)), version, str(common.gpu, 96), ...layout.b.map((k) => str(ev[k], k === "msg" ? 200 : 96))];
    const doubles = layout.d.map((k) => num(ev[k]));
    env.TELEMETRY.writeDataPoint({ indexes: [body.s], blobs, doubles });
  }
  return empty(204);
}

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
  return {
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
// manifest has no new hash (version skew). The miss is answered with that copy, so the hash the page named does not 404.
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

// Dated MODIS Terra true colour. The page asks for /gibs/<YYYY-MM-DD>/<z>/<y>/<x>.jpg and this
// fetches that one GIBS tile, then keeps it in the Workers Cache. Not KV, not D1.
const GIBS_TILE = /^\/gibs\/(\d{4}-\d{2}-\d{2})\/([0-9])\/(\d+)\/(\d+)\.jpg$/;

async function gibsTile(request) {
  if (request.method !== "GET" && request.method !== "HEAD") return empty(405);
  const url = new URL(request.url);
  const m = GIBS_TILE.exec(url.pathname);
  if (!m) return empty(404);
  const day = m[1], z = Number(m[2]), y = Number(m[3]), x = Number(m[4]);
  const n = 2 ** z;
  if (z > 9 || y >= n || x >= n) return empty(404);
  const key = new Request(url.origin + url.pathname, { method: "GET" });
  const cache = globalThis.caches?.default;
  if (cache) {
    const hit = await cache.match(key);
    if (hit) return hit;
  }
  const upstream = "https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/MODIS_Terra_CorrectedReflectance_TrueColor/default/"
    + day + "/GoogleMapsCompatible_Level9/" + z + "/" + y + "/" + x + ".jpg";
  const res = await fetch(upstream);
  if (!res.ok) return new Response(null, { status: res.status, headers: { "cache-control": "no-store" } });
  const headers = new Headers();
  headers.set("content-type", "image/jpeg");
  headers.set("cache-control", "public, max-age=86400");
  headers.set("access-control-allow-origin", "*");
  const out = new Response(res.body, { status: 200, headers });
  if (cache) { try { await cache.put(key, out.clone()); } catch { /* still serve the tile */ } }
  return out;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/t") return sink(request, env);
    if (url.pathname.startsWith("/gibs/")) return gibsTile(request);
    if (url.pathname === "/mcp") {
      try { return await handleMcp(request, await bake(env, request)); }
      catch (err) { return new Response(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32000, message: String(err?.message ?? err) } }), { status: 500, headers: { "content-type": "application/json", "cache-control": "no-store" } }); }
    }
    if (url.pathname.startsWith("/code/")) {
      const asset = await codeAsset(request, env);
      if (asset) return asset;
    }
    return new Response(null, { status: 404 });
  },
};
