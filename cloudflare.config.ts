// The gradsim Worker (https://gradsim.com). web/ is served as Workers static assets. worker/index.js is the telemetry
// sink (POST /t) and the scene MCP endpoint (POST /mcp). Both run before the asset lookup (runWorkerFirst). A request
// that matches no asset is a bare 404.
// Caching rules: web/_headers. Build, deploy and the telemetry row layout: docs/deploy.md.
import { bindings, defineConfig } from 'cf/config';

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
      // the telemetry beacon and the stateless MCP endpoint run Worker code before the asset lookup
      runWorkerFirst: ['/t', '/mcp'],
    },
    env: {
      TELEMETRY: bindings.analyticsEngineDataset({ name: 'gradsim_telemetry' }),
      VERSION: bindings.versionMetadata(),
      // /mcp reads the baked ephemeris and manifests through this binding
      ASSETS: bindings.assets(),
    },
    observability: {
      enabled: true,
      headSamplingRate: 1,
      logs: { enabled: true, invocationLogs: true },
    },
  },
});
