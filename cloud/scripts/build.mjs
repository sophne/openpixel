// `npm run build`: bundles the server's own code into dist/cli.mjs (plus the saver's worker, dist/saver-worker.mjs). Packages stay in node_modules (the image installs
// them with `npm ci --omit=dev`), so what runs is exactly what package-lock.json pins.
import { cpSync, existsSync } from 'node:fs';
import { build } from 'esbuild';

await build({
  entryPoints: ['src/cli.ts'],
  outfile: 'dist/cli.mjs',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  packages: 'external',
  sourcemap: true,
  legalComments: 'none',
  banner: { js: '#!/usr/bin/env node' },
  logLevel: 'warning',
});

// The saver's worker thread runs as its own file next to the bundle (src/collab/saver.ts looks for it there).
cpSync('src/collab/saver-worker.mjs', 'dist/saver-worker.mjs');
if (!existsSync('core-pkg/openpixel_wasm.js')) console.warn('build: core-pkg/ is missing (npm run build:core): live rooms need it');
