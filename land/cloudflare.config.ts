// The land between the airports, on a host of its own (land/README.md): static files, no data, no secret, no domain.
import { defineConfig } from 'cf/config';

export default defineConfig({
  worker: {
    name: 'gradsim-land',
    compatibilityDate: '2026-11-01',
    entrypoint: './worker.js',
    workersDev: true,
    previewUrls: false,
    assets: { htmlHandling: 'none', notFoundHandling: 'none' },
    observability: { enabled: false },
  },
});
