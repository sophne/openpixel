/* The Node half of `CloudServices`: HTTP to Cloud servers and the place sign-in tokens are kept. Electron hands in
   the system's secure storage (safeStorage); without one, tokens stay in memory for this run only. */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { CloudMethod, CloudResponse, CloudServices, RoomSocket, RoomSocketEvents, TokenStore } from '../platform';

/** What Electron's safeStorage offers (electron/host.ts passes it in). */
export interface SecretBox {
  /** False on Linux without a keyring: then nothing is written to disk. */
  available(): boolean;
  encrypt(text: string): Uint8Array;
  decrypt(data: Uint8Array): string;
}

export async function cloudRequest(url: string, init: { method: CloudMethod; headers: Record<string, string>; body?: string | Uint8Array }, limits: { maxBytes: number; timeoutMs: number; binary?: boolean }): Promise<CloudResponse> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: init.method,
      headers: init.headers,
      ...(init.body === undefined ? {} : { body: init.body as BodyInit }),
      // Never follow: a redirect could carry the Authorization header to another address.
      redirect: 'manual',
      signal: AbortSignal.timeout(limits.timeoutMs),
      credentials: 'omit',
      cache: 'no-store',
    });
  } catch (e) {
    const name = e instanceof Error ? e.name : '';
    throw new Error(name === 'TimeoutError' ? 'The server took too long to answer.' : 'The server could not be reached.');
  }
  const headers: Record<string, string> = {};
  res.headers.forEach((v, k) => {
    headers[k.toLowerCase()] = v;
  });
  const declared = Number(headers['content-length'] ?? '0');
  if (declared > limits.maxBytes) {
    await res.body?.cancel();
    throw new Error('The server sent more than expected.');
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (res.body) {
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limits.maxBytes) {
        await reader.cancel();
        throw new Error('The server sent more than expected.');
      }
      chunks.push(value);
    }
  }
  const all = Buffer.concat(chunks);
  if (limits.binary) return { status: res.status, headers, body: res.status >= 300 ? all.toString('utf8') : '', bytes: new Uint8Array(all) };
  return { status: res.status, headers, body: all.toString('utf8') };
}

/** Tokens per origin: encrypted on disk (`file`) when the system can, else in memory only. */
export function tokenStore(file: string, box: SecretBox | undefined): TokenStore {
  const persistent = !!box && box.available();
  const memory = new Map<string, string>();
  const readAll = (): Record<string, string> => {
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
      return data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, string>) : {};
    } catch {
      return {};
    }
  };
  const writeAll = (all: Record<string, string>) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(all), { mode: 0o600 });
    fs.renameSync(tmp, file);
  };
  return {
    persistent,
    get(origin) {
      if (!persistent || !box) return memory.get(origin) ?? null;
      const sealed = readAll()[origin];
      if (typeof sealed !== 'string') return null;
      try {
        return box.decrypt(Buffer.from(sealed, 'base64'));
      } catch {
        return null; // another user's or another machine's storage: as good as signed out
      }
    },
    set(origin, token) {
      if (!persistent || !box) {
        memory.set(origin, token);
        return;
      }
      writeAll({ ...readAll(), [origin]: Buffer.from(box.encrypt(token)).toString('base64') });
    },
    remove(origin) {
      memory.delete(origin);
      if (!persistent) return;
      const all = readAll();
      if (!(origin in all)) return;
      delete all[origin];
      writeAll(all);
    },
  };
}

export function nodeCloud(dataFolder: string, box: SecretBox | undefined): CloudServices {
  return { request: cloudRequest, tokens: tokenStore(path.join(dataFolder, 'cloud-tokens.json'), box), connect: roomSocket };
}

/** A live room's socket, with Node's own WebSocket (no cookies, no Origin: the server tells apps from pages by it). */
export function roomSocket(url: string, events: RoomSocketEvents): RoomSocket {
  let closed = false;
  const finish = (code: number, reason: string) => {
    if (closed) return;
    closed = true;
    events.close(code, reason);
  };
  let ws: WebSocket;
  try {
    ws = new WebSocket(url);
  } catch {
    queueMicrotask(() => finish(1006, 'could not connect'));
    return { send: () => {}, close: () => {}, buffered: 0 };
  }
  ws.binaryType = 'arraybuffer';
  ws.onopen = () => events.open();
  ws.onmessage = (e: MessageEvent) => {
    if (closed) return;
    events.message(typeof e.data === 'string' ? e.data : new Uint8Array(e.data as ArrayBuffer));
  };
  ws.onclose = (e: CloseEvent) => finish(e.code, e.reason);
  ws.onerror = () => {
    // A close event follows; nothing to add.
  };
  return {
    send: (data) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(data as string | Uint8Array<ArrayBuffer>);
    },
    close: (code, reason) => {
      try {
        ws.close(code ?? 1000, reason);
      } catch {
        ws.close();
      }
    },
    get buffered() {
      return ws.bufferedAmount;
    },
  };
}
