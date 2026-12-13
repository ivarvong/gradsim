// GET and HEAD /blobs/<key> are public and immutable. PUT and DELETE require env.BLOB_ADMIN_TOKEN and fail closed
// when that secret is unset. The bytes live in one SQLite Durable Object (BlobStore); caches.default sits in front
// of reads. cf declares the class with exports.durableObject({ storage: "sqlite" }) in cloudflare.config.ts.
import {
  STORE_NAME, deleteBlob, ensureSchema, etagOf, openBlob, putBlob, validateKey,
} from "./blob-store.js";

const DurableObject = await loadDurableObject();

async function loadDurableObject() {
  try {
    return (await import("cloudflare:workers")).DurableObject;
  } catch (err) {
    // Node runs the same modules under node --test (check.sh). Workers resolve this specifier; Node does not.
    if (err?.code === "ERR_UNSUPPORTED_ESM_URL_SCHEME") return class {};
    throw err;
  }
}

export class BlobStore extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.#sql = ctx.storage.sql;
    this.#writes = Promise.resolve();
    // Schema only. Request work is not wrapped in blockConcurrencyWhile: that would queue the whole object
    // behind every upload, including the body read.
    this.#ready = ctx.blockConcurrencyWhile(async () => {
      ensureSchema(this.#sql);
    });
  }

  #sql;
  #ready;
  #writes;

  #exclusive(fn) {
    const run = this.#writes.then(async () => {
      await this.#ready;
      return fn();
    });
    this.#writes = run.then(() => {}, () => {});
    return run;
  }

  async get(key) {
    await this.#ready;
    return respond(openBlob(this.#sql, key));
  }

  async head(key) {
    const res = await this.get(key);
    if (res.status !== 200) return res;
    await res.body?.cancel();
    return new Response(null, { status: 200, headers: res.headers });
  }

  async put(key, contentType, expectedSha, body, opts) {
    return this.#exclusive(() => putResponse(this.#sql, key, body, contentType, expectedSha, opts));
  }

  async delete(key) {
    return this.#exclusive(() => {
      const result = deleteBlob(this.#sql, key);
      if (result.status === 204) return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
      return errorResponse(result.status, result.error, result.message);
    });
  }
}

function respond(result) {
  if (result.status !== 200) return errorResponse(result.status, result.error, result.message);
  return new Response(result.stream, { status: 200, headers: cacheHeaders(result.meta) });
}

async function putResponse(sql, key, body, contentType, expectedSha, opts) {
  const result = await putBlob(sql, key, body ?? emptyStream(), {
    contentType: contentType ?? "application/octet-stream",
    expectedSha,
    contentLength: opts?.contentLength ?? null,
    chunkBytes: opts?.chunkBytes,
    now: opts?.now,
  });
  if (result.status !== 200 && result.status !== 201) return errorResponse(result.status, result.error, result.message);
  return Response.json(
    { key: result.meta.key, size: result.meta.size, sha256: result.meta.sha256, etag: etagOf(result.meta.sha256), existed: result.existed },
    { status: result.status, headers: { "cache-control": "no-store", etag: etagOf(result.meta.sha256) } },
  );
}

function cacheHeaders(meta) {
  return {
    "content-type": meta.content_type,
    "content-length": String(meta.size),
    etag: etagOf(meta.sha256),
    "cache-control": "public, max-age=31536000, immutable",
  };
}

function errorResponse(status, error, message) {
  return Response.json(
    { error: error ?? "error", message: message ?? "" },
    { status, headers: { "cache-control": "no-store" } },
  );
}

function emptyStream() {
  return new ReadableStream({ start(controller) { controller.close(); } });
}

/** Hash both tokens before comparing so a length mismatch is not a timing signal. */
export async function tokensEqual(provided, expected) {
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(provided)),
    crypto.subtle.digest("SHA-256", enc.encode(expected)),
  ]);
  const x = new Uint8Array(a);
  const y = new Uint8Array(b);
  const equal = crypto.subtle.timingSafeEqual;
  if (typeof equal === "function") return equal.call(crypto.subtle, x, y);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

export async function authorize(request, env) {
  const expected = env?.BLOB_ADMIN_TOKEN;
  if (typeof expected !== "string" || expected.length === 0) {
    return { ok: false, status: 503, error: "admin-token-unconfigured", message: "blob writes are disabled until BLOB_ADMIN_TOKEN is set" };
  }
  const header = request.headers.get("authorization") ?? "";
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header);
  const provided = match ? match[1] : "";
  if (!await tokensEqual(provided, expected)) {
    return { ok: false, status: 401, error: "unauthorized", message: "the blob admin token is missing or wrong" };
  }
  return { ok: true };
}

/** The path after /blobs/, rejected unless it is a strict blob key. `pathname` is already URL-decoded. */
export function keyFromPathname(pathname) {
  const prefix = "/blobs/";
  if (typeof pathname !== "string" || !pathname.startsWith(prefix)) {
    return { ok: false, error: "invalid-key", message: "a blob key is required" };
  }
  return validateKey(pathname.slice(prefix.length));
}

function stubOf(env) {
  const ns = env?.BLOBS;
  if (!ns) return null;
  if (typeof ns.getByName === "function") return ns.getByName(STORE_NAME);
  if (typeof ns.idFromName === "function" && typeof ns.get === "function") return ns.get(ns.idFromName(STORE_NAME));
  return null;
}

function contentTypeOf(request) {
  const raw = request.headers.get("content-type");
  if (raw == null || raw.trim() === "") return { ok: true, value: "application/octet-stream" };
  const media = raw.split(";")[0].trim().toLowerCase();
  if (media.length === 0 || media.length > 127) return { ok: false, message: "content type must be a short media type" };
  return { ok: true, value: media };
}

function contentLengthOf(request) {
  const raw = request.headers.get("content-length");
  if (raw == null || raw === "") return { ok: true, value: null };
  if (!/^\d+$/.test(raw)) return { ok: false, message: "content-length is not a byte count" };
  const n = Number(raw);
  if (!Number.isSafeInteger(n)) return { ok: false, message: "content-length is not a byte count" };
  return { ok: true, value: n };
}

function cacheRequest(request) {
  const url = new URL(request.url);
  url.search = "";
  url.hash = "";
  return new Request(url.toString(), { method: "GET" });
}

/**
 * @param {Request} request
 * @param {{ BLOBS?: object, BLOB_ADMIN_TOKEN?: string }} env
 * @param {{ waitUntil?: (p: Promise<unknown>) => void } | undefined} ctx
 * @param {{ cache?: { match: Function, put: Function, delete?: Function }, waitUntil?: (p: Promise<unknown>) => void }} [deps]
 */
export async function handleBlobs(request, env, ctx, deps = {}) {
  const url = new URL(request.url);
  const key = keyFromPathname(url.pathname);
  if (!key.ok) return errorResponse(400, key.error, key.message);
  const method = request.method;
  if (method === "GET" || method === "HEAD") return readThrough(request, env, ctx, key.key, deps);
  if (method === "PUT" || method === "DELETE") return write(request, env, ctx, key.key, deps);
  return new Response(null, { status: 405, headers: { allow: "GET, HEAD, PUT, DELETE", "cache-control": "no-store" } });
}

async function readThrough(request, env, ctx, key, deps) {
  const cache = deps.cache ?? globalThis.caches?.default;
  const waitUntil = deps.waitUntil ?? (ctx && typeof ctx.waitUntil === "function" ? (p) => ctx.waitUntil(p) : null);
  const cacheReq = cacheRequest(request);
  if (cache) {
    const hit = await cache.match(cacheReq);
    if (hit) {
      if (noneMatch(request.headers.get("if-none-match"), hit.headers.get("etag"))) return notModified(hit.headers);
      if (request.method === "HEAD") return new Response(null, { status: 200, headers: hit.headers });
      return hit;
    }
  }
  const stub = stubOf(env);
  if (!stub) return errorResponse(503, "blob-store-unbound", "the blob store binding is missing");
  let stored;
  try {
    stored = await stub.get(key);
  } catch (err) {
    console.error(JSON.stringify({ message: "blob read failed", error: String(err?.message ?? err) }));
    return errorResponse(500, "store-failed", "the blob store failed");
  }
  if (stored.status !== 200) {
    if (request.method === "HEAD") {
      await stored.body?.cancel();
      return new Response(null, { status: stored.status, headers: stored.headers });
    }
    return stored;
  }
  if (cache) {
    const put = Promise.resolve(cache.put(cacheReq, stored.clone())).catch((err) => {
      console.error(JSON.stringify({ message: "blob cache put failed", error: String(err?.message ?? err) }));
    });
    if (waitUntil) waitUntil(put);
    else await put;
  }
  if (noneMatch(request.headers.get("if-none-match"), stored.headers.get("etag"))) {
    await stored.body?.cancel();
    return notModified(stored.headers);
  }
  if (request.method === "HEAD") {
    await stored.body?.cancel();
    return new Response(null, { status: 200, headers: stored.headers });
  }
  return stored;
}

function noneMatch(header, etag) {
  if (!header || !etag) return false;
  return header.split(",").some((part) => {
    const value = part.trim();
    return value === "*" || value === etag;
  });
}

function notModified(headers) {
  const out = new Headers();
  for (const name of ["etag", "cache-control"]) {
    const value = headers.get(name);
    if (value) out.set(name, value);
  }
  return new Response(null, { status: 304, headers: out });
}

async function write(request, env, ctx, key, deps) {
  const auth = await authorize(request, env);
  if (!auth.ok) return errorResponse(auth.status, auth.error, auth.message);
  const stub = stubOf(env);
  if (!stub) return errorResponse(503, "blob-store-unbound", "the blob store binding is missing");
  const cache = deps.cache ?? globalThis.caches?.default;
  const waitUntil = deps.waitUntil ?? (ctx && typeof ctx.waitUntil === "function" ? (p) => ctx.waitUntil(p) : null);
  try {
    if (request.method === "DELETE") {
      const res = await stub.delete(key);
      if (res.status === 204 && cache && typeof cache.delete === "function") {
        const gone = Promise.resolve(cache.delete(cacheRequest(request))).catch((err) => {
          console.error(JSON.stringify({ message: "blob cache delete failed", error: String(err?.message ?? err) }));
        });
        if (waitUntil) waitUntil(gone);
        else await gone;
      }
      return res;
    }
    const type = contentTypeOf(request);
    if (!type.ok) return errorResponse(400, "bad-content-type", type.message);
    const length = contentLengthOf(request);
    if (!length.ok) return errorResponse(400, "length-mismatch", length.message);
    const sha = request.headers.get("x-content-sha256");
    return await stub.put(key, type.value, sha, request.body, { contentLength: length.value });
  } catch (err) {
    console.error(JSON.stringify({ message: "blob write failed", error: String(err?.message ?? err) }));
    return errorResponse(500, "store-failed", "the blob store failed");
  }
}
