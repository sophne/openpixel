/* A development server (NODE_ENV=development) once failed every room update: Yjs deep-freezes what it decodes in
   that mode, and freezing the byte arrays the core keeps in a document throws. src/collab/yjs.ts loads Yjs with
   that switch hidden. Yjs reads it once, as it loads, and this test process has loaded it already, so the check
   runs in a fresh process. */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

const cloud = resolve(__dirname, '..');
const tsx = join(cloud, 'node_modules', '.bin', 'tsx');

function runDev(body: string): { status: number | null; out: string } {
  const dir = mkdtempSync(join(tmpdir(), 'opcloud-yjs-'));
  const file = join(dir, 'check.mts');
  writeFileSync(file, body);
  const r = spawnSync(tsx, [file], { cwd: cloud, env: { ...process.env, NODE_ENV: 'development' }, encoding: 'utf8', timeout: 60_000 });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

// A document holding bytes inside a value, as the core's cels are, encoded and decoded the way the relay does.
const roundTrip = (load: string) => `
${load}
const d = new Y.Doc();
d.getMap('m').set('cel', { data: new Uint8Array([1, 2, 3]) });
const u = Y.encodeStateAsUpdateV2(d);
Y.decodeUpdateV2(u);
Y.mergeUpdatesV2([u, u]);
Y.diffUpdateV2(u, Y.encodeStateVectorFromUpdateV2(u));
if (process.env.NODE_ENV !== 'development') throw new Error('NODE_ENV was not put back');
console.log('decoded');
`;

describe('Yjs on a development server', () => {
  it('decodes updates with bytes in them when loaded through loadYjs()', () => {
    const { status, out } = runDev(roundTrip(`const { loadYjs } = await import(${JSON.stringify(pathToFileURL(join(cloud, 'src/collab/yjs.ts')).href)}); const Y = await loadYjs();`));
    expect(out).toContain('decoded');
    expect(status).toBe(0);
  });

  it('(the problem it avoids: Yjs loaded plainly in development mode throws)', () => {
    const { status, out } = runDev(roundTrip(`const Y = await import(${JSON.stringify(pathToFileURL(join(cloud, 'node_modules/yjs/dist/yjs.mjs')).href)});`));
    expect(status).not.toBe(0);
    expect(out).toContain('freeze');
  });
});
