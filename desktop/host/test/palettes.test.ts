// The saved-palette library (host/palettes.ts): what is kept, how names and colours are cleaned, what survives a restart.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_PALETTES, Palettes, paletteColors, paletteName } from '../palettes';
import { memoryPlatform } from './fakes';

const DATA = '/home/me/.local/share/OpenPixel';

test('palettes are kept newest first, without the same colours twice, and survive a restart', () => {
  const p = memoryPlatform();
  const lib = new Palettes(p, DATA);
  assert.deepEqual(lib.listForPage(), []);
  const a = lib.add('Forest', ['#112233', '#AABBCC']);
  assert.deepEqual(a.colors, ['#112233', '#aabbcc'], 'kept lowercase');
  const b = lib.add('  Sea\n  blue ', ['#0000ff']);
  assert.equal(b.name, 'Sea blue');
  assert.deepEqual(lib.listForPage().map((x) => x.name), ['Sea blue', 'Forest']);
  // The same colours again: renamed and moved up, not doubled.
  lib.add('Woods', ['#112233', '#aabbcc']);
  assert.deepEqual(lib.listForPage().map((x) => x.name), ['Woods', 'Sea blue']);
  assert.equal(lib.rename(b.id, 'Ocean'), true);
  assert.equal(lib.rename('missing', 'x'), false);
  assert.deepEqual(new Palettes(p, DATA).listForPage().map((x) => x.name), ['Woods', 'Ocean'], 'read back after a restart');
  assert.equal(lib.remove(a.id), true);
  assert.equal(lib.remove(a.id), false);
  assert.deepEqual(new Palettes(p, DATA).listForPage().map((x) => x.name), ['Ocean']);
  assert.throws(() => lib.add('Empty', []), /1-255 colours/);
  assert.throws(() => lib.add('Bad', ['red']), /1-255 colours/);
});

test('a broken palettes.json starts an empty list and is not overwritten until something changes', () => {
  const p = memoryPlatform();
  p.fs.createDirAll(DATA);
  p.fs.write(`${DATA}/palettes.json`, new TextEncoder().encode('[{"id":1}]'));
  assert.deepEqual(new Palettes(p, DATA).listForPage(), []);
  assert.equal(new TextDecoder().decode(p.fs.read(`${DATA}/palettes.json`)), '[{"id":1}]');
});

test('names and colours as kept; the oldest go past the limit', () => {
  assert.equal(paletteName(''), 'Palette');
  assert.equal(paletteName('x'.repeat(80)).length, 60);
  assert.equal(paletteColors(['#FFF']), null);
  assert.equal(paletteColors(Array(256).fill('#000000')), null);
  const p = memoryPlatform();
  const lib = new Palettes(p, DATA);
  for (let i = 0; i <= MAX_PALETTES; i += 1) {
    p.clock.now += 1;
    lib.add(`P${i}`, [`#${i.toString(16).padStart(6, '0')}`]);
  }
  const names = lib.listForPage().map((x) => x.name);
  assert.equal(names.length, MAX_PALETTES);
  assert.equal(names[0], `P${MAX_PALETTES}`);
  assert.ok(!names.includes('P0'), 'the oldest went');
});
