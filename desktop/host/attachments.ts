/* Agent Chat's reference images: pictures the person attaches to a message. The page turns each one into a PNG and
   sends it here; it is kept at <data>/Chat/Attachments/<chat>/<file>.png, and the message carries that path to the
   agent (host/node/chat/runner.ts). Reading one back (a saved chat's thumbnails) only ever reads inside that folder. */
import type { Platform } from './platform';
import { fromBase64, pngDataURL } from './util';

/** The largest picture kept, in bytes of PNG. The page scales pictures down well below this. */
export const MAX_ATTACHMENT_BYTES = 12 << 20;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const DATA_URL = 'data:image/png;base64,';

/** The folder every chat's pictures are under. */
export const attachmentsFolder = (platform: Platform, chatDir: string): string => platform.paths.join(chatDir, 'Attachments');

/** A name that is safe as part of a file name on every system: letters, digits, "-" and "_", at most 40 of them. */
export function safeName(name: string): string {
  const stem = name.replace(/\.[A-Za-z0-9]{1,5}$/, '').replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  return stem || 'image';
}

/** Keeps one picture (a PNG data URL) for chat `chat` and returns its absolute path. Throws Error(text) when the
    data is not a PNG, is too large, or the chat id is not one the page makes. */
export function saveAttachment(platform: Platform, chatDir: string, chat: string, name: string, dataURL: string): string {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(chat)) throw new Error('Not a chat');
  if (!dataURL.startsWith(DATA_URL)) throw new Error('Only PNG pictures can be attached');
  if (dataURL.length > (MAX_ATTACHMENT_BYTES * 4) / 3 + DATA_URL.length + 4) throw new Error('That picture is too large');
  let bytes: Uint8Array;
  try { bytes = fromBase64(dataURL.slice(DATA_URL.length)); } catch { throw new Error('That picture could not be read'); }
  if (bytes.length > MAX_ATTACHMENT_BYTES) throw new Error('That picture is too large');
  if (bytes.length < 8 || PNG_SIGNATURE.some((b, i) => bytes[i] !== b)) throw new Error('Only PNG pictures can be attached');
  const { fs, paths } = platform;
  const folder = paths.join(attachmentsFolder(platform, chatDir), chat);
  fs.createDirAll(folder);
  const stem = safeName(name);
  let file = paths.join(folder, `${stem}.png`);
  for (let n = 2; fs.exists(file); n++) file = paths.join(folder, `${stem}-${n}.png`);
  fs.write(file, bytes);
  return file;
}

/** One kept picture as a PNG data URL, or null when `path` is not one of the kept pictures (or is gone). */
export function readAttachment(platform: Platform, chatDir: string, path: string): string | null {
  const { fs, paths } = platform;
  const root = paths.normalize(attachmentsFolder(platform, chatDir)) + paths.sep;
  const file = paths.normalize(path);
  if (!file.startsWith(root) || paths.extname(file).toLowerCase() !== '.png') return null;
  try { return pngDataURL(fs.read(file)); } catch { return null; }
}

/** True when `path` is one of the kept pictures (the runner only hands those to agents). */
export function isAttachment(platform: Platform, chatDir: string, path: string): boolean {
  const { paths } = platform;
  const root = paths.normalize(attachmentsFolder(platform, chatDir)) + paths.sep;
  return paths.normalize(path).startsWith(root) && platform.fs.exists(path);
}

/** Removes the pictures of chats that are no longer kept anywhere. `keep` holds the chat ids still in use. */
export function pruneAttachments(platform: Platform, chatDir: string, keep: Set<string>): void {
  const folder = attachmentsFolder(platform, chatDir);
  for (const chat of platform.fs.list(folder)) {
    if (!keep.has(chat)) { try { platform.fs.remove(platform.paths.join(folder, chat)); } catch { /* in use: next time */ } }
  }
}
