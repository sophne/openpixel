/* Files opened from the Cloud. Opening one downloads it into OpenPixel's own folder (<library>/Cloud/<server>/<id>/<name>.openpixel)
   and remembers where it came from; from then on it is edited like any file, and each save (autosave included) is
   sent back to the server a moment later as a new revision on top of the one it was opened at. If someone else saved
   in between, nothing is overwritten on either side: the changes made here go up as a new file, "<name> (conflicted
   copy)", next to the original, and the tab follows that copy. Nothing is ever sent for a file that wasn't opened
   from the Cloud: Save to Cloud uploads a copy and leaves the file here as it is.
   While a tab edits its file live (host/collab), the server saves the room itself: nothing is sent from here, and
   the link follows the revisions the room saves. */
import type { CloudHost } from './index';
import type { Platform } from '../platform';

export interface CloudLink {
  server: string;
  doc: string;
  space: string;
  name: string;
  /** The revision this copy was last in step with, and its content's SHA-256 (no upload when nothing changed). */
  revision: number;
  sha256: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DELAY_MS = 2000;

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** A document's name as a file name: no separators or control characters. */
function fileName(name: string): string {
  return name.replace(/[/\\:*?"<>|\u0000-\u001f\u007f]/g, '-').replace(/^\.+/, '').trim().slice(0, 100) || 'Untitled';
}

export class CloudSync {
  private links: Record<string, CloudLink> | null = null;
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  private running = new Map<string, Promise<void>>();
  private again = new Set<string>();
  private readonly platform: Platform;
  private readonly cloud: () => Promise<CloudHost>;
  private readonly notify: (text: string) => void;
  /** <data>/Cloud: the downloaded files and links.json. */
  readonly folder: string;
  /** Whether a file is being edited live right now (its saves are the server's then). Set by host/documents. */
  isLive: (path: string) => boolean = () => false;

  constructor(platform: Platform, folder: string, cloud: () => Promise<CloudHost>, notify: (text: string) => void) {
    this.platform = platform;
    this.cloud = cloud;
    this.notify = notify;
    this.folder = folder;
  }

  private get file(): string { return this.platform.paths.join(this.folder, 'links.json'); }

  private all(): Record<string, CloudLink> {
    if (this.links) return this.links;
    try {
      const data = JSON.parse(new TextDecoder().decode(this.platform.fs.read(this.file))) as unknown;
      this.links = data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, CloudLink>) : {};
    } catch {
      this.links = {};
    }
    return this.links;
  }

  private save(): void {
    this.platform.fs.createDirAll(this.folder, 0o700);
    this.platform.fs.write(this.file, JSON.stringify(this.all(), null, 2));
  }

  private key(path: string): string { return this.platform.paths.normalize(path); }

  /** Where a file opened from the Cloud came from (null for any other file). */
  linkFor(path: string): CloudLink | null { return this.all()[this.key(path)] ?? null; }

  /** Every file this app has open from the Cloud, for the page (which shows them as "open here"). */
  linked(): { path: string; link: CloudLink }[] {
    return Object.entries(this.all()).map(([path, link]) => ({ path, link }));
  }

  /** Downloads a document and returns the file to open (named like the document, so its tab is too). A copy
      opened before is used again; one with changes not sent yet is kept as it is and sent. */
  async open(server: string, doc: string): Promise<string> {
    if (!UUID.test(doc) || !/^[\w-]{1,64}$/.test(server)) throw new Error('That file is not on this server.');
    const { fs, paths } = this.platform;
    const id = doc.toLowerCase();
    const known = this.linked().find((l) => l.link.server === server && l.link.doc === id && fs.exists(l.path));
    if (known && (await sha256Hex(fs.read(known.path))) !== known.link.sha256) {
      this.saved(known.path); // changes made here that haven't gone up yet: send them, don't overwrite them
      return known.path;
    }
    const got = await (await this.cloud()).download(server, id);
    const path = known?.path ?? paths.join(this.folder, server, id, `${fileName(got.doc.name)}.openpixel`);
    fs.createDirAll(paths.join(this.folder, server, id), 0o700);
    fs.write(path, got.bytes);
    this.all()[this.key(path)] = { server, doc: got.doc.id, space: got.doc.space, name: got.doc.name, revision: got.doc.revision, sha256: await sha256Hex(got.bytes) };
    this.save();
    return path;
  }

  /** A file was written (autosave or save): if it came from the Cloud, send it back shortly. */
  saved(path: string): void {
    if (!this.linkFor(path) || this.isLive(path)) return;
    const k = this.key(path);
    clearTimeout(this.timers.get(k));
    this.timers.set(k, setTimeout(() => {
      this.timers.delete(k);
      void this.push(k);
    }, DELAY_MS));
  }

  /** Sends what is waiting for one file now, and waits for it: before a tab joins its live room, so edits made
      here while offline go up first. Answers the link afterwards (a conflicted copy has a new one). */
  async settle(path: string): Promise<CloudLink | null> {
    const k = this.key(path);
    if (this.timers.has(k)) {
      clearTimeout(this.timers.get(k));
      this.timers.delete(k);
    }
    const link = this.linkFor(k);
    if (link && this.platform.fs.exists(k) && (await sha256Hex(this.platform.fs.read(k))) !== link.sha256) await this.push(k);
    else await this.running.get(k);
    return this.linkFor(k);
  }

  /** The live room saved the file as `revision`: the copy here is in step with it. */
  async roomSaved(path: string, revision: number): Promise<void> {
    const k = this.key(path);
    const link = this.linkFor(k);
    if (!link || revision < link.revision) return;
    const sha = this.platform.fs.exists(k) ? await sha256Hex(this.platform.fs.read(k)) : link.sha256;
    this.all()[k] = { ...link, revision, sha256: sha };
    this.save();
  }

  /** Sends everything waiting now (quitting). */
  async flush(): Promise<void> {
    const waiting = [...this.timers.keys()];
    for (const k of waiting) clearTimeout(this.timers.get(k));
    this.timers.clear();
    await Promise.all([...waiting.map((k) => this.push(k)), ...this.running.values()]);
  }

  dispose(): void {
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
  }

  private push(k: string): Promise<void> {
    const busy = this.running.get(k);
    if (busy) {
      this.again.add(k);
      return busy;
    }
    const run = this.send(k)
      .catch((e: unknown) => this.notify(`“${this.linkFor(k)?.name ?? 'A file'}” could not be saved to the Cloud yet: ${e instanceof Error ? e.message : String(e)} It is kept here and sent with the next save.`))
      .finally(() => {
        this.running.delete(k);
        if (this.again.delete(k)) void this.push(k);
      });
    this.running.set(k, run);
    return run;
  }

  private async send(k: string): Promise<void> {
    const link = this.linkFor(k);
    if (!link || !this.platform.fs.exists(k)) return;
    const bytes = this.platform.fs.read(k);
    const sha = await sha256Hex(bytes);
    if (sha === link.sha256) return;
    const cloud = await this.cloud();
    const r = await cloud.uploadRevision(link.server, link.doc, link.revision, bytes);
    if ('doc' in r) {
      this.all()[k] = { ...link, revision: r.doc.revision, sha256: sha, name: r.doc.name, space: r.doc.space };
      this.save();
      return;
    }
    // Someone saved first: keep both. This copy goes up as a new file and the tab follows it.
    const name = `${r.conflict.name.slice(0, 180)} (conflicted copy)`;
    const made = await cloud.uploadNew(link.server, r.conflict.space, name, bytes);
    this.all()[k] = { server: link.server, doc: made.doc.id, space: made.doc.space, name: made.doc.name, revision: made.doc.revision, sha256: sha };
    this.save();
    this.notify(`Someone else changed “${r.conflict.name}” in the Cloud while you were editing it. Your changes were saved as “${made.doc.name}”, next to it.`);
  }
}
