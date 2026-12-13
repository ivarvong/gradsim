# Immutable blobs (`/blobs/<key>`)

One SQLite Durable Object (`BlobStore`, `worker/blobs.js`) holds every blob. `GET` and `HEAD` are public.
`PUT` and `DELETE` require `Authorization: Bearer` of the Worker secret `BLOB_ADMIN_TOKEN` and fail closed
if it is unset. The same bytes under a key are a no-op; different bytes are 409. Keys are a bounded
slash-separated path (`worker/blob-store.js`).

## Workers Cache

`cloudflare.config.ts` turns on [Workers Cache](https://developers.cloudflare.com/workers/cache/)
(`cache: { enabled: true, crossVersionCache: true }`). A matching `GET` or `HEAD` is answered at the edge
without running the Worker. Cache-Control on the response is the only control (RFC 9111). The Cache API
(`caches.default`) is not used.

| Method | Cache-Control | Notes |
|---|---|---|
| `GET` / `HEAD /blobs/<key>` (200) | `public, max-age=31536000, immutable` | `Content-Type`, `Content-Length`, ETag of the SHA-256 |
| `PUT` / `DELETE`, 4xx / 5xx | `no-store` | writes and errors are never stored |

A single-chunk object (every DE440 shard) is returned as a `Uint8Array` so the runtime emits a real
`Content-Length`. A larger object is wrapped in `FixedLengthStream(size)` for the same reason: a bare
`ReadableStream` is chunked and the runtime ignores a `Content-Length` header.

`DELETE` calls `ctx.cache.purge({ pathPrefixes: [pathname] })` when that API is present. Purge is
global Instant Purge, scoped to this Worker. If `ctx.cache` is missing, the immutable entry lives until
it expires; a content-addressed name is not reused for new bytes.

`scripts/upload-de440.mjs` `HEAD`s each key and skips one whose strong ETag already matches. If
`Content-Length` is absent, a matching ETag is still a skip (not a conflict).

Deploy notes: `docs/deploy.md`. The DE440 span: `docs/almanac.md`.
