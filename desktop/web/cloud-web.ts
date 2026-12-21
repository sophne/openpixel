/* The web editor's Cloud (desktop/web served by a Cloud server at its own address, cloud/src/web.ts): host/cloud as
   in the app, but over the browser's own fetch and WebSocket, to that one server only. Signing in sets the server's
   session cookie (HttpOnly: the page never sees it); the bearer token the server also hands back is dropped, so no
   token lives in the page or its storage. The token store only remembers "signed in", and a 401 forgets it. */
import type { CloudResponse, CloudServices, RoomSocket, RoomSocketEvents, TokenStore } from '../host/platform';

const SIGNED_IN = 'openpixel.cloud.signedIn';
/** What host/cloud holds as "the token" here: a marker, never sent (the Authorization header is removed below). */
const COOKIE_SESSION = 'cookie-session';

/** The server serving this page, if it is a Cloud server (its discovery answers); null for the local preview. */
export async function detectCloud(): Promise<{ name: string } | null> {
  try {
    const res = await fetch('/.well-known/openpixel-cloud', { credentials: 'omit', redirect: 'error' });
    if (!res.ok || !/^application\/json\b/i.test(res.headers.get('content-type') ?? '')) return null;
    const d = (await res.json()) as { apiVersion?: unknown; name?: unknown };
    if (typeof d.apiVersion !== 'number') return null;
    return { name: typeof d.name === 'string' && d.name.trim() ? d.name.trim().slice(0, 80) : location.hostname };
  } catch {
    return null;
  }
}

function tokenStore(origin: string): TokenStore {
  const store = (): Storage | null => {
    try {
      return window.localStorage;
    } catch {
      return null;
    }
  };
  return {
    persistent: true,
    get: (o) => (o === origin && store()?.getItem(SIGNED_IN) === '1' ? COOKIE_SESSION : null),
    set: (o) => {
      if (o === origin) store()?.setItem(SIGNED_IN, '1');
    },
    remove: (o) => {
      if (o === origin) store()?.removeItem(SIGNED_IN);
    },
  };
}

async function readCapped(res: Response, maxBytes: number): Promise<Uint8Array> {
  const reader = res.body?.getReader();
  if (!reader) return new Uint8Array();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error('The server’s answer was too large.');
    }
    parts.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.byteLength;
  }
  return out;
}

export function webCloud(name: string): CloudServices {
  const origin = location.origin;
  return {
    builtIn: { id: 'openpixel', name: origin === 'https://app.openpixel.dev' ? 'OpenPixel Cloud' : name, origin, builtIn: true },
    onlyBuiltIn: true,
    tokens: tokenStore(origin),

    async request(url, init, limits): Promise<CloudResponse> {
      if (new URL(url).origin !== origin) throw new Error('The web version of OpenPixel reaches its own server only.');
      const headers = { ...init.headers };
      delete headers.authorization; // the session cookie signs the request in; the server refuses both together
      let res: Response;
      try {
        res = await fetch(url, {
          method: init.method,
          headers,
          ...(init.body !== undefined ? { body: init.body as BodyInit } : {}),
          credentials: 'same-origin',
          redirect: 'manual',
          cache: 'no-store',
          signal: AbortSignal.timeout(limits.timeoutMs),
        });
      } catch (e) {
        throw new Error((e as Error)?.name === 'TimeoutError' ? 'The server took too long to answer.' : 'The server can’t be reached.');
      }
      // A redirect isn't followed: host/cloud refuses it, as in the app.
      if (res.type === 'opaqueredirect') return { status: 302, headers: {}, body: '' };
      const out: Record<string, string> = {};
      res.headers.forEach((v, k) => {
        out[k.toLowerCase()] = v;
      });
      const bytes = await readCapped(res, limits.maxBytes);
      if (limits.binary && res.status === 200) return { status: res.status, headers: out, body: '', bytes };
      return { status: res.status, headers: out, body: new TextDecoder().decode(bytes) };
    },

    connect(url: string, events: RoomSocketEvents): RoomSocket {
      if (new URL(url).host !== location.host) throw new Error('The web version of OpenPixel reaches its own server only.');
      const ws = new WebSocket(url);
      ws.binaryType = 'arraybuffer';
      let closed = false;
      const done = (code: number, reason: string) => {
        if (closed) return;
        closed = true;
        events.close(code, reason);
      };
      ws.onopen = () => events.open();
      ws.onmessage = (e) => events.message(typeof e.data === 'string' ? e.data : new Uint8Array(e.data as ArrayBuffer));
      ws.onclose = (e) => done(e.code, e.reason);
      ws.onerror = () => done(1006, '');
      return {
        send: (data) => ws.send(data as string | ArrayBufferView<ArrayBuffer>),
        close: (code, reason) => ws.close(code, reason),
        get buffered() {
          return ws.bufferedAmount;
        },
      };
    },
  };
}
