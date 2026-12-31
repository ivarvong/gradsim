// The telemetry sink, POST /t: validates what web/telemetry.js sends and writes it to Analytics Engine. GET /t answers the
// page's one question before it sends anything: does usage data start off where this visitor is (usage-region.js)?
//
// Privacy: no IP, no User-Agent string, no cookies, no request headers are stored. The server adds country, colo and
// HTTP protocol from request.cf and a coarse browser and OS family parsed here. Row layout: docs/deploy.md, "Telemetry".
// What visitors are told: web/privacy.html, held to LAYOUT by test/telemetry.test.mjs. The Worker's own request logs
// would keep the IP and every header: cloudflare.config.ts turns them off (invocationLogs).

import { startsOff } from "./usage-region.js";

const SCHEMA = "1";
const MAX_BODY = 8192;          // bytes; a larger body is refused (413)
const MAX_EVENTS = 8;           // per request (a pagehide sends perf + session + at most a few errors)
const ORIGINS = new Set(["https://gradsim.com", "https://gradsim.ivar.workers.dev"]);
const TYPES = new Set(["load", "perf", "env", "error", "session"]);

// Per event type: the client's field names, in order, for blobs 14..20 and doubles 1..20 (docs/deploy.md, "Telemetry").
// A null is a column that held a WebGL2 fact until the page drew with WebGPU only: it stays, as 0, so old rows read the same.
export const LAYOUT = {
  load: { b: ["cache", "nav", "tier"], d: ["ttfb", "dcl", "loadev", "frame1", "ready", "world", "navBytes", "bytes", "reqs", "fromCache", "reval", "navBody"] },
  perf: { b: ["tier", "view", "renderer"], d: ["frames", "p50", "p95", "p99", "over33", "over50", "fps", "max", "heap", "heapLimit", "secs", "seq", "hz", "due", "late", "minutes", "goodMin", "gaps250"] },
  env: { b: ["gpuVendor", "input", "vp", "motion"], d: ["dpr", "cores", "mem", "maxTex", null, null, "max3d", null, null, "touch"] },
  error: { b: ["kind", "msg", "src"], d: ["n", "at"] },
  session: { b: ["end"], d: ["dur", "flying", "live", "visible"] },
};
export const COMMON = ["dev", "mode", "craft", "region"];   // client blobs 8..11, on every event; blob13 is the GPU (also common)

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

export async function sink(request, env) {
  const off = startsOff(request.cf?.country);
  // The version that answered, whole: how a release knows whom it is testing (scripts/cd/smoke.mjs).
  if (request.method === "GET") return Response.json({ off }, { headers: { "cache-control": "no-store", ...(env.VERSION?.id ? { "x-gradsim-version": env.VERSION.id } : {}) } });
  if (request.method !== "POST") return new Response(null, { status: 405, headers: { allow: "GET, POST", "cache-control": "no-store" } });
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
  // `o` is 1 when the visitor switched it on. Without it nothing is kept from where it starts off: not from a page that
  // was open before this rule, nor from one that asked in another country.
  if (off && body.o !== 1) return empty(204);

  const cf = request.cf ?? {};
  const ua = request.headers.get("user-agent") ?? "";
  const server = [str(cf.country ?? "", 2) || "XX", str(cf.colo ?? "", 4), str(cf.httpProtocol ?? "", 12), browserOf(ua), osOf(ua)];
  const version = str(env.VERSION?.id ?? "", 8);
  const common = body.c && typeof body.c === "object" ? body.c : {};
  for (const ev of events) {
    const layout = LAYOUT[ev.t];
    const blobs = [SCHEMA, ev.t, ...server, ...COMMON.map((k) => str(common[k], 16)), version, str(common.gpu, 96), ...layout.b.map((k) => str(ev[k], k === "msg" ? 200 : 96))];
    const doubles = layout.d.map((k) => (k ? num(ev[k]) : 0));
    env.TELEMETRY.writeDataPoint({ indexes: [body.s], blobs, doubles });
  }
  return empty(204);
}
