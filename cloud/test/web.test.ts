/* The web editor's files (src/web.ts): its page at its own addresses with a strict CSP, assets from a fixed list. */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, startTestServer, type TestServer } from './helpers';

let server: TestServer;
let dir: string;
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'opweb-'));
  mkdirSync(join(dir, 'assets'));
  writeFileSync(join(dir, 'index.html'), '<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src *"><script type="module" crossorigin src="./assets/web-AbCdEf12.js"></script></head><body><div id="root"></div></body></html>');
  writeFileSync(join(dir, 'assets', 'web-AbCdEf12.js'), 'console.log(1)');
  writeFileSync(join(dir, 'assets', 'web-AbCdEf12.js.map'), '{}');
  writeFileSync(join(dir, 'assets', 'notes.secret'), 'nope');
  writeFileSync(join(dir, 'secret.txt'), 'nope');
  server = await startTestServer({ WEB_DIR: dir });
});
afterAll(() => server.close());

describe('the web editor', () => {
  it('serves its page at /, /s/<file> and /invite/<id>, with the server’s CSP and absolute asset paths', async () => {
    const c = new Client(server);
    for (const path of ['/', '/s/00000000-0000-4000-8000-000000000000', '/invite/abc']) {
      const r = await c.request('GET', path);
      expect(r.status, path).toBe(200);
      expect(r.headers.get('content-type')).toMatch(/^text\/html/);
      const csp = r.headers.get('content-security-policy') ?? '';
      expect(csp).toContain("script-src 'self' 'wasm-unsafe-eval'");
      expect(csp).toContain("frame-ancestors 'none'");
      expect(csp).toContain(`connect-src 'self' ${server.url.replace('http', 'ws')}`);
      const html = String(r.body);
      expect(html).toContain('src="/assets/web-AbCdEf12.js"');
      expect(html).not.toContain('http-equiv');
    }
  });

  it('serves only the listed asset files, fingerprinted ones cached for good', async () => {
    const c = new Client(server);
    const js = await c.request('GET', '/assets/web-AbCdEf12.js');
    expect(js.status).toBe(200);
    expect(js.headers.get('content-type')).toMatch(/^text\/javascript/);
    expect(js.headers.get('cache-control')).toContain('immutable');
    for (const path of ['/assets/web-AbCdEf12.js.map', '/assets/notes.secret', '/assets/../secret.txt', '/assets/%2e%2e/secret.txt', '/secret.txt', '/index.html']) {
      expect((await c.request('GET', path)).status, path).toBe(404);
    }
  });
});
