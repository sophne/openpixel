/* The web editor (desktop/web built for the Cloud: `npm run build:web` in desktop/), served from WEB_DIR. Its files
   are read once at start into memory: a fixed list of names, so no path from a request ever reaches the disk.
   index.html is served at the editor's own addresses (`/`, a share link `/s/<file>`, an invitation `/invite/<id>`),
   with its assets at absolute paths and the strict CSP below instead of the build's own <meta> one. */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

export interface WebFile {
  type: string;
  body: Uint8Array;
  /** Fingerprinted file names (name-hash.ext) never change: cache them for a year. */
  immutable: boolean;
}

export interface WebApp {
  index: string;
  files: Map<string, WebFile>;
}

const TYPES: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.json': 'application/json',
  '.map': 'application/json',
};

/** Only plain file names: letters, digits, dots, dashes and underscores (no slashes, nothing hidden). */
const SAFE_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,200}$/;

/** The CSP of the web editor's page. No inline script; WebAssembly may compile; styles may be inline (the editor sets
    element styles); it talks only to this server (rooms included). */
export function webCsp(origin: string): string {
  const ws = origin.replace(/^http/, 'ws');
  return [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    `connect-src 'self' ${ws}`,
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

/** Reads the built editor, or null when WEB_DIR is unset or holds no index.html. */
export function readWebApp(dir: string | undefined): WebApp | null {
  if (!dir || !existsSync(join(dir, 'index.html'))) return null;
  const index = readFileSync(join(dir, 'index.html'), 'utf8')
    // Assets by absolute path: the page is also served at /s/… and /invite/….
    .replace(/(src|href)="\.\/(assets|licenses)\//g, '$1="/$2/')
    // The build's own CSP (for the local preview) goes; the server sends the one above.
    .replace(/<meta http-equiv="Content-Security-Policy"[^>]*>\s*/i, '');
  const files = new Map<string, WebFile>();
  for (const folder of ['assets', 'licenses']) {
    const at = join(dir, folder);
    if (!existsSync(at)) continue;
    for (const name of readdirSync(at)) {
      if (!SAFE_NAME.test(name) || name.endsWith('.map')) continue;
      const path = join(at, name);
      if (!statSync(path).isFile()) continue;
      const ext = name.slice(name.lastIndexOf('.')).toLowerCase();
      const type = TYPES[ext];
      if (!type) continue;
      files.set(`/${folder}/${name}`, { type, body: new Uint8Array(readFileSync(path)), immutable: /-[A-Za-z0-9_-]{8}\.[a-z0-9]+$/.test(name) });
    }
  }
  return { index, files };
}
