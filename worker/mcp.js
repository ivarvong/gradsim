// MCP for gradsim, stateless. POST /mcp, JSON-RPC 2.0. No secrets, no session, no per-user state.
// The scene contract is web/scene.js, the same module the page parses. The Worker (worker/index.js) passes the
// catalog and, for find_event, a sample of the baked ephemeris. This file does not fetch and does not keep a cache.

import { parseScene, buildUrl, describeScene, findSolarEclipse } from "../web/scene.js";

const VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const MAX_BODY = 65536;

const TOOLS = [
  {
    name: "build_url",
    description: "Build a canonical gradsim URL from a scene (v=1). Illegal combinations are rejected, not dropped. kind is home, flight, observe or orbit. time is UTC YYYY-MM-DDTHH:MM:SSZ. Flight lat/lon must fall in a region that has a runway (hpn, kbab, bkl). conus is observe only.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        kind: { type: "string", enum: ["home", "flight", "observe", "orbit"] },
        place: { type: "string" }, preset: { type: "string" }, vehicle: { type: "string" },
        start: { type: "string", enum: ["runway", "final"] },
        scenario: { type: "string", description: "The Cessna's weather and failures: calm, xwind, gusty, hot, efato." },
        wx: { type: "string", description: "The Cessna's real or named weather: live, a station (KHPN), a station at an hour (KHPN@2024-07-24T00:00Z), or a preset (cavu, summer-thermals, marine-layer, cold-front-gusty, inversion-haze, microburst). Without time, the light is the weather's hour." },
        wxs: { type: "string", description: "A fetched weather record (the blob GET /wx returns), so the link flies the same air with no fetch." },
        wet: { type: "number", description: "Runway wetness, 0 to 1. Flight only." },
        hide: { type: "array", items: { type: "string" }, description: "Scene layers to switch off (flight, observe)." },
        show: { type: "array", items: { type: "string" }, description: "Scene layers to switch on that are off by default." },
        paused: { type: "boolean", description: "Observe: hold the clock at time." },
        orbit: { type: "string", description: "Orbit: the text after #o= of an orbit link (the burn log since the spawn). Checked and carried, not flown." },
        state: { type: "string", description: "Flight: the text after #s= of a state link, an instant of a flight. It is checked (shape, checksum, vehicle, scenario) and carried, not flown." },
        view: { type: "string", enum: ["cockpit", "chase", "tower", "eye"] },
        lat: { type: "number" }, lon: { type: "number" }, h: { type: "number" },
        ref: { type: "string", enum: ["ellipsoid", "ground", "msl"] },
        bearing: { type: "number" }, el: { type: "number" }, fov: { type: "number" }, vis: { type: "number" },
        time: { type: "string" }, rate: { type: "number" }, live: { type: "boolean" },
        setup: { type: "string", enum: ["leo", "hohmann"] },
        alt: { type: "number" }, spd: { type: "number" }, fpa: { type: "number" }, prop: { type: "number" }, warp: { type: "number" },
        tools: { type: "object", additionalProperties: { type: "string" } },
      },
      required: ["kind"],
    },
  },
  {
    name: "describe_url",
    description: "Parse a gradsim URL or query string into its scene, or return the error. The error names the code and a message; nothing is silently ignored. A flight URL may carry an instant of the flight in its fragment (#s=...): scene.state then says what it holds (vehicle, tick, core build, terrain, scenario, start point, light) or why it cannot be used. The state is read here, not flown and not stored; whether it restores is decided by the page, which refuses a state from another core build or terrain.",
    inputSchema: { type: "object", additionalProperties: false, properties: { url: { type: "string" } }, required: ["url"] },
  },
  {
    name: "list_places",
    description: "Regions, presets, vehicles, modes, the orbit sandbox, and the baked ephemeris window. Coverage is this bake: widening it is a new DE440 span or a new region, not a code change.",
    inputSchema: { type: "object", additionalProperties: false, properties: {} },
  },
  {
    name: "find_event",
    description: "The next solar eclipse (Sun up, discs meeting) at a lat/lon inside a baked region, within the ephemeris window. Returns a sky URL aimed at the Sun, and a flight URL when that point is in a flyable region. Outside every region is an error. The 12 Aug 2026 eclipse (Iceland and Spain) is inside the ephemeris and outside every region.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        lat: { type: "number" }, lon: { type: "number" }, h: { type: "number" },
        from: { type: "string" }, to: { type: "string" },
      },
      required: ["lat", "lon"],
    },
  },
];

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "POST, OPTIONS",
  "access-control-allow-headers": "content-type, accept, mcp-protocol-version",
  "access-control-expose-headers": "mcp-protocol-version",
  "cache-control": "no-store",
};

/** The query and the fragment of a URL, or of a bare query (`?a=b#s=...`, `a=b`). */
function partsOf(url) {
  const s = String(url ?? "").trim();
  if (!s) return { search: "", hash: "" };
  try {
    if (s.startsWith("http://") || s.startsWith("https://")) { const u = new URL(s); return { search: u.search, hash: u.hash }; }
  } catch { /* a query, not a URL */ }
  const at = s.indexOf("#"), query = at < 0 ? s : s.slice(0, at);
  return { search: query.startsWith("?") ? query : "?" + query, hash: at < 0 ? "" : s.slice(at) };
}

function specToSearch(spec) {
  const q = new URLSearchParams();
  if (spec.kind && spec.kind !== "home") q.set("mode", spec.kind);
  const keys = ["place", "preset", "vehicle", "start", "scenario", "wx", "wxs", "wet", "hide", "show", "view", "lat", "lon", "h", "ref", "bearing", "el", "fov", "vis", "rate", "setup", "alt", "spd", "fpa", "prop", "warp"];
  for (const k of keys) if (spec[k] !== undefined && spec[k] !== null && spec[k] !== "") q.set(k, String(spec[k]));
  if (spec.time) q.set("t", String(spec.time));
  if (spec.live === true) q.set("live", "1");
  if (spec.paused === true) q.set("paused", "1");
  if (spec.tools && typeof spec.tools === "object") for (const [k, v] of Object.entries(spec.tools)) q.set(k, String(v));
  const s = q.toString();
  return s ? "?" + s : "";
}

function toolResult(data, isError = false) {
  const text = JSON.stringify(data, null, 2);
  return { content: [{ type: "text", text }], structuredContent: data, isError };
}

function callTool(name, args, ctx) {
  const catalog = ctx.catalog;
  if (name === "list_places") {
    return toolResult({
      places: catalog.regions.map((r) => ({ id: r.id, name: r.name, bounds: r.bounds, modes: r.modes, tz: r.tz })),
      presets: catalog.presets.map((p) => ({ id: p.id, name: p.name, place: p.place, start: p.start })),
      coverage: {
        ephemeris: catalog.ephemeris,
        vehicles: catalog.vehicles,
        scenarios: catalog.scenarios.map((sc) => ({ id: sc.id, name: sc.name })),
        weather: catalog.weather,
        modes: catalog.modes,
        orbit: catalog.orbit,
        notedEvents: catalog.notedEvents,
        defaultPlace: catalog.defaultPlace,
      },
    });
  }
  if (name === "describe_url") {
    const { search, hash } = partsOf(args.url);
    const parsed = parseScene(search, catalog, hash);
    if (!parsed.ok) return toolResult({ ok: false, error: parsed.error }, true);
    // A state that cannot be used does not fail the scene (the page opens the query's start and says why): it is in scene.state.
    return toolResult({ ok: true, url: buildUrl(parsed.scene, catalog), scene: parsed.scene, description: describeScene(parsed.scene, catalog) });
  }
  if (name === "build_url") {
    if (!args || typeof args.kind !== "string") return toolResult({ ok: false, error: { code: "bad-parameter", message: "kind is required." } }, true);
    const fragment = typeof args.state === "string" && args.state ? "#s=" + args.state : typeof args.orbit === "string" && args.orbit ? "#o=" + args.orbit : "";
    const parsed = parseScene(specToSearch(args), catalog, fragment);
    if (!parsed.ok) return toolResult({ ok: false, error: parsed.error }, true);
    // Building is stricter than reading: a state that cannot be this scene's is refused, not left out.
    if (parsed.scene.state && !parsed.scene.state.ok) return toolResult({ ok: false, error: parsed.scene.state.error }, true);
    if (parsed.scene.orbit && !parsed.scene.orbit.ok) return toolResult({ ok: false, error: parsed.scene.orbit.error }, true);
    const url = buildUrl(parsed.scene, catalog);
    return toolResult({ ok: true, url, scene: parsed.scene, description: describeScene(parsed.scene, catalog) });
  }
  if (name === "find_event") return findEvent(args ?? {}, ctx);
  return toolResult({ ok: false, error: { code: "unknown-tool", message: `Unknown tool “${name}”.` } }, true);
}

function findEvent(args, ctx) {
  const catalog = ctx.catalog;
  const lat = args.lat, lon = args.lon;
  if (typeof lat !== "number" || typeof lon !== "number" || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
    return toolResult({ ok: false, error: { code: "bad-parameter", message: "lat and lon are degrees, lat -90 to 90, lon -180 to 180." } }, true);
  }
  const probe = parseScene(`?mode=observe&lat=${lat}&lon=${lon}&h=${args.h ?? 0}`, catalog);
  if (!probe.ok) return toolResult({ ok: false, error: probe.error }, true);
  if (typeof ctx.at !== "function") return toolResult({ ok: false, error: { code: "no-ephemeris", message: "The ephemeris is not loaded." } }, true);
  const [lo, hi] = catalog.ephemeris.usable.map((s) => Date.parse(s));
  let from = args.from ? Date.parse(args.from) : lo;
  let to = args.to ? Date.parse(args.to) : hi;
  if (!Number.isFinite(from) || !Number.isFinite(to)) return toolResult({ ok: false, error: { code: "bad-time", message: "from and to are UTC instants (YYYY-MM-DDTHH:MM:SSZ)." } }, true);
  from = Math.max(from, lo); to = Math.min(to, hi);
  if (from > to) return toolResult({ ok: false, error: { code: "outside-ephemeris", message: `That window misses the usable ephemeris, ${catalog.ephemeris.usable[0]} to ${catalog.ephemeris.usable[1]}.` } }, true);
  const h = args.h ?? 0;
  const hit = findSolarEclipse({ fromMs: from, toMs: to, at: ctx.at(lat, lon, h) });
  if (!hit) return toolResult({ ok: true, event: null, description: `No solar eclipse with the Sun up between ${new Date(from).toISOString()} and ${new Date(to).toISOString()} at ${lat}, ${lon}.` });
  const watch = buildUrl({
    kind: "observe", place: probe.scene.place, preset: null, lat, lon, h, ref: "ellipsoid",
    bearing: Number.isFinite(hit.sunAz) ? Math.round(hit.sunAz * 10) / 10 : 0,
    el: Math.round(hit.sunAlt * 10) / 10, fov: 2, vis: null, time: hit.time, rate: 20, live: false, tools: {},
  }, catalog);
  // A flight URL only when some baked region with a runway contains the point. conus does not, so a
  // point that is only in conus is watchable and not flyable, and `fly` is left out.
  const flyH = 3000;
  const flyParsed = parseScene(`?mode=flight&lat=${lat}&lon=${lon}&h=${flyH}&t=${hit.time}&view=cockpit`, catalog);
  const body = {
    ok: true,
    event: { kind: hit.kind, time: hit.time, separation: hit.sepDeg, covered: hit.covered, sunAltitude: hit.sunAlt, sunAzimuth: hit.sunAz ?? null },
    place: probe.scene.place,
    watch,
    description: describeScene(parseScene(watch, catalog).scene, catalog),
  };
  if (flyParsed.ok) body.fly = buildUrl(flyParsed.scene, catalog);
  return toolResult(body);
}

function rpc(id, result) {
  return { jsonrpc: "2.0", id, result };
}
function rpcError(id, code, message) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}

function dispatch(msg, ctx) {
  if (!msg || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return rpcError(msg?.id ?? null, -32600, "Invalid Request");
  if (msg.method.startsWith("notifications/")) return null;
  const id = msg.id ?? null;
  if (msg.method === "ping") return rpc(id, {});
  if (msg.method === "initialize") {
    const asked = msg.params?.protocolVersion;
    const version = VERSIONS.includes(asked) ? asked : VERSIONS[0];
    return rpc(id, {
      protocolVersion: version,
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: "gradsim", version: "1" },
      instructions: "Scenes are URLs. build_url validates a scene, describe_url reads one, list_places is the bake (regions and the ephemeris window), find_event is the next solar eclipse at a point inside that bake. Ohio on 8 Apr 2024 can be watched from conus and flown from bkl. Nothing here is stored.",
    });
  }
  if (msg.method === "tools/list") return rpc(id, { tools: TOOLS });
  if (msg.method === "tools/call") {
    const name = msg.params?.name;
    const args = msg.params?.arguments ?? {};
    if (typeof name !== "string" || !TOOLS.some((t) => t.name === name)) return rpcError(id, -32602, `Unknown tool “${name}”.`);
    if (!ctx.catalog) return rpcError(id, -32000, "The scene catalog is not loaded.");
    return rpc(id, callTool(name, args, ctx));
  }
  return rpcError(id, -32601, `Method not found: ${msg.method}`);
}

function respond(request, body, status = 200) {
  const accept = request.headers.get("accept") ?? "";
  const headers = { ...CORS };
  if (accept.includes("text/event-stream")) {
    headers["content-type"] = "text/event-stream";
    const data = `event: message\ndata: ${JSON.stringify(body)}\n\n`;
    return new Response(data, { status, headers });
  }
  headers["content-type"] = "application/json";
  return new Response(JSON.stringify(body), { status, headers });
}

/** `ctx` is `{ catalog, at(lat, lon, h) -> (ms) -> { sepDeg, sunAlt, sunR, moonR, sunAz? } }`. */
export async function handleMcp(request, ctx = {}) {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: { ...CORS, allow: "POST, OPTIONS" } });
  if (request.method === "GET" || request.method === "DELETE") {
    return new Response(null, { status: 405, headers: { ...CORS, allow: "POST" } });
  }
  if (request.method !== "POST") return new Response(null, { status: 405, headers: { ...CORS, allow: "POST" } });
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > MAX_BODY) return respond(request, rpcError(null, -32700, "Body too large"), 413);
  let text;
  try { text = await request.text(); } catch { return respond(request, rpcError(null, -32700, "Parse error"), 400); }
  if (text.length > MAX_BODY) return respond(request, rpcError(null, -32700, "Body too large"), 413);
  let msg;
  try { msg = JSON.parse(text); } catch { return respond(request, rpcError(null, -32700, "Parse error"), 400); }
  if (Array.isArray(msg)) {
    const out = msg.map((m) => dispatch(m, ctx)).filter((r) => r !== null);
    if (!out.length) return new Response(null, { status: 202, headers: CORS });
    return respond(request, out);
  }
  const out = dispatch(msg, ctx);
  if (out === null) return new Response(null, { status: 202, headers: CORS });
  return respond(request, out);
}
