/* OpenPixel files for tests, made the way the core writes them (core/engine/src/formats.rs). */
import { randomBytes } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import type { Client } from './helpers';

/** A sprite file: `frames` frames of w×h pixels. With `noise`, cels are random (they don't compress), so the file is
    about 1.4 × w × h × frames bytes. */
export function spriteFile(opts: { w?: number; h?: number; frames?: number; noise?: boolean; name?: string } = {}): Uint8Array {
  const { w = 4, h = 4, frames = 1, noise = false, name = 'Test' } = opts;
  const cels = [];
  for (let f = 0; f < frames; f += 1) {
    const raw = noise ? randomBytes(w * h) : Buffer.alloc(w * h, f % 2);
    cels.push({ layer: 0, frame: f, encoding: 'zlib-base64', data: deflateRawSync(raw).toString('base64') });
  }
  return new TextEncoder().encode(
    JSON.stringify({
      format: 'openpixel',
      version: 1,
      name,
      palette: ['transparent', '#ff0000'],
      size: [w, h, 1],
      layers: [{ name: 'Layer 1', visible: true, locked: false }],
      frames: Array.from({ length: frames }, () => ({ duration: 100 })),
      cels,
    }),
  );
}

export function modelFile(): Uint8Array {
  const raw = Buffer.alloc(2 * 2 * 2, 1);
  return new TextEncoder().encode(
    JSON.stringify({ format: 'openpixel', version: 1, name: 'Cube', size: [2, 2, 2], cels: [{ layer: 0, frame: 0, encoding: 'zlib-base64', data: deflateRawSync(raw).toString('base64') }] }),
  );
}

export function canvasFile(): Uint8Array {
  const sheet = (x: number) => ({ name: `S${x}`, x, y: 0, size: [2, 2, 1], cels: [{ layer: 0, frame: 0, encoding: 'zlib-base64', data: deflateRawSync(Buffer.alloc(4, 1)).toString('base64') }] });
  return new TextEncoder().encode(JSON.stringify({ format: 'openpixel', version: 2, kind: 'canvas', name: 'Board', palette: ['transparent', '#00ff00'], active_sheet: 0, sheets: [sheet(0), sheet(4)] }));
}

/** Uploads a new file into a space; the parsed answer. */
export async function uploadNew(client: Client, space: string, name = 'Sprite', bytes = spriteFile()) {
  return client.upload('POST', `/api/spaces/${space}/documents?name=${encodeURIComponent(name)}`, bytes);
}
