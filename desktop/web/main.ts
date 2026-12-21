/* The browser preview's entry: the same wasm-bindgen package Electron's main process loads (desktop/core-pkg), the
   same app logic (desktop/host), a Platform that keeps files in memory, and then the page as it is. What the
   preload script does in Electron (`window.openpixel`) happens here, before any of the page's modules run. */
import init, * as core from '../core-pkg/openpixel_wasm.js';
import { createHost } from '../host/index';
import type { PageMessage } from '../host/platform';
import { detectCloud, webCloud } from './cloud-web';
import { webPlatform } from './platform-web';

console.info('OpenPixel in the browser: files not saved to the Cloud live in memory and are gone when the tab closes.');

const query = new URLSearchParams(location.search);

// Electron hands the engine's bytes over (initSync); a browser fetches the very same file.
await init({ module_or_path: new URL('../core-pkg/openpixel_wasm_bg.wasm', import.meta.url) });

const platform = webPlatform();
// Served by a Cloud server (app.openpixel.dev, or one run by a team): the web editor, with that server's files.
const server = await detectCloud();
if (server) platform.cloud = webCloud(server.name);
const host = createHost({ platform, core });

// A share link (/s/<file>#<secret>) or an invitation (/invite/<id>) opened in the browser: the page takes it from
// here (Home ▸ Cloud), and the address bar goes back to the editor's own, so the secret doesn't stay in it.
const linkPath = /^\/(s|invite)\/[0-9a-f-]{36}\/?$/i.test(location.pathname);
const cloudLink = server && linkPath ? location.href : undefined;
if (cloudLink) history.replaceState(null, '', '/');

const asked = query.get('platform');
const shown: 'darwin' | 'win32' | 'linux' = asked === 'win32' || asked === 'linux' ? asked : 'darwin';

/** What the shell answers itself in Electron (electron/main.ts, `fromPage`): the window's own business. */
function shellOnly(msg: Record<string, unknown>): boolean {
  if (msg.kind === 'native') return msg.action === 'titlebar' || msg.action === 'haptic';
  return ['snap', 'resizeWindow', 'frames', 'uitestDone', 'demo'].includes(String(msg.kind));
}

/** One message from the page. Failures arrive as a plain Error with the app's own text, as from the preload. */
async function post(msg: Record<string, unknown>): Promise<unknown> {
  if (typeof msg?.kind !== 'string') throw new Error('bad message');
  if (shellOnly(msg)) return true;
  try {
    return await host.handle(msg as PageMessage);
  } catch (e) {
    throw new Error(String((e as Error)?.message ?? e));
  }
}

const w = window as unknown as Record<string, unknown>;
w.openpixel = { post, platform: shown, flags: { start: cloudLink ? 'home' : host.start(), ...(cloudLink ? { cloudLink } : {}), ...(server ? { web: true } : {}) } };

// The classes Electron's preload puts on <html>. A browser has no glass behind the page, so the page paints the
// glass's colour itself, as it does on Windows and Linux.
document.documentElement.classList.add(`platform-${shown}`, 'screenshot');

// For tests/web-preview.mjs only: a look into the memory files.
if (query.has('test')) {
  w.__openpixelTest = {
    read: (path: string): number[] => Array.from(platform.memory.read(path)),
    exists: (path: string): boolean => platform.memory.exists(path),
    list: (path: string): string[] => platform.memory.list(path),
    paths: { home: platform.paths.home, data: platform.paths.data, files: platform.paths.files },
  };
}

await import('../src/main');
