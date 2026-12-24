// The gradsim Worker (https://gradsim.com). web/ is served as Workers static assets. worker/index.js is the telemetry
// sink (POST /t), the scene MCP endpoint (POST /mcp), the weather route (GET /wx), immutable blobs (GET /blobs/<key>),
// and the /code/ fallback. Those run before the asset lookup (runWorkerFirst). Any other request that matches no
// asset is a bare 404.
// Caching: Workers Cache (cache.enabled) sits in front of every Worker fetch(), keyed by the request URL and
// controlled only by Cache-Control (RFC 9111). Static assets not in runWorkerFirst stay on the assets layer
// (web/_headers). Build, deploy and the telemetry row layout: docs/deploy.md. Blobs: docs/blobs.md.
// BlobStore is a SQLite Durable Object (worker/blobs.js). `exports` is how this cf version declares the class; it
// replaces a wrangler `new_sqlite_classes` migration. BLOB_ADMIN_TOKEN is a Worker secret (cf workers secrets update).
import { bindings, defineConfig, exports } from 'cf/config';

export default defineConfig({
  worker: {
    name: 'gradsim',
    compatibilityDate: '2026-11-01',
    entrypoint: './worker/index.js',
    // apex only; www.gradsim.com is a proxied AAAA 100:: record plus a zone Single Redirect (301 to the apex)
    domains: ['gradsim.com'],
    workersDev: true,
    previewUrls: false,
    assets: {
      // one page (index.html); `/index.html` redirects to `/`
      htmlHandling: 'auto-trailing-slash',
      // a missing file is a real 404, never index.html: the loader treats a 404 as absent (docs/serving.md)
      notFoundHandling: 'none',
      // Telemetry, MCP, and every /code/ file run Worker code before the asset lookup. /code/* is there so a
      // content hash the selected version does not have can be answered from the unhashed copy (worker/index.js)
      // instead of 404ing while a deploy is still spreading. The * matches nested paths.
      // /wx is the weather route (worker/wx.js): public upstream data; Cache-Control chooses live vs archived TTL.
      // /blobs/* is the immutable blob store (worker/blobs.js), including the DE440 span at /blobs/de440/.
      runWorkerFirst: ['/t', '/mcp', '/wx', '/blobs/*', '/code/*'],
    },
    // Workers Cache: a GET/HEAD that already has a fresh response is answered at the edge without running this
    // Worker (https://developers.cloudflare.com/workers/cache/). Cache-Control on the response is the only
    // control. crossVersionCache keeps immutable blobs (and short-TTL weather) across deploys; a deploy is not
    // a purge. Dynamic and error responses set no-store so they are never stored.
    cache: {
      enabled: true,
      crossVersionCache: true,
    },
    env: {
      TELEMETRY: bindings.analyticsEngineDataset({ name: 'gradsim_telemetry' }),
      VERSION: bindings.versionMetadata(),
      // /mcp reads the baked ephemeris and manifests through this binding
      ASSETS: bindings.assets(),
      // One SQLite Durable Object holds every blob (10 GB per object; chunks stay under the 8 MB row limit).
      BLOBS: bindings.durableObject({ worker: 'gradsim', exportName: 'BlobStore' }),
      BLOB_ADMIN_TOKEN: bindings.secret(),
    },
    exports: {
      BlobStore: exports.durableObject({ storage: 'sqlite' }),
    },
    observability: {
      enabled: true,
      headSamplingRate: 1,
      // No log line per request: it would hold the visitor's IP address, city, full address and headers for up to seven
      // days (https://developers.cloudflare.com/workers/observability/logs/workers-logs/), and web/privacy.html says we
      // don't keep them. What worker/ logs itself (console.error) and uncaught exceptions still arrive.
      logs: { enabled: true, invocationLogs: false },
    },
  },
});
