// `npm run build`: bundles the server's own code into dist/cli.mjs. Packages stay in node_modules (the image installs
// them with `npm ci --omit=dev`), so what runs is exactly what package-lock.json pins.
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
