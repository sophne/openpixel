/* Every uploaded file is read before it is stored: only real OpenPixel files go into the Cloud, never arbitrary bytes
   (no free file hosting, nothing that could be served as something else). This follows the core's decoder
   (core/engine/src/formats.rs, native_file) and its limits, without building the picture: JSON with
   format "openpixel" and version 1 or 2, a size within 256 per side, at most 256 layers × 1024 frames, and every cel
   unpacking to exactly one grid (never more, so a small file can't expand into gigabytes). Phase 3 loads the wasm
   core itself on the server (for the saver); the check moves onto it then. */
import { inflateRawSync } from 'node:zlib';

export type FileKind = 'sprite' | 'model' | 'canvas';

const MAX_SIZE = 256;
const MAX_LAYERS = 256;
const MAX_FRAMES = 1024;
const MAX_CELLS = 2 ** 28;
const MAX_SHEETS = 256;

export class NotAnOpenPixelFile extends Error {
  constructor(reason: string) {
    super(`not an OpenPixel file: ${reason}`);
    this.name = 'NotAnOpenPixelFile';
  }
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const exactInt = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) ? v : null);

/** Checks one sheet's (or a v1 file's) body. Returns its depth and how many cells it holds. */
function body(o: Obj, fail: (why: string) => never): { depth: number; cells: number } {
  const size = o.size;
  if (!Array.isArray(size) || size.length !== 3) fail('no size');
  const [x, y, z] = size.map(exactInt);
  for (const v of [x, y, z]) if (v === null || v === undefined || v < 1 || v > MAX_SIZE) fail(`each side must be 1-${MAX_SIZE}`);
  const count = x! * y! * z!;
  const list = (k: string): Obj[] | null => {
    const v = o[k];
    if (v === undefined) return null;
    if (!Array.isArray(v) || !v.every(isObj)) fail(`${k} is damaged`);
    return v as Obj[];
  };
  const layers = Math.max(list('layers')?.length ?? 1, 1);
  const frames = Math.max(list('frames')?.length ?? 1, 1);
  if (layers > MAX_LAYERS || frames > MAX_FRAMES || layers * frames * count > MAX_CELLS) fail('too many layers or frames');
  for (const c of list('cels') ?? []) {
    const li = exactInt(c.layer);
    const fi = exactInt(c.frame);
    if (li === null || fi === null || li < 0 || li >= layers || fi < 0 || fi >= frames) continue; // the core skips these too
    if (typeof c.data !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(c.data)) fail(`cel ${li}/${fi} is damaged`);
    let raw: Buffer;
    try {
      raw = inflateRawSync(Buffer.from(c.data, 'base64'), { maxOutputLength: count + 1 });
    } catch {
      fail(`cel ${li}/${fi} is damaged or too large`);
    }
    if (raw.length !== count) fail(`cel ${li}/${fi} has the wrong size`);
  }
  return { depth: z!, cells: layers * frames * count };
}

/** What kind of file this is, or NotAnOpenPixelFile. */
export function inspectFile(bytes: Uint8Array): FileKind {
  const fail = (why: string): never => {
    throw new NotAnOpenPixelFile(why);
  };
  let text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8');
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    fail('it is not JSON');
  }
  if (!isObj(parsed) || parsed.format !== 'openpixel') fail('no "format": "openpixel"');
  const o = parsed as Obj;
  const version = exactInt(o.version);
  if (version !== null && (version < 1 || version > 2)) fail('unknown version');
  if (o.name !== undefined && typeof o.name !== 'string') fail('its name is damaged');
  if (o.palette !== undefined && (!Array.isArray(o.palette) || o.palette.length > 256)) fail('its palette is damaged');
  if (o.kind === 'canvas') {
    const sheets = o.sheets;
    if (!Array.isArray(sheets) || sheets.length < 1 || sheets.length > MAX_SHEETS) fail(`a canvas holds 1-${MAX_SHEETS} sheets`);
    let cells = 0;
    for (const s of sheets as unknown[]) {
      if (!isObj(s)) fail('its sheets are damaged');
      const b = body(s as Obj, fail);
      if (b.depth !== 1) fail('a canvas holds 2D sheets only');
      cells += b.cells;
      if (cells > MAX_CELLS) fail('too many layers or frames');
    }
    return 'canvas';
  }
  return body(o, fail).depth === 1 ? 'sprite' : 'model';
}
