/* A room client for the tests: a WebSocket that speaks the room protocol (src/contract/room.ts) and, when asked to,
   a real OpenPixel core (the same build the saver uses) that joins the room and makes real edits. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import WebSocket from 'ws';
import * as Y from 'yjs';
import { coreDir } from '../src/collab/saver';
import * as contract from '../src/contract';
import type { Client } from './helpers';

const { ROOM_MESSAGE: MSG } = contract;

 
let core: any = null;
export async function loadCore(): Promise<any> {
  if (core) return core;
  const dir = coreDir();
  core = await import(pathToFileURL(join(dir, 'openpixel_wasm.js')).href);
  core.initSync({ module: readFileSync(join(dir, 'openpixel_wasm_bg.wasm')) });
  return core;
}

export interface Closed {
  code: number;
  reason: string;
}

export class RoomClient {
  readonly ws: WebSocket;
  readonly controls: contract.RoomControl[] = [];
  readonly updates: Uint8Array[] = [];
  readonly presence: contract.PeerPresence[] = [];
  readonly sync2: Uint8Array[] = [];
  closed: Closed | null = null;
   
  engine: any = null;
  private waiters: (() => void)[] = [];

  constructor(url: string, origin?: string) {
    this.ws = new WebSocket(url, origin ? { origin } : {});
    this.ws.binaryType = 'nodebuffer';
    this.ws.on('message', (data: Buffer, isBinary: boolean) => {
      if (!isBinary) this.controls.push(contract.RoomControl.parse(JSON.parse(data.toString('utf8'))));
      else {
        const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
        const payload = bytes.slice(1);
        if (bytes[0] === MSG.UPDATE) {
          this.updates.push(payload);
          this.engine?.applyUpdate(payload);
        } else if (bytes[0] === MSG.SYNC2) {
          this.sync2.push(payload);
          if (this.engine) this.engine.applyUpdate(payload);
        } else if (bytes[0] === MSG.PRESENCE) this.presence.push(contract.PeerPresence.parse(JSON.parse(Buffer.from(payload).toString('utf8'))));
      }
      this.wake();
    });
    this.ws.on('close', (code: number, reason: Buffer) => {
      this.closed = { code, reason: reason.toString('utf8') };
      this.wake();
    });
    this.ws.on('error', () => this.wake());
  }

  /** Opens a room on a document as this person: a ticket, then hello, then sync. Waits for the welcome. */
  static async join(person: Client, docId: string, options: { engine?: boolean } = {}): Promise<RoomClient> {
    const t = await person.post(`/api/documents/${docId}/ticket`);
    if (t.status !== 200) throw new Error(`ticket: ${t.status} ${JSON.stringify(t.body)}`);
    const ticket = contract.Ticket.parse(t.body);
    const c = new RoomClient(ticket.url);
    await c.opened();
    c.hello(ticket.ticket);
    await c.until(() => c.controls.some((m) => m.type === 'welcome') || c.closed !== null);
    if (c.closed) throw new Error(`closed ${c.closed.code} ${c.closed.reason}`);
    c.send(MSG.SYNC1, Y.encodeStateVector(new Y.Doc()));
    await c.until(() => c.sync2.length > 0);
    if (options.engine) {
      const { Engine } = await loadCore();
      const files = new Map<string, Uint8Array>();
      c.engine = new Engine({ read: (p: string) => files.get(p), write: (p: string, d: Uint8Array) => files.set(p, d), exists: (p: string) => files.has(p), createDirAll: () => {}, homeDir: () => '/', now: () => Date.now() / 1000 });
      c.engine.share(1 + Math.floor(Math.random() * 2 ** 40), c.sync2[0]);
    }
    c.ticket = ticket;
    return c;
  }
  ticket: contract.Ticket | null = null;

  get welcome(): Extract<contract.RoomControl, { type: 'welcome' }> {
    const w = this.controls.find((m) => m.type === 'welcome');
    if (!w || w.type !== 'welcome') throw new Error('no welcome');
    return w;
  }

  opened(): Promise<void> {
    return new Promise((resolve, reject) => {
      if (this.ws.readyState === WebSocket.OPEN) return resolve();
      this.ws.once('open', () => resolve());
      this.ws.once('error', reject);
      this.ws.once('unexpected-response', (_req, res) => reject(new Error(`refused ${res.statusCode}`)));
    });
  }

  hello(ticket: string, type: 'hello' | 'renew' = 'hello'): void {
    this.ws.send(JSON.stringify({ type, ticket }));
  }

  send(type: number, payload: Uint8Array): void {
    const f = new Uint8Array(payload.byteLength + 1);
    f[0] = type;
    f.set(payload, 1);
    this.ws.send(f);
  }

  sendRaw(bytes: Uint8Array | string): void {
    this.ws.send(bytes);
  }

  /** Runs a tool on this client's core and sends the edits it made. Answers the updates sent. */
  edit(tool: string, args: Record<string, unknown>): Uint8Array[] {
    this.engine.execute(tool, JSON.stringify(args), 'test');
    const ups: Uint8Array[] = this.engine.takeUpdates();
    for (const u of ups) this.send(MSG.UPDATE, u);
    return ups;
  }

  presenceOf(state: contract.Presence | Record<string, unknown>): void {
    this.send(MSG.PRESENCE, new TextEncoder().encode(JSON.stringify(state)));
  }

  until(check: () => boolean, ms = 5000): Promise<void> {
    if (check()) return Promise.resolve();
    return new Promise((resolve, reject) => {
      // Checked on every event of this socket, and every 20 ms for conditions about other things.
      const poll = setInterval(() => look(), 20);
      const timer = setTimeout(() => {
        clearInterval(poll);
        reject(new Error('timed out'));
      }, ms);
      let done = false;
      const look = () => {
        if (done) return;
        if (check()) {
          done = true;
          clearTimeout(timer);
          clearInterval(poll);
          resolve();
        } else this.waiters.push(look);
      };
      this.waiters.push(look);
    });
  }

  close(): void {
    this.ws.close();
  }

  private wake(): void {
    const w = this.waiters;
    this.waiters = [];
    for (const f of w) f();
  }
}

/** A Presence with everything empty, to fill in. */
export const presence = (p: Partial<contract.Presence> = {}): contract.Presence => ({
  cursor: null,
  sheet: null,
  layer: null,
  frame: null,
  slice: null,
  tool: 'pen',
  color: null,
  selection: null,
  view: null,
  viewport: null,
  agent: null,
  ...p,
});
