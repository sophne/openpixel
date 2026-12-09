/* The Cloud servers the app knows: OpenPixel Cloud, built in, and the ones the person added by address. A server is
   untrusted input: its address must be HTTPS (plain HTTP only on this computer), carry no user name or password,
   and be an origin and nothing more. The page names servers by id; only the app knows their addresses. */
import type { PlatformFS, PlatformPaths } from '../platform';

export interface CloudServer {
  id: string;
  /** What the server calls itself (its discovery `name`), or OpenPixel Cloud. */
  name: string;
  /** scheme://host[:port], host in punycode: what is shown and the only place its token is ever sent. */
  origin: string;
  builtIn: boolean;
}

export const OFFICIAL: CloudServer = { id: 'openpixel', name: 'OpenPixel Cloud', origin: 'https://app.openpixel.dev', builtIn: true };

export function isLocalHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return h === 'localhost' || h.endsWith('.localhost') || h === '127.0.0.1' || h === '::1';
}

/** The origin of an address the person typed, or Error(text) saying why it can't be a server. */
export function serverOrigin(input: string): string {
  const raw = input.trim();
  if (!raw) throw new Error('Type the server’s address.');
  if (raw.length > 2048) throw new Error('That address is too long.');
  // "cloud.example.com" means https://cloud.example.com; a scheme other than http(s) is not a server.
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw new Error('That is not a web address.');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('A server’s address starts with https://.');
  if (url.username || url.password) throw new Error('An address with a user name or password in it is not accepted.');
  if (url.protocol === 'http:' && !isLocalHost(url.hostname)) {
    throw new Error('The server must use HTTPS. Plain HTTP is only for a server on this computer (localhost).');
  }
  if ((url.pathname !== '/' && url.pathname !== '') || url.search || url.hash) {
    throw new Error('Give the server’s address only, without a path (like https://cloud.example.com).');
  }
  return url.origin; // the host comes back in punycode, so look-alike letters show as xn--…
}

/** Servers the person added, kept in the data folder (cloud-servers.json). Their tokens are kept apart (TokenStore). */
export class ServerList {
  private added: CloudServer[] | null = null;
  private fs: PlatformFS;
  private paths: PlatformPaths;
  private newId: () => string;
  /** The server listed first, never removed: OpenPixel Cloud, or (in the web editor) the server serving the page. */
  readonly builtIn: CloudServer;

  constructor(fs: PlatformFS, paths: PlatformPaths, newId: () => string, builtIn: CloudServer = OFFICIAL) {
    this.fs = fs;
    this.paths = paths;
    this.newId = newId;
    this.builtIn = builtIn;
  }

  private get file(): string {
    return this.paths.join(this.paths.data, 'cloud-servers.json');
  }

  private load(): CloudServer[] {
    if (this.added) return this.added;
    let list: CloudServer[] = [];
    try {
      const data = JSON.parse(new TextDecoder().decode(this.fs.read(this.file))) as unknown;
      if (Array.isArray(data)) {
        for (const s of data) {
          if (!s || typeof s !== 'object') continue;
          const { id, name, origin } = s as Record<string, unknown>;
          if (typeof id !== 'string' || typeof name !== 'string' || typeof origin !== 'string') continue;
          try {
            if (serverOrigin(origin) !== origin || origin === this.builtIn.origin || id === this.builtIn.id) continue;
          } catch {
            continue; // a line someone edited by hand into something that isn't a server
          }
          list.push({ id, name: name.slice(0, 80), origin, builtIn: false });
        }
      }
    } catch {
      list = [];
    }
    this.added = list;
    return list;
  }

  private save(): void {
    this.fs.createDirAll(this.paths.dirname(this.file));
    this.fs.write(this.file, JSON.stringify((this.added ?? []).map(({ id, name, origin }) => ({ id, name, origin })), null, 2));
  }

  all(): CloudServer[] {
    return [this.builtIn, ...this.load()];
  }

  get(id: string): CloudServer | null {
    return this.all().find((s) => s.id === id) ?? null;
  }

  byOrigin(origin: string): CloudServer | null {
    return this.all().find((s) => s.origin === origin) ?? null;
  }

  add(origin: string, name: string): CloudServer {
    const known = this.byOrigin(origin);
    if (known) return known;
    const s: CloudServer = { id: this.newId(), name: name.slice(0, 80), origin, builtIn: false };
    this.load().push(s);
    this.save();
    return s;
  }

  remove(id: string): CloudServer | null {
    const list = this.load();
    const i = list.findIndex((s) => s.id === id);
    if (i < 0) return null;
    const [gone] = list.splice(i, 1);
    this.save();
    return gone ?? null;
  }
}
