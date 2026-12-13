// Immutable blobs in a SQLite-backed Durable Object. A row is at most 8 MB, so each blob is stored as chunks of
// at most 4 MiB (chunks.data) plus one metadata row. A small object, such as a DE440 shard, is one chunk. A larger
// one is read back as a stream, one chunk at a time. Keys are a slash-separated relative path: no traversal, no
// null, no leading or trailing slash, bounded length. Writes never replace bytes already stored under a key.
import { CHUNK_BYTES, MAX_BLOB_BYTES, createSha256 } from "./sha256.js";

export { CHUNK_BYTES, MAX_BLOB_BYTES };

export const KEY_MAX = 512;
export const STORE_NAME = "gradsim-blobs";

const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/;
const SHA = /^[0-9a-f]{64}$/;
const MEDIA = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/;

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS blobs (
    key TEXT PRIMARY KEY,
    size INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    content_type TEXT NOT NULL,
    chunk_count INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS chunks (
    key TEXT NOT NULL,
    idx INTEGER NOT NULL,
    data BLOB NOT NULL,
    PRIMARY KEY (key, idx)
  )`,
];

export function ensureSchema(sql) {
  for (const statement of SCHEMA) sql.exec(statement);
}

/** @returns {{ ok: true, key: string } | { ok: false, error: string, message: string }} */
export function validateKey(key) {
  if (typeof key !== "string" || key.length === 0) return badKey("a blob key is required");
  if (key.length > KEY_MAX) return badKey(`a blob key is at most ${KEY_MAX} characters`);
  if (key.includes("\0")) return badKey("a blob key cannot contain a null byte");
  if (key.startsWith("/") || key.endsWith("/")) return badKey("a blob key cannot start or end with a slash");
  if (key.includes("//") || key.includes("\\")) return badKey("a blob key cannot contain an empty segment or a backslash");
  for (const segment of key.split("/")) {
    if (segment === "." || segment === "..") return badKey("a blob key cannot contain a . or .. segment");
    if (!SEGMENT.test(segment)) return badKey("a blob key may contain only letters, digits, and . _ + - , separated by slashes");
  }
  return { ok: true, key };
}

function badKey(message) {
  return { ok: false, error: "invalid-key", message };
}

export function etagOf(sha256) {
  return `"${sha256}"`;
}

/** Strong ETag only. A weak validator (W/"...") does not count as the same bytes. */
export function etagMatches(etag, sha256) {
  if (typeof etag !== "string" || typeof sha256 !== "string") return false;
  const value = etag.trim();
  if (value.startsWith("W/") || value.startsWith("w/")) return false;
  const hex = value.replace(/^"/, "").replace(/"$/, "").toLowerCase();
  return SHA.test(hex) && hex === sha256.toLowerCase();
}

function meta(sql, key) {
  const rows = sql.exec(
    "SELECT key, size, sha256, content_type, chunk_count, created_at FROM blobs WHERE key = ?",
    key,
  ).toArray();
  return rows.length === 0 ? null : normalise(rows[0]);
}

function normalise(row) {
  return {
    key: row.key,
    size: Number(row.size),
    sha256: row.sha256,
    content_type: row.content_type,
    chunk_count: Number(row.chunk_count),
    created_at: Number(row.created_at),
  };
}

function bytesOf(data) {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  throw new Error("chunk is not bytes");
}

function inTransaction(sql, fn) {
  if (typeof sql.transactionSync === "function") return sql.transactionSync(fn);
  return fn();
}

function dropChunks(sql, key) {
  sql.exec("DELETE FROM chunks WHERE key = ?", key);
}

/**
 * Store `stream` under `key`. The same bytes again are a no-op (200). Different bytes are refused (409).
 * `opts.chunkBytes` defaults to 4 MiB and is how tests force a multi-chunk object without a 4 MiB buffer.
 */
export async function putBlob(sql, key, stream, opts = {}) {
  const checked = validateKey(key);
  if (!checked.ok) return { status: 400, error: checked.error, message: checked.message };
  const chunkBytes = opts.chunkBytes ?? CHUNK_BYTES;
  if (!Number.isInteger(chunkBytes) || chunkBytes < 1 || chunkBytes > CHUNK_BYTES) {
    return { status: 400, error: "bad-chunk", message: "a chunk must be between 1 byte and 4 MiB" };
  }
  const contentType = opts.contentType ?? "application/octet-stream";
  if (typeof contentType !== "string" || contentType.length > 127 || !MEDIA.test(contentType)) {
    return { status: 400, error: "bad-content-type", message: "content type must be a short media type" };
  }
  let expected = opts.expectedSha ?? null;
  if (expected != null) {
    if (typeof expected !== "string") return { status: 400, error: "bad-sha256", message: "x-content-sha256 must be 64 hex characters" };
    expected = expected.trim().toLowerCase();
    if (!SHA.test(expected)) return { status: 400, error: "bad-sha256", message: "x-content-sha256 must be 64 hex characters" };
  }
  const declared = opts.contentLength ?? null;
  if (declared != null && (!Number.isSafeInteger(declared) || declared < 0)) {
    return { status: 400, error: "length-mismatch", message: "content-length is not a byte count" };
  }
  if (declared != null && declared > MAX_BLOB_BYTES) {
    return { status: 413, error: "too-large", message: `a blob is at most ${MAX_BLOB_BYTES} bytes` };
  }

  const existing = meta(sql, key);
  if (!existing) dropChunks(sql, key);

  const hash = createSha256();
  const reader = stream.getReader();
  const buf = new Uint8Array(chunkBytes);
  let filled = 0;
  let size = 0;
  let count = 0;
  const fail = (status, error, message) => {
    if (!existing) dropChunks(sql, key);
    return { status, error, message };
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const piece = bytesOf(value);
      let off = 0;
      while (off < piece.byteLength) {
        const n = Math.min(chunkBytes - filled, piece.byteLength - off);
        if (size + n > MAX_BLOB_BYTES) {
          await reader.cancel();
          return fail(413, "too-large", `a blob is at most ${MAX_BLOB_BYTES} bytes`);
        }
        if (declared != null && size + n > declared) {
          await reader.cancel();
          return fail(400, "length-mismatch", "the body is longer than content-length");
        }
        buf.set(piece.subarray(off, off + n), filled);
        filled += n;
        off += n;
        size += n;
        if (filled === chunkBytes) {
          const chunk = buf.slice();
          hash.update(chunk);
          if (!existing) sql.exec("INSERT INTO chunks (key, idx, data) VALUES (?, ?, ?)", key, count, chunk);
          count += 1;
          filled = 0;
        }
      }
    }
  } catch (err) {
    if (!existing) dropChunks(sql, key);
    throw err;
  } finally {
    reader.releaseLock();
  }
  if (filled) {
    const chunk = buf.slice(0, filled);
    hash.update(chunk);
    if (!existing) sql.exec("INSERT INTO chunks (key, idx, data) VALUES (?, ?, ?)", key, count, chunk);
    count += 1;
  }
  if (declared != null && size !== declared) return fail(400, "length-mismatch", "the body is shorter than content-length");
  const sha256 = hash.digest();
  if (expected && expected !== sha256) return fail(400, "bad-sha256", "the body does not match x-content-sha256");
  if (existing) {
    if (existing.sha256 === sha256 && existing.size === size) return { status: 200, meta: existing, existed: true };
    return { status: 409, error: "immutable", message: "this key already holds different bytes", meta: existing };
  }
  const createdAt = opts.now ?? Date.now();
  const row = { key, size, sha256, content_type: contentType, chunk_count: count, created_at: createdAt };
  inTransaction(sql, () => {
    sql.exec(
      "INSERT INTO blobs (key, size, sha256, content_type, chunk_count, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      key, size, sha256, contentType, count, createdAt,
    );
  });
  return { status: 201, meta: row, existed: false };
}

/**
 * Metadata plus the bytes. A blob of at most one chunk (every DE440 shard) is a Uint8Array so the Worker can
 * emit a real Content-Length. A larger object is a stream of the chunks in order.
 */
export function openBlob(sql, key) {
  const checked = validateKey(key);
  if (!checked.ok) return { status: 400, error: checked.error, message: checked.message };
  const row = meta(sql, key);
  if (!row) return { status: 404, error: "not-found", message: "no such blob" };
  if (row.chunk_count <= 1) {
    let bytes = new Uint8Array(0);
    if (row.chunk_count === 1) {
      const rows = sql.exec("SELECT data FROM chunks WHERE key = ? AND idx = 0", key).toArray();
      if (rows.length !== 1) return { status: 500, error: "store-failed", message: `missing chunk 0 of ${key}` };
      bytes = bytesOf(rows[0].data).slice();
    }
    return { status: 200, meta: row, bytes };
  }
  let idx = 0;
  const stream = new ReadableStream({
    pull(controller) {
      if (idx >= row.chunk_count) {
        controller.close();
        return;
      }
      const rows = sql.exec("SELECT data FROM chunks WHERE key = ? AND idx = ?", key, idx).toArray();
      if (rows.length !== 1) {
        controller.error(new Error(`missing chunk ${idx} of ${key}`));
        return;
      }
      controller.enqueue(bytesOf(rows[0].data).slice());
      idx += 1;
    },
  });
  return { status: 200, meta: row, stream };
}

export function deleteBlob(sql, key) {
  const checked = validateKey(key);
  if (!checked.ok) return { status: 400, error: checked.error, message: checked.message };
  const row = meta(sql, key);
  if (!row) return { status: 404, error: "not-found", message: "no such blob" };
  inTransaction(sql, () => {
    sql.exec("DELETE FROM blobs WHERE key = ?", key);
    sql.exec("DELETE FROM chunks WHERE key = ?", key);
  });
  return { status: 204, meta: row };
}
