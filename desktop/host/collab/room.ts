/* A tab's live room (docs/cloud/PLAN.md, phase 3): the tab's own core edits together with everyone else who has
   the file open, through the server's relay (cloud/src/collab/relay.ts, protocol in cloud/src/contract/room.ts).

   The room asks the server for a ticket, opens a WebSocket, says hello with it, and joins: the document becomes the
   room's (the server sends all of it in one SYNC2) and from then on the core's own edits go out as they happen and
   everyone else's come in. When the connection drops, the tab keeps working; on the way back each side sends the
   other what it is missing (SYNC1 → SYNC2), so edits made offline are not lost. The ticket is renewed a minute
   before it runs out. Losing access ends the room for good: the tab keeps what it has, as a file here.

   Presence (where each person is and what they look at) travels next to the document, never in it. */
import * as contract from '../../../cloud/src/contract';
import type { CloudHost } from '../cloud/index';
import type { Engine } from '../core';
import type { Platform, RoomSocket } from '../platform';

const { ROOM_MESSAGE: MSG, ROOM_CLOSE: CLOSE, ROOM_LIMITS: LIMITS } = contract;

export type RoomStatus = 'connecting' | 'live' | 'offline' | 'closed';

export interface RoomPeer extends contract.Peer {
  state: contract.Presence | null;
  /** When their presence last changed (ms since 1970). */
  seen: number;
}

export interface RoomEvents {
  /** Status, permission or the people in the room changed. */
  changed(): void;
  /** Something the person should know. */
  note(text: string): void;
  /** The server saved the room as this revision of the file. */
  saved(revision: number): void;
}

export interface RoomOptions {
  platform: Platform;
  cloud: () => Promise<CloudHost>;
  server: string;
  doc: string;
  /** The file's name, for notes. */
  name: string;
  engine: Engine;
  events: RoomEvents;
  /** Tests make these quicker. */
  random?: () => number;
  retryMs?: (attempt: number) => number;
}

const PRESENCE_EVERY_MS = 100;
/** An agent counts as working here this long after its last call. */
const AGENT_MS = 5000;
const EMPTY: contract.Presence = { cursor: null, sheet: null, layer: null, frame: null, slice: null, tool: '', color: null, selection: null, view: null, viewport: null, agent: null };
const RENEW_BEFORE_MS = 60_000;

export class Room {
  status: RoomStatus = 'connecting';
  permission: contract.RoomPermission = 'view';
  you: contract.Peer | null = null;
  readonly peers = new Map<number, RoomPeer>();
  /** The room's generation this tab's document belongs to (null: not joined yet). */
  private generation: string | null = null;
  private joined = false;
  private socket: RoomSocket | null = null;
  private expiresAt = 0;
  private attempt = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private renewTimer: ReturnType<typeof setTimeout> | null = null;
  private presenceTimer: ReturnType<typeof setTimeout> | null = null;
  private lastPresence: contract.Presence | null = null;
  private presenceSentAt = 0;
  private agentName: string | null = null;
  private agentTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;
  private readonly o: RoomOptions;

  constructor(o: RoomOptions) {
    this.o = o;
  }

  get server(): string { return this.o.server; }
  get doc(): string { return this.o.doc; }
  get engine(): Engine { return this.o.engine; }
  /** Edits made here reach the others. */
  get canEdit(): boolean { return this.permission === 'edit'; }

  start(): void {
    void this.connect();
  }

  /** The tab's core changed something itself (an edit, undo, redo): send it to the others. */
  local(): void {
    const ups = this.o.engine.takeUpdates();
    // Offline, or before joining: nothing is lost, the next SYNC sends whatever the server doesn't have.
    if (this.status !== 'live' || !this.canEdit) return;
    for (const u of ups) {
      if (u.byteLength + 1 > LIMITS.frameBytes) {
        // Too big for one frame: the connection starts over and the difference goes up in the sync instead.
        this.socket?.close(4000, 'resync');
        return;
      }
      this.send(MSG.UPDATE, u);
    }
  }

  /** Where this person is and what they look at; sent at most ten times a second (the latest wins). */
  presence(state: contract.Presence): void {
    const parsed = contract.Presence.safeParse(state);
    if (!parsed.success) return;
    this.lastPresence = parsed.data;
    if (this.presenceTimer) return;
    const wait = Math.max(0, this.presenceSentAt + PRESENCE_EVERY_MS - Date.now());
    this.presenceTimer = setTimeout(() => {
      this.presenceTimer = null;
      this.sendPresence();
    }, wait);
  }

  /** An agent (`openpixel --mcp`) just edited this file for the person: the others see its name for a while. */
  agentActive(name: string): void {
    const fresh = this.agentName !== name;
    this.agentName = name.slice(0, 80);
    if (this.agentTimer) clearTimeout(this.agentTimer);
    this.agentTimer = setTimeout(() => {
      this.agentTimer = null;
      this.agentName = null;
      this.presence(this.lastPresence ?? EMPTY);
    }, AGENT_MS);
    if (fresh) this.presence(this.lastPresence ?? EMPTY);
  }

  /** What the page shows: who is here and how the room is doing. */
  view(): { status: RoomStatus; permission: contract.RoomPermission; you: contract.Peer | null; peers: RoomPeer[] } {
    return { status: this.status, permission: this.permission, you: this.you, peers: [...this.peers.values()] };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const t of [this.retryTimer, this.renewTimer, this.presenceTimer, this.agentTimer]) if (t) clearTimeout(t);
    this.socket?.close(1000, 'closed');
    this.socket = null;
    this.peers.clear();
  }

  // MARK: - the connection

  private async connect(): Promise<void> {
    if (this.disposed) return;
    this.set('connecting');
    const net = this.o.platform.cloud;
    if (!net?.connect) return this.end('Live editing needs the desktop app.');
    let ticket: contract.Ticket;
    try {
      ticket = (await (await this.o.cloud()).ticket(this.o.server, this.o.doc)).ticket;
    } catch (e) {
      const text = e instanceof Error ? e.message : String(e);
      // No access, or the file is gone or in the trash: the room ends. Anything else: try again later.
      if (/not found|trash|no access|not signed in/i.test(text)) return this.end(`“${this.o.name}” can no longer be edited live: ${text}`);
      return this.retry();
    }
    if (this.disposed) return;
    this.expiresAt = Date.parse(ticket.expiresAt);
    const socket = net.connect(ticket.url, {
      open: () => socket.send(JSON.stringify({ type: 'hello', ticket: ticket.ticket })),
      message: (data) => {
        if (this.socket !== socket) return;
        try {
          if (typeof data === 'string') this.control(data);
          else this.binary(data);
        } catch {
          socket.close(4000, 'resync');
        }
      },
      close: (code, reason) => {
        if (this.socket !== socket) return;
        this.socket = null;
        this.closed(code, reason);
      },
    });
    this.socket = socket;
  }

  private control(text: string): void {
    const m = contract.RoomControl.parse(JSON.parse(text));
    switch (m.type) {
      case 'welcome': {
        this.attempt = 0;
        this.you = m.you;
        this.permission = m.you.permission;
        if (this.generation !== null && m.room !== this.generation && this.joined) {
          // The room started again from a newer revision of the file: this copy joins it afresh.
          this.o.engine.unshare();
          this.joined = false;
        }
        this.generation = m.room;
        this.peers.clear();
        // What this side has (nothing yet, before joining): the server answers with what it is missing.
        this.send(MSG.SYNC1, this.joined ? this.o.engine.encodeStateVector() : new Uint8Array([0]));
        this.scheduleRenew();
        this.o.events.changed();
        return;
      }
      case 'saved':
        this.o.events.saved(m.revision);
        return;
      case 'renewed':
        this.expiresAt = Date.parse(m.expiresAt);
        this.scheduleRenew();
        return;
      case 'notice':
        this.o.events.note(m.text);
        return;
    }
  }

  private binary(data: Uint8Array): void {
    if (data.byteLength < 1) return;
    const payload = data.subarray(1);
    switch (data[0]) {
      case MSG.SYNC1:
        // The server's state vector: send what it doesn't have (edits made while offline).
        if (this.joined && this.canEdit) this.send(MSG.SYNC2, this.o.engine.encodeDiff(payload));
        return;
      case MSG.SYNC2:
        if (!this.joined) {
          this.o.engine.share(this.clientId(), payload);
          this.o.engine.takeUpdates();
          this.joined = true;
        } else this.o.engine.applyUpdate(payload);
        this.set('live');
        if (this.lastPresence) this.sendPresence();
        return;
      case MSG.UPDATE:
        if (this.joined) this.o.engine.applyUpdate(payload);
        return;
      case MSG.PRESENCE: {
        const p = contract.PeerPresence.parse(JSON.parse(new TextDecoder().decode(payload)));
        if (p.who.peer === this.you?.peer) return;
        if (p.state === null) this.peers.delete(p.who.peer);
        else this.peers.set(p.who.peer, { ...p.who, state: p.state, seen: Date.now() });
        this.o.events.changed();
        return;
      }
    }
  }

  private closed(code: number, reason: string): void {
    this.peers.clear();
    if (this.renewTimer) clearTimeout(this.renewTimer);
    this.renewTimer = null;
    if (this.disposed) return;
    if (code === CLOSE.ACCESS) return this.end(`You no longer have access to “${this.o.name}” in the Cloud. What you see stays here as a file.`);
    if (code === CLOSE.TOO_LARGE && /too large/.test(reason)) return this.end(`“${this.o.name}” is too large to edit live. It is saved to the Cloud the usual way instead.`);
    // A new ticket (it ran out, or the room started again) or a resync: right away. Otherwise: a moment later.
    if (code === CLOSE.EXPIRED || code === CLOSE.TICKET || code === CLOSE.RESET || code === 4000) {
      if (this.attempt++ < 3) {
        void this.connect();
        return;
      }
    }
    this.retry();
  }

  private retry(): void {
    if (this.disposed) return;
    this.set('offline');
    const n = this.attempt++;
    const wait = this.o.retryMs ? this.o.retryMs(n) : Math.min(30_000, 1000 * 2 ** Math.min(n, 5)) * (0.75 + 0.5 * this.random());
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.connect();
    }, wait);
  }

  /** The room is over for this tab: it keeps its document and stops sharing. */
  private end(note: string): void {
    if (this.disposed) return;
    this.status = 'closed';
    this.socket?.close(1000, 'closed');
    this.socket = null;
    if (this.joined) this.o.engine.unshare();
    this.joined = false;
    this.o.events.note(note);
    this.o.events.changed();
    this.dispose();
  }

  private scheduleRenew(): void {
    if (this.renewTimer) clearTimeout(this.renewTimer);
    const wait = Math.max(1000, this.expiresAt - Date.now() - RENEW_BEFORE_MS);
    this.renewTimer = setTimeout(() => {
      this.renewTimer = null;
      void this.renew();
    }, wait);
  }

  private async renew(): Promise<void> {
    try {
      const { ticket } = await (await this.o.cloud()).ticket(this.o.server, this.o.doc);
      this.socket?.send(JSON.stringify({ type: 'renew', ticket: ticket.ticket }));
    } catch {
      // The socket closes when the old ticket runs out; the reconnect asks again.
    }
  }

  private sendPresence(): void {
    if (this.status !== 'live' || !this.lastPresence) return;
    this.presenceSentAt = Date.now();
    this.send(MSG.PRESENCE, new TextEncoder().encode(JSON.stringify({ ...this.lastPresence, agent: this.agentName })));
  }

  private send(type: number, payload: Uint8Array): void {
    const s = this.socket;
    if (!s) return;
    const f = new Uint8Array(payload.byteLength + 1);
    f[0] = type;
    f.set(payload, 1);
    s.send(f);
  }

  private set(status: RoomStatus): void {
    if (this.status === status) return;
    this.status = status;
    this.o.events.changed();
  }

  private random(): number {
    return this.o.random ? this.o.random() : Math.random();
  }

  /** A Yjs client id for this join: random, 1 to 2^47. */
  private clientId(): number {
    return 1 + Math.floor(this.random() * (2 ** 47 - 1));
  }
}
