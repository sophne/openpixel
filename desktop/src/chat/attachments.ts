/* Reference images for Agent Chat: pictures the person attaches to a message (the paper clip, a paste, or a drop on
   the message box). Each becomes a PNG here in the page, is kept by the app when the message is sent
   (host/attachments.ts) and goes to the agent as a file path (host/node/chat/runner.ts). Sent messages show them
   as thumbnails, read back from the app when a saved chat is opened again. */
import { toast } from '../kit';
import { chatNative } from '../lib/host';
import { changed, store } from '../lib/store';

export interface Attachment { id: number; name: string; data: string }
/** The pictures waiting in the message box. */
export const attachView = store({ items: [] as Attachment[] });

export const MAX_ATTACHMENTS = 8;
/** Larger pictures are scaled down to this many pixels on their longer side. */
const MAX_SIDE = 2048;
/** Sent pictures' thumbnails by path, so a message drawn again doesn't ask the app. */
const thumbs = new Map<string, string>();
let nextId = 0;

/** A picture file as a PNG data URL. Pixel art keeps its hard edges: it is only resampled when it must shrink. */
async function toPng(file: Blob): Promise<string> {
  const bmp = await createImageBitmap(file);
  try {
    const scale = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
    const w = Math.max(1, Math.round(bmp.width * scale)), h = Math.max(1, Math.round(bmp.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const g = canvas.getContext('2d');
    if (!g) throw new Error('no canvas');
    g.imageSmoothingEnabled = scale < 1;
    g.drawImage(bmp, 0, 0, w, h);
    return canvas.toDataURL('image/png');
  } finally { bmp.close(); }
}

/** Adds the pictures among `files` to the message box (others are skipped). Resolves once all are read. */
export async function addAttachments(files: Iterable<File>): Promise<void> {
  const pictures = [...files].filter((f) => f.type.startsWith('image/'));
  for (const f of pictures) {
    if (attachView.items.length >= MAX_ATTACHMENTS) { toast(`At most ${MAX_ATTACHMENTS} images per message`); break; }
    const name = f.name || 'Pasted image';
    try {
      const data = await toPng(f);
      attachView.items = [...attachView.items, { id: ++nextId, name, data }];
      changed(attachView);
    } catch { toast(`Couldn't read ${name}`); }
  }
}
export function removeAttachment(id: number): void {
  attachView.items = attachView.items.filter((a) => a.id !== id);
  changed(attachView);
}
export function clearAttachments(): void {
  if (!attachView.items.length) return;
  attachView.items = [];
  changed(attachView);
}

/** Has the app keep the waiting pictures for chat `chat`; their paths and names, in order. Throws when one can't be kept. */
export async function keepAttachments(chat: string): Promise<{ path: string; name: string }[]> {
  const out: { path: string; name: string }[] = [];
  for (const a of attachView.items) {
    const path: unknown = await chatNative('saveAttachment', { chat, name: a.name, data: a.data });
    if (typeof path !== 'string' || !path) throw new Error(`Couldn't attach ${a.name}`);
    thumbs.set(path, a.data);
    out.push({ path, name: a.name });
  }
  return out;
}

/** A sent picture as a data URL: from memory, or read back from the app (null when it is gone). */
export async function attachmentThumb(path: string): Promise<string | null> {
  const known = thumbs.get(path);
  if (known) return known;
  let data: unknown = null;
  try { data = await chatNative('attachment', { path }); } catch { /* gone */ }
  if (typeof data !== 'string' || !data.startsWith('data:image/png;base64,')) return null;
  thumbs.set(path, data);
  return data;
}
export const cachedThumb = (path: string): string | undefined => thumbs.get(path);
