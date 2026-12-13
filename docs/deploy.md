# Deploying gradsim

gradsim is served as a Cloudflare Worker: the files under `web/` as Workers static assets, plus `worker/index.js`.
That module is the telemetry sink at `POST /t`, a stateless MCP endpoint at `POST /mcp` (`docs/deeplinks.md`),
the weather route at `GET /wx`, and the immutable blob store at `/blobs/<key>`. Telemetry and MCP keep no durable
state. Blob bytes live in the SQLite Durable Object below. `web/` itself is a complete static site
(`python3 -m http.server -d web 8000`); everything below is about the hosted build. For a generic static host,
`docs/serving.md` has the caching contract and `bake/pack_text.py` the text-only packaging. A static host has no
`/mcp` and no `/blobs`; the page's URLs still work.

## What is deployed

`cloudflare.config.ts` owns the Worker's configuration:

- `entrypoint: './worker/index.js'`. `scripts/build.mjs` walks its relative imports with no bundler, flattens each
  module name, and rewrites those specifiers. The built entry re-exports `BlobStore`.
- `cache: { enabled: true, crossVersionCache: true }`: [Workers Cache](https://developers.cloudflare.com/workers/cache/)
  sits in front of every Worker `fetch()`. A fresh cached `GET`/`HEAD` is answered at the edge without running
  Worker code. `Cache-Control` on the response is the only control. `crossVersionCache` keeps immutable blobs
  (and short-TTL weather) across deploys. Static assets not in `runWorkerFirst` stay on the assets layer
  (`web/_headers`); enabling Workers Cache bills those requests at the Worker request rate.
- `assets.runWorkerFirst: ['/t', '/mcp', '/wx', '/blobs/*', '/code/*']`: the Worker runs before the asset lookup for those paths. The
  `*` matches nested paths. Every other asset request is answered by the assets layer without running Worker code.
  A `/code/<name>.<12 hex>.js` request the selected version does not have is answered from the unhashed
  copy of that file, `cache-control: no-store`. A `.wasm` miss is not: it is a bare 404 with `no-store`, like any
  other Worker 404 (see "The core archive").
- `assets.notFoundHandling: 'none'`: a missing file is a real 404, never `index.html`. The tile loader treats a 404 as
  "absent" and draws the parent tile instead (`docs/serving.md`), so a fallback page would break it.
- `assets.htmlHandling: 'auto-trailing-slash'` (`/index.html` redirects to `/`).
- Bindings: `TELEMETRY` (an Analytics Engine dataset), `VERSION` (version metadata, used to tag rows), `ASSETS`,
  `BLOBS` (the `BlobStore` SQLite Durable Object) and `BLOB_ADMIN_TOKEN` (a Worker secret).
- A custom domain, workers.dev on, preview URLs off, observability on.

## Tooling

The project uses Cloudflare's `cf` CLI (pinned in `package.json`), not Wrangler. `cf` cannot bundle a Worker that has
an entrypoint without the Vite plugin or Wrangler, so `scripts/build.mjs` writes the Build Output API layout itself
and `cf` deploys it as prebuilt:

```
npm ci
node scripts/build.mjs                          # writes .cloudflare/output/v1
cf workers versions create --prebuilt --dry-run # check
cf workers versions create --prebuilt --message "<what changed>"
```

`cf workers versions create` uploads a version without sending it traffic. Roll it out with a deployment (a gradual
percentage split if you want a canary), smoke-test it, then promote it to 100 %. Roll back by deploying the previous
version id at 100 %.

## The blob store

`GET` and `HEAD /blobs/<key>` read an immutable object. `PUT` and `DELETE` require `Authorization: Bearer` of the
`BLOB_ADMIN_TOKEN` secret. Reads work without it. If the secret is unset, writes answer 503 and nothing is stored.

```
cf workers secrets update BLOB_ADMIN_TOKEN
```

`cloudflare.config.ts` declares the class as `exports.BlobStore = exports.durableObject({ storage: 'sqlite' })` and
binds it as `BLOBS`. This `cf` version has no Wrangler `migrations` array: that `exports` entry is the SQLite class
(what `new_sqlite_classes` would have created). The first version that contains it provisions the namespace. Do not
also add a `migrations` list. The class has to be a named export of `worker/index.js` (`BlobStore`); `scripts/build.mjs`
checks the written bundle and `worker.config.json` for both.

One Durable Object, named `gradsim-blobs`, holds every key (10 GB). Chunks are at most 4 MiB because a SQLite row is
at most 8 MB. Workers Cache stores successful `GET`s for a year (`Cache-Control: public, max-age=31536000, immutable`,
plus `Content-Type`, `Content-Length` and an ETag). A `DELETE` calls `ctx.cache.purge({ pathPrefixes })` when that
API is present (global Instant Purge). A content-addressed name is not reused for new bytes. Details: `docs/blobs.md`.

The DE440 span is not in git. After `python3 -I bake/de440_stream.py` has written `out/de440-stream/` (header plus
785 shards) and this version is receiving traffic:

```
BLOB_ADMIN_TOKEN=... node scripts/upload-de440.mjs --origin https://gradsim.com
```

The script `HEAD`s each key and skips one whose size and strong ETag already match (a matching ETag with no
`Content-Length` is still a skip). It uploads the rest with `x-content-sha256`, four at a time, and checks the
count is 786.

## The build and content hashing (`scripts/build.mjs`)

The build copies `web/` into `.cloudflare/output/v1/workers/default/assets`. `web/` stays the unhashed, runnable
source tree. In the copy, every `*.js` and `*.wasm` moves to `/code/<same dir>/<name>.<sha256:12>.<ext>`. The same
bytes are also written at `/code/<same dir>/<name>.<ext>`, and the original is deleted:

1. WebAssembly first: each quoted literal `"<path>.wasm"` in the JS and `index.html` (`sim.wasm`,
   `ext/autopilot.wasm`, `ext/sr71.wasm`) is rewritten to `"code/<hashed path>"`. Every wasm must be referenced by at
   least one such literal.
2. Then each JS file is hashed on its rewritten bytes. Module contents are otherwise byte-identical: an import map
   inserted into `index.html` maps both `/<path>.js` (imports from the page) and `/code/<path>.js` (imports between
   modules, which resolve next to the importer) to the hashed URL. Dynamic `import()` goes through the map too.
3. The classic `<script async src=telemetry.js>` is rewritten to its hashed URL directly (import maps do not cover
   classic scripts).
4. The build fails if a relative import specifier names a file that is not in `web/`, if a wasm has no quoted
   reference, or if any `.js`/`.wasm` is left outside `/code/`. `web/code/` is reserved.

`PRELOAD=none|modules|wasm` (default `none`) adds `<link rel=modulepreload>` for the page's static module graph (and,
with `wasm`, `<link rel=preload as=fetch crossorigin>` for `sim.wasm` and `ext/autopilot.wasm`). Both modes were
measured on a canary with no win, and warm loads were slower, so the default is off.

Consequences:

- A new JS file needs nothing: it is hashed automatically.
- A new way of naming a `.js` or `.wasm` that is not a literal (a computed URL, `new URL(..., import.meta.url)`) will
  break in the deployed build only. Teach `build.mjs` about it.
- A hashed `/code/` JS name missing from the version that received the request (the new hash, while a deploy is still
  spreading, or an old hash after it) is served from the unhashed copy with `cache-control: no-store`. The browser
  does not keep that stand-in for a year under the hashed URL. The next request, once the hash is in the manifest,
  is the immutable file. The copy is the version's own bytes, so a location still on the previous version serves the
  previous bytes rather than 404.
- `web/telemetry.js` recognises `sim.wasm` by `/\/sim(\.[0-9a-f]{12})?\.wasm$/`.

## The core archive (`web/cores/`)

A flight-state link (`docs/deeplinks.md`) restores bit for bit only on the build of `sim.wasm` that saved it. Every
build is therefore kept at `web/cores/<build>.wasm`, where `<build>` is the id a state carries (FNV-1a 32 of the
bytes, `buildId` in `web/sim-host.js`).

- `check.sh` runs `node scripts/archive-core.mjs` after building the core: it copies `web/sim.wasm` to its archive
  name if it is not there. Commit the archive file with the `sim.wasm` it is. Nothing is ever deleted from `web/cores/`.
- `scripts/build.mjs` (`scripts/hash-code.mjs`) leaves `cores/` where it is: the name is already the content, and the
  page computes the path. It fails if a file there does not hash to its name, if anything else is in the directory,
  or if the `sim.wasm` being shipped is not archived. `test/core-archive.test.mjs` checks the same in the tree.
- `/cores/*` is `immutable` in `_headers` and is not under `/code/`, so the Worker never runs for it and a missing
  build is the assets layer's own 404. The page then starts the flight on the current core from the state's motion.
- The unhashed-twin fallback no longer covers WebAssembly. The twin of `sim.<hash>.wasm` is whatever core that
  version has, which during a deploy is another build than the page asked for: a flight on it would write states and
  logs under the wrong build. The cost is that a page caught by version skew fails to boot on a 404 for the core
  (the `wasm` error in telemetry) where it used to boot on the neighbour's core. A reload fixes it.

Limits. One build is about 0.4 MB. The built site is 5,856 files and 127 MB with two cores (2026-12-06). Workers
static assets allow 20,000 files per version on the free plan (100,000 paid) and 25 MiB per file, so the file count
does not bind for thousands of builds. What binds first is the repository and the upload: at several core builds a
day the archive adds about 1 MB a day to git, for good. **Move the archive to R2 when it passes about 250 builds
(100 MB)**, or sooner if deploys slow down: keep the path (`/cores/<build>.wasm`), bind a bucket, add `/cores/*` to
`runWorkerFirst`, serve the object with the same immutable header, and have `archive-core.mjs` upload with `cf`
where it now copies. The page, the links and the tests do not change. Until then a build that never shipped (a
branch's intermediate core) is archived too; that is harmless and is the reason for the threshold.

## Caching: Workers Cache and `web/_headers`

Worker routes (`runWorkerFirst`) go through [Workers Cache](https://developers.cloudflare.com/workers/cache/).
A cacheable `GET`/`HEAD` is stored from the response's `Cache-Control`. Dynamic and error responses set
`no-store` so they are never stored: `POST /t`, `POST /mcp`, `PUT`/`DELETE /blobs/<key>`, 4xx/5xx, a hashed
`/code/` stand-in, and a Worker 404.

| Worker path | Cache-Control | Why |
|---|---|---|
| `GET`/`HEAD /blobs/<key>` | `public, max-age=31536000, immutable` | content-addressed bytes, ETag of the SHA-256 |
| `GET`/`HEAD /wx` live or < 3 h old | `public, max-age=60, s-maxage=600` | later METARs and the TAF may still arrive |
| `GET`/`HEAD /wx` an hour ≥ 3 h old | `public, max-age=2592000, s-maxage=2592000, immutable` | archived observations |
| hashed `/code/<name>.<12 hex>.js` hit | `public, max-age=31536000, immutable` | the assets layer's header, passed through |
| unhashed `/code/<name>.js` | `no-cache` | the twin changes every deploy |
| hashed `/code/` JS miss served from the twin | `no-store` | must not pin the stand-in under the hashed URL |
| `/t`, `/mcp`, writes, errors, Worker 404 | `no-store` | never cache a dynamic or empty miss |

`_headers` is written for the built layout, not for `web/` served as is. It is not itself served, holds at most 100
rules, and its rules apply in file order. When two rules match a path their values are joined with a comma, so a
narrower rule first detaches the header (`! Cache-Control`) and then sets its own. These rules apply to the assets
layer (paths that are not `runWorkerFirst`).

| Path | Cache-Control | Why |
|---|---|---|
| `/world/*` | `public, max-age=31536000, immutable` | every name or directory under `world/` carries a content hash |
| `/code/*` | `public, max-age=31536000, immutable` | all JS and wasm, hashed by the build |
| `/cores/*` | `public, max-age=31536000, immutable` | the core archive, named by build id |
| `/aircraft/*.bin` | `public, max-age=31536000, immutable` | hashed names |
| `/`, `/index.html`, `/aircraft/aircraft.json`, `/world/world.json`, `/world/:region/world.json`, `/world/regions.json`, `/world/conus/manifest.json`, `/world/de440/manifest.json` | `no-cache` | mutable names, revalidated by ETag |

Gotchas, each found by measurement:

- A detach on a splat rule did not remove the `/world/*` value, so the mutable `/world/` files are listed by exact
  path.
- A new file under `/world/` must carry a content hash or get its own `no-cache` rule, or browsers keep it for a year.
- The edge compresses by Content-Type only. `.bin` is `application/octet-stream` by default and was sent raw, so
  `/*.bin` sets `Content-Type: application/x-protobuf` (on the compressible list; it is only a label, the loader reads
  bytes). A Content-Type in `_headers` replaces the platform's rather than joining it. Bins then go out zstd or br.
- Edge compression is on-the-fly, well below maximum brotli. Canopy and building tiles are already compressed and
  gain nothing.
- `.wasm` is served as `application/wasm`. JS, JSON, wasm, HTML and `.bin` go out compressed; `.webp` as is.
- The favicon is an inline SVG data URI, so a page load makes no `/favicon.ico` request (which would otherwise reach
  the Worker as a no-asset 404).

## Smoke test after a deploy

- `curl -sI -H 'Accept-Encoding: br'` on `/` (200, `text/html`, `no-cache`, br), a `/code/sim.<hash>.wasm`
  (`application/wasm`, immutable, compressed), a `/code/...js` (immutable, one value, not joined), `/world/world.json`
  (`no-cache`), an imagery `.webp` and a `*.simtile.bin` (immutable; the bin as `application/x-protobuf`, compressed).
- `POST /t` with a valid body gives 204; junk 400; a 9 KB body 413; a foreign `Origin` 403; `GET` 405.
- Load the page in a real browser with a fresh profile, then reload: `window.sim.core` ready, a WebGL2 canvas, no
  console errors. Headless Chrome renders in software and is not a judge of picture quality.

## Telemetry

The page sends a few small real-user measurements so that load time, frame times and errors can be seen across
devices. Client: `web/telemetry.js` (a `<script async>` in the head, no dependencies). It POSTs to `/t`
(`navigator.sendBeacon`, `fetch` with `keepalive` as the fallback); `worker/index.js` validates each event and writes it
to the Analytics Engine dataset bound as `TELEMETRY`. `scripts/telemetry.sh [load|frames|errors|sessions|recent|all]
[days] [--headless]` runs canned SQL queries over it through `cf`.

### Privacy guarantees

- Nothing is sent when `navigator.doNotTrack` or `window.doNotTrack` is `"1"`, when `navigator.globalPrivacyControl`
  is set, with `?telemetry=off`, or from a loopback or `file:` origin.
- No cookies and no storage. The only identifier is a random per-tab id (12 characters of `[0-9a-z]`) held in memory
  and gone when the tab closes.
- The Worker stores no IP address, no User-Agent string and no request headers. It derives a coarse browser and OS
  family from the User-Agent (headless browsers and bots become `headless`) and adds country, colo and HTTP protocol
  from `request.cf`.
- Limits: a body over 8,192 bytes is refused (413); anything but JSON
  `{v:1, s:<id>, c:{dev,mode,craft,region,gpu}, e:[1..8 events]}` gets 400; a foreign `Origin` 403; a non-POST 405.
  Strings are forced to printable ASCII and truncated; numbers are clamped to finite values.
- The sim is touched only through instrumentation hooks in `web/index.html`: `performance.mark("sim:ready")` once
  `window.sim` is set, `sim:frame1` after the first painted frame, `sim:world` the first time the renderer reports the
  world settled (checked every 32nd frame), and a `sim:fatal` event in both boot error paths. Frame times come from
  the script's own passive `requestAnimationFrame` observer (0.25 ms histogram, no per-frame allocation; intervals of
  250 ms or more are dropped).

### Row layout, schema "1"

Every event: `index1` the per-tab id; blob1 `"1"` (schema version), blob2 event type, blob3 country, blob4 colo,
blob5 HTTP protocol, blob6 browser family, blob7 OS family, blob8 device class (`desktop`/`phone`/`tablet`, `?`
before ready), blob9 mode (`flight`/`observe`/`bench`), blob10 aircraft (`c172`/`sr71`), blob11 region (from `?place`
or `?preset`, default `khpn`), blob12 Worker version id (first 8 characters), blob13 GPU renderer (at most 96
characters, empty until ready). Then, per type:

- `load` (once per tab, at `sim:world`, else at 60 s or when hidden): blob14 cache state of `sim.wasm` (`cold` fetched,
  `reval` 304, `warm` from cache), blob15 navigation type, blob16 quality tier; double1 TTFB, d2 DOMContentLoaded end,
  d3 load event end, d4 first frame, d5 ready to fly, d6 world loaded (0 = not yet), d7 document transfer size, d8 bytes
  transferred (document and all resources so far), d9 requests, d10 resources from cache, d11 revalidated, d12
  document encoded body size. Times are ms after navigation start.
- `perf` (every 30 s and when hidden): blob14 tier, blob15 view (cockpit, chase, ...); d1 frames, d2 p50, d3 p95,
  d4 p99 (ms, 0.25 ms buckets, midpoint), d5 frames over 33 ms, d6 frames over 50 ms, d7 mean fps, d8 longest interval
  ms, d9 JS heap used MB, d10 heap limit MB (Chrome only, else 0), d11 seconds of frames covered, d12 window sequence.
- `env` (once, after ready, from the page's own WebGL2 context): blob14 GPU vendor, blob15 input (touch, mouse, pad),
  blob16 viewport bucket (CSS px, rounded to 200), blob17 prefers-reduced-motion; d1 devicePixelRatio, d2
  hardwareConcurrency, d3 deviceMemory, d4 MAX_TEXTURE_SIZE, d5 MAX_RENDERBUFFER_SIZE, d6 MAX_SAMPLES, d7
  MAX_3D_TEXTURE_SIZE, d8 MAX_TEXTURE_IMAGE_UNITS, d9 EXT_color_buffer_float (1/0), d10 maxTouchPoints.
- `error` (at most 8 per tab, deduplicated, batched over 1 s): blob14 kind (`error`, `rejection`, `contextlost`,
  `wasm` = boot failed in WebAssembly compile/link/run, `fatal` = another boot failure), blob15 message (at most 200
  characters), blob16 `file:line:col` (file name only); d1 ordinal in the tab, d2 seconds after navigation.
- `session` (on `visibilitychange` to hidden or `pagehide`, one per hide; values are cumulative, so take the last or
  largest per `index1`): blob14 end (`hidden`/`pagehide`); d1 seconds since navigation, d2 seconds airborne (live,
  unpaused, visible, no ground contact), d3 seconds live and unpaused, d4 seconds visible.

Changing a field's meaning means bumping the schema (blob1) in `worker/index.js` and here. Analytics Engine ingestion
lags about a minute.
