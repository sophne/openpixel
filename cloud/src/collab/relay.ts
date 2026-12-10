/* The relay: live rooms over WebSocket at /api/rooms (protocol in src/contract/room.ts).

   A room is one document being edited together. The relay keeps it as encoded Yjs updates, never as a live document:
   the compacted state plus the updates since, all also in the database (src/db/repos/rooms.ts). Each update is
   checked, stored and only then passed on to the others, one at a time per room, so everyone gets each person's
   updates in the order they were made (the core relies on that). What the relay enforces:

   - a ticket in the first frame within 5 s; its signature, expiry and the document's room epoch, again on every
     message (and every socket's access again when access may have narrowed: moved, trashed, deleted);
   - viewers' updates are dropped; an update may only carry the Yjs client ids its person claimed (nobody can write
     as someone else); presence is checked, rate-limited, and stamped with the ticket's name and colour;
   - limits per frame (256 KiB), per room (its state), per address and per person (sockets); a malformed frame
     closes the socket.

   The room is saved as a new revision of the document a few seconds after edits settle (at most 30 s after the first
   unsaved one), by the core in a worker thread (saver.ts), in the name of the person who edited last. The room's
   content wins over a revision saved some other way meanwhile, which stays in the history. */
import type { Plans } from '../billing/plans';
import { randomUUID } from 'node:crypto';
import { createHash } from 'node:crypto';
import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import type * as Yjs from 'yjs';
import { yjs } from './yjs';
import type { Config } from '../config';
import * as contract from '../contract';
import { roomPermission } from '../access';
import type { Db } from '../db';
import * as documents from '../db/repos/documents';
import * as rooms from '../db/repos/rooms';
import { inspectFile } from '../files/inspect';
import type { Logger } from '../log';
import { clientIp } from '../net';
import { objectKey, type Storage } from '../storage';
import type { Saver } from './saver';
import { personColor, type TicketPayload, Tickets } from './tickets';

const { ROOM_MESSAGE: MSG, ROOM_CLOSE: CLOSE, ROOM_LIMITS: LIMITS } = contract;

/** What the HTTP routes tell the relay. */
export interface RoomEvents {
  /** Access to the document may have narrowed (moved, trashed, deleted, shared differently): every socket's access
      is checked again. */
  revoke(docId: string): void;
  /** This person's access may have narrowed (removed from a team, a lower role): their sockets are checked again. */
  revokeUser(userId: string): void;
  /** Plans may have ended (billing): every socket's access is checked again. */
  recheckAll(): void;
  /** A revision was saved some other way (an upload, a restore): an idle room starts again from it. */
  contentChanged(docId: string): void;
}

export interface RelayOptions {
  config: Config;
  db: Db;
  storage: Storage;
  log: Logger;
  saver: Saver;
  /** What each space's plan allows: a room opens only where it collaborates (src/billing/plans.ts). */
  plans: Plans;
  /** Timings, shorter in tests. */
  timing?: Partial<typeof TIMING>;
}

const TIMING = {
  /** Save this long after the last edit… */
  saveIdleMs: 3000,
  /** …or this long after the first unsaved one, whichever comes first. */
  saveMaxMs: 30_000,
  /** Keep an empty room loaded this long (people reconnect). */
  unloadMs: 30_000,
  /** Fold the updates into the state when there are this many. */
  compactEvery: 200,
};
const MAX_SOCKETS_PER_IP = 32;
const MAX_SOCKETS_PER_USER = 16;
/** A socket that falls this far behind is closed (it reconnects and catches up with one SYNC2). */
const MAX_BUFFERED = 8 * 1024 * 1024;
const PRESENCE_PER_SECOND = 20;

const EMPTY_PRESENCE: contract.Presence = { cursor: null, sheet: null, layer: null, frame: null, slice: null, tool: '', color: null, selection: null, view: null, viewport: null, agent: null };

interface Conn {
  ws: WebSocket;
  ip: string;
  ticket: TicketPayload | null;
  peer: contract.Peer | null;
  room: Room | null;
  presence: contract.Presence | null;
  /** Messages are handled one after another. */
  chain: Promise<void>;
  tokens: number;
  tokensAt: number;
  helloTimer: ReturnType<typeof setTimeout> | null;
}

class Room {
  readonly sockets = new Set<Conn>();
  /** Yjs client id → the person who claimed it. */
  readonly clients = new Map<number, string>();
  updates: { id: number; data: Uint8Array; authorId: string | null }[];
  private merged: Uint8Array | null = null;
  bytes: number;
  /** Room operations run one at a time. */
  queue: Promise<void> = Promise.resolve();
  saveIdle: ReturnType<typeof setTimeout> | null = null;
  saveMax: ReturnType<typeof setTimeout> | null = null;
  unload: ReturnType<typeof setTimeout> | null = null;
  lastWriter: string | null = null;
  saving = false;
  gone = false;

  constructor(
    readonly id: string,
    public generation: string,
    public state: Uint8Array,
    public upto: number,
    public revision: number,
    public savedUpto: number,
    public epoch: number,
    stored: rooms.StoredRoom,
  ) {
    this.updates = stored.updates;
    for (const c of stored.clients) this.clients.set(c.clientId, c.userId);
    this.lastWriter = [...stored.updates].reverse().find((u) => u.authorId)?.authorId ?? null;
    this.bytes = state.byteLength + stored.updates.reduce((n, u) => n + u.data.byteLength, 0);
  }

  get lastId(): number {
    return this.updates.at(-1)?.id ?? this.upto;
  }
  get dirty(): boolean {
    return this.lastId > this.savedUpto;
  }
  /** Everything in the room as one update. */
  all(): Uint8Array {
    this.merged ??= this.updates.length === 0 ? this.state : yjs().mergeUpdatesV2([this.state, ...this.updates.map((u) => u.data)]);
    return this.merged;
  }
  add(u: { id: number; data: Uint8Array; authorId: string }): void {
    this.updates.push(u);
    this.bytes += u.data.byteLength;
    this.merged = null;
    this.lastWriter = u.authorId;
  }
  compacted(upto: number, state: Uint8Array): void {
    this.updates = this.updates.filter((u) => u.id > upto);
    this.state = state;
    this.upto = upto;
    this.merged = null;
    this.bytes = state.byteLength + this.updates.reduce((n, u) => n + u.data.byteLength, 0);
  }
  reset(stored: rooms.StoredRoom): void {
    this.generation = stored.generation;
    this.state = stored.state;
    this.upto = stored.upto;
    this.revision = stored.revision;
    this.savedUpto = stored.savedUpto;
    this.updates = stored.updates;
    this.clients.clear();
    for (const c of stored.clients) this.clients.set(c.clientId, c.userId);
    this.merged = null;
    this.bytes = stored.state.byteLength + stored.updates.reduce((n, u) => n + u.data.byteLength, 0);
  }
  /** Runs `fn` after everything queued before it; a failure doesn't stop what comes after. */
  run<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.queue.then(fn);
    this.queue = p.then(
      () => undefined,
      () => undefined,
    );
    return p;
  }
}

class Closed extends Error {
  constructor(
    readonly code: number,
    readonly reason: string,
  ) {
    super(reason);
  }
}

export class Relay implements RoomEvents {
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: LIMITS.frameBytes, perMessageDeflate: false });
  private readonly rooms = new Map<string, Room>();
  private readonly loading = new Map<string, Promise<Room>>();
  private readonly perIp = new Map<string, number>();
  private readonly perUser = new Map<string, number>();
  private readonly tickets: Tickets;
  private readonly timing: typeof TIMING;
  private readonly roomBytes: number;
  private nextPeer = 1;
  private closing = false;

  constructor(private readonly o: RelayOptions) {
    yjs(); // loaded by now (loadYjs)
    this.tickets = new Tickets(o.config.authSecret);
    this.timing = { ...TIMING, ...o.timing };
    // A room's state may grow past the file it saves to (history of edits), within reason.
    this.roomBytes = Math.max(16 * 1024 * 1024, o.config.limits.maxFileBytes * 4);
  }

  /** Takes WebSocket upgrades for /api/rooms on this server; leaves every other upgrade alone (refused). */
  attach(server: Server): void {
    server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
      const path = (req.url ?? '').split('?')[0];
      if (path !== '/api/rooms' || this.closing) return refuse(socket, 404);
      // Browsers say where the page came from: only this server's own pages may open rooms. Apps send no Origin.
      const origin = req.headers.origin;
      if (origin !== undefined && origin !== this.o.config.publicUrl) return refuse(socket, 403);
      const forwarded = req.headers['x-forwarded-for'];
      const ip = clientIp(req.socket.remoteAddress, Array.isArray(forwarded) ? forwarded.join(',') : (forwarded ?? null), this.o.config.trustProxyHops) ?? 'unknown';
      if ((this.perIp.get(ip) ?? 0) >= MAX_SOCKETS_PER_IP) return refuse(socket, 429);
      this.wss.handleUpgrade(req, socket, head, (ws) => this.connected(ws, ip));
    });
  }

  /** Saves what isn't saved, closes every socket. */
  async close(): Promise<void> {
    this.closing = true;
    const all = [...this.rooms.values()];
    await Promise.race([Promise.all(all.map((r) => r.run(() => this.save(r)).catch(() => undefined))), new Promise((r) => setTimeout(r, 10_000))]);
    for (const r of all) {
      for (const c of r.sockets) c.ws.close(1001, 'the server is restarting');
      this.dropRoom(r);
    }
    for (const ws of this.wss.clients) ws.close(1001, 'the server is restarting');
    this.wss.close();
  }

  // MARK: - events from the HTTP routes

  revoke(docId: string, onlyUser?: string): void {
    const room = this.rooms.get(docId);
    if (!room) return;
    void room.run(async () => {
      for (const c of [...room.sockets]) {
        if (!c.ticket || (onlyUser !== undefined && c.ticket.user !== onlyUser)) continue;
        const a = await rooms.access(this.o.db, c.ticket.user, docId).catch(() => null);
        const collab = a ? await this.o.plans.ofDocument(a).then((p) => p.collab, () => false) : false;
        // Gone, moved on, no plan, or now only allowed to watch while this socket may edit: it joins again with what is
        // true now.
        const narrowed = !a || !collab || a.deleted || a.epoch !== c.ticket.epoch || (c.peer?.permission === 'edit' && roomPermission(a.role) === 'view');
        if (narrowed) {
          room.epoch = Math.max(room.epoch, a?.epoch ?? room.epoch + 1);
          c.ws.close(CLOSE.ACCESS, 'access to this file changed');
        }
      }
    });
  }

  revokeUser(userId: string): void {
    for (const [docId, room] of this.rooms) {
      if ([...room.sockets].some((c) => c.ticket?.user === userId)) this.revoke(docId, userId);
    }
  }

  recheckAll(): void {
    for (const docId of this.rooms.keys()) this.revoke(docId);
  }

  contentChanged(docId: string): void {
    const room = this.rooms.get(docId);
    if (!room) return;
    void room.run(async () => {
      if (room.dirty || room.saving || room.gone) return; // the room's own edits win when it saves
      const someone = [...room.sockets].find((c) => c.ticket)?.ticket?.user;
      if (!someone) return this.dropRoom(room);
      const a = await rooms.access(this.o.db, someone, docId);
      if (!a || a.deleted || a.head === room.revision) return;
      const stored = await this.startFromHead(docId, someone, a.head, room.generation);
      room.reset(stored);
      for (const c of [...room.sockets]) c.ws.close(CLOSE.RESET, 'the file changed: join again');
    });
  }

  // MARK: - sockets

  private connected(ws: WebSocket, ip: string): void {
    this.perIp.set(ip, (this.perIp.get(ip) ?? 0) + 1);
    const conn: Conn = { ws, ip, ticket: null, peer: null, room: null, presence: null, chain: Promise.resolve(), tokens: PRESENCE_PER_SECOND, tokensAt: Date.now(), helloTimer: null };
    conn.helloTimer = setTimeout(() => ws.close(CLOSE.TICKET, 'no ticket'), LIMITS.helloMs);
    ws.on('message', (data: RawData, isBinary: boolean) => {
      const bytes = toBytes(data);
      conn.chain = conn.chain.then(() =>
        this.message(conn, bytes, isBinary).catch((e: unknown) => {
          if (e instanceof Closed) return ws.close(e.code, e.reason);
          this.o.log.error('room message failed', { error: e });
          ws.close(CLOSE.SERVER, 'something went wrong');
        }),
      );
    });
    ws.on('close', () => {
      if (conn.helloTimer) clearTimeout(conn.helloTimer);
      const n = (this.perIp.get(ip) ?? 1) - 1;
      if (n > 0) this.perIp.set(ip, n);
      else this.perIp.delete(ip);
      conn.chain = conn.chain.then(() => this.left(conn));
    });
    ws.on('error', () => ws.terminate());
  }

  private async message(conn: Conn, data: Uint8Array, isBinary: boolean): Promise<void> {
    if (conn.ws.readyState !== WebSocket.OPEN) return;
    if (!isBinary) return this.control(conn, data);
    const room = conn.room;
    if (!room || !conn.ticket || !conn.peer) throw new Closed(CLOSE.TICKET, 'say hello first');
    this.checkTicket(conn, room);
    if (data.byteLength < 1) throw new Closed(CLOSE.MALFORMED, 'empty frame');
    const type = data[0];
    const payload = data.subarray(1);
    switch (type) {
      case MSG.SYNC1:
        return room.run(async () => {
          let diff: Uint8Array;
          try {
            yjs().decodeStateVector(payload);
            diff = yjs().diffUpdateV2(room.all(), payload);
          } catch {
            throw new Closed(CLOSE.MALFORMED, 'bad state vector');
          }
          send(conn, MSG.SYNC2, diff);
        });
      case MSG.SYNC2:
      case MSG.UPDATE:
        // A viewer's edits are never kept or passed on.
        if (conn.peer.permission !== 'edit') return;
        return room.run(() => this.update(conn, room, payload));
      case MSG.PRESENCE:
        return this.presence(conn, room, payload);
      default:
        throw new Closed(CLOSE.MALFORMED, 'unknown message');
    }
  }

  private checkTicket(conn: Conn, room: Room): void {
    const t = conn.ticket!;
    if (Date.now() > t.exp) throw new Closed(CLOSE.EXPIRED, 'the ticket ran out');
    if (t.epoch !== room.epoch) throw new Closed(CLOSE.ACCESS, 'access to this file changed');
  }

  /** Text frames: hello (first) and renew. */
  private async control(conn: Conn, data: Uint8Array): Promise<void> {
    let msg: { type: 'hello' | 'renew'; ticket: string };
    try {
      const parsed = contract.RoomHello.safeParse(JSON.parse(Buffer.from(data).toString('utf8')));
      if (!parsed.success) throw new Error('bad');
      msg = parsed.data;
    } catch {
      throw new Closed(conn.ticket ? CLOSE.MALFORMED : CLOSE.TICKET, 'expected {"type":"hello","ticket":…}');
    }
    const t = this.tickets.read(msg.ticket);
    if (!t || Date.now() > t.exp) throw new Closed(CLOSE.TICKET, 'not a valid ticket');
    if (msg.type === 'renew') {
      const old = conn.ticket;
      if (!old || !conn.room || t.doc !== old.doc || t.user !== old.user || t.exp < old.exp) throw new Closed(CLOSE.TICKET, 'not a ticket for this room');
      if (t.epoch !== conn.room.epoch) throw new Closed(CLOSE.ACCESS, 'access to this file changed');
      conn.ticket = t;
      sendControl(conn, { type: 'renewed', expiresAt: new Date(t.exp).toISOString() });
      return;
    }
    if (conn.ticket) throw new Closed(CLOSE.MALFORMED, 'already said hello');
    if (conn.helloTimer) clearTimeout(conn.helloTimer);
    conn.helloTimer = null;
    const a = await rooms.access(this.o.db, t.user, t.doc);
    if (!a || a.deleted || a.epoch !== t.epoch) throw new Closed(CLOSE.ACCESS, 'no access to this file');
    if (!(await this.o.plans.ofDocument(a)).collab) throw new Closed(CLOSE.ACCESS, 'live editing here needs a team plan');
    if ((this.perUser.get(t.user) ?? 0) >= MAX_SOCKETS_PER_USER) throw new Closed(CLOSE.TOO_MANY, 'too many rooms open');
    // The role now, not when the ticket was made: a viewer never edits, whatever the ticket says.
    const permission: contract.Peer['permission'] = roomPermission(a.role) === 'view' ? 'view' : t.perm;
    const room = await this.room(t.doc, t.user, a);
    if (conn.ws.readyState !== WebSocket.OPEN) return;
    this.perUser.set(t.user, (this.perUser.get(t.user) ?? 0) + 1);
    conn.ticket = t;
    conn.peer = { peer: this.nextPeer++, user: t.user, name: t.name, color: personColor(t.user), permission };
    conn.room = room;
    await room.run(async () => {
      if (room.unload) clearTimeout(room.unload);
      room.unload = null;
      room.sockets.add(conn);
      sendControl(conn, { type: 'welcome', you: conn.peer!, room: room.generation, revision: room.revision });
      send(conn, MSG.SYNC1, yjs().encodeStateVectorFromUpdateV2(room.all()));
      for (const other of room.sockets) if (other !== conn && other.peer) sendPresence(conn, { who: other.peer, state: other.presence ?? EMPTY_PRESENCE });
      this.broadcast(room, conn, () => presenceFrame({ who: conn.peer!, state: EMPTY_PRESENCE }));
    });
  }

  private async left(conn: Conn): Promise<void> {
    const room = conn.room;
    if (!room || !conn.peer || !conn.ticket) return;
    const n = (this.perUser.get(conn.ticket.user) ?? 1) - 1;
    if (n > 0) this.perUser.set(conn.ticket.user, n);
    else this.perUser.delete(conn.ticket.user);
    conn.room = null;
    await room.run(async () => {
      room.sockets.delete(conn);
      this.broadcast(room, null, () => presenceFrame({ who: conn.peer!, state: null }));
      if (room.sockets.size > 0 || room.gone) return;
      // The last one left: save now, then let the room go after a while.
      await this.save(room).catch((e: unknown) => this.o.log.error('room save failed', { error: e, document: room.id }));
      room.unload = setTimeout(() => {
        void room.run(async () => {
          if (room.sockets.size > 0) return;
          await this.compact(room).catch(() => undefined);
          if (room.sockets.size === 0) this.dropRoom(room);
        });
      }, this.timing.unloadMs);
      room.unload.unref?.();
    });
  }

  // MARK: - updates and presence

  private async update(conn: Conn, room: Room, data: Uint8Array): Promise<void> {
    if (conn.ws.readyState !== WebSocket.OPEN || room.gone) return;
    let decoded: ReturnType<typeof Yjs.decodeUpdateV2>;
    try {
      decoded = yjs().decodeUpdateV2(data);
    } catch {
      throw new Closed(CLOSE.MALFORMED, 'not an update');
    }
    const ids = [...new Set(decoded.structs.map((s) => s.id.client))];
    if (ids.length === 0 && decoded.ds.clients.size === 0) return; // nothing in it
    const user = conn.ticket!.user;
    const fresh: number[] = [];
    for (const id of ids) {
      const owner = room.clients.get(id);
      if (owner === undefined) fresh.push(id);
      else if (owner !== user) throw new Closed(CLOSE.MALFORMED, 'an update in someone else’s name');
    }
    if (fresh.length > 64) throw new Closed(CLOSE.MALFORMED, 'too many client ids');
    if (fresh.length > 0) {
      const taken = await rooms.claim(this.o.db, user, room.id, room.generation, fresh);
      if (taken.length > 0) throw new Closed(CLOSE.MALFORMED, 'an update in someone else’s name');
      for (const id of fresh) room.clients.set(id, user);
    }
    if (room.bytes + data.byteLength > this.roomBytes) {
      await this.compact(room);
      if (room.bytes + data.byteLength > this.roomBytes) throw new Closed(CLOSE.TOO_LARGE, 'this file is too large to edit live');
    }
    // Stored first, then passed on: nobody sees an edit the room could lose.
    const [id] = await rooms.append(this.o.db, user, room.id, room.generation, [data]);
    room.add({ id: id!, data, authorId: user });
    this.broadcast(room, conn, () => frame(MSG.UPDATE, data));
    this.scheduleSave(room);
    if (room.updates.length >= this.timing.compactEvery) await this.compact(room).catch((e: unknown) => this.o.log.warn('room compaction failed', { error: e, document: room.id }));
  }

  private presence(conn: Conn, room: Room, data: Uint8Array): void {
    if (data.byteLength > LIMITS.presenceBytes) throw new Closed(CLOSE.TOO_LARGE, 'presence too large');
    const now = Date.now();
    conn.tokens = Math.min(PRESENCE_PER_SECOND, conn.tokens + ((now - conn.tokensAt) / 1000) * PRESENCE_PER_SECOND);
    conn.tokensAt = now;
    if (conn.tokens < 1) return; // too often: dropped
    conn.tokens -= 1;
    let state: contract.Presence;
    try {
      const p = contract.Presence.safeParse(JSON.parse(Buffer.from(data).toString('utf8')));
      if (!p.success) throw new Error('bad');
      state = p.data;
    } catch {
      throw new Closed(CLOSE.MALFORMED, 'bad presence');
    }
    conn.presence = state;
    // Who it is comes from the ticket, never from what the client sent.
    this.broadcast(room, conn, () => presenceFrame({ who: conn.peer!, state }));
  }

  private broadcast(room: Room, except: Conn | null, make: () => Uint8Array): void {
    let f: Uint8Array | null = null;
    for (const c of room.sockets) {
      if (c === except || c.ws.readyState !== WebSocket.OPEN) continue;
      if (c.ws.bufferedAmount > MAX_BUFFERED) {
        c.ws.close(CLOSE.TOO_LARGE, 'too far behind: join again');
        continue;
      }
      f ??= make();
      c.ws.send(f);
    }
  }

  // MARK: - loading, saving, compacting

  private room(docId: string, actorId: string, a: rooms.RoomAccess): Promise<Room> {
    const live = this.rooms.get(docId);
    if (live && !live.gone) {
      live.epoch = a.epoch;
      return Promise.resolve(live);
    }
    let p = this.loading.get(docId);
    if (!p) {
      p = this.load(docId, actorId, a).finally(() => this.loading.delete(docId));
      this.loading.set(docId, p);
    }
    return p;
  }

  private async load(docId: string, actorId: string, a: rooms.RoomAccess): Promise<Room> {
    let stored = await rooms.load(this.o.db, actorId, docId);
    const dirty = stored ? Math.max(stored.upto, stored.updates.at(-1)?.id ?? 0) > stored.savedUpto : false;
    // No room yet, or one that is behind the file and has nothing unsaved: start from the newest revision.
    if (!stored || (stored.revision !== a.head && !dirty)) stored = await this.startFromHead(docId, actorId, a.head, stored?.generation ?? null);
    const room = new Room(docId, stored.generation, stored.state, stored.upto, stored.revision, stored.savedUpto, a.epoch, stored);
    this.rooms.set(docId, room);
    return room;
  }

  private async startFromHead(docId: string, actorId: string, head: number, replace: string | null): Promise<rooms.StoredRoom> {
    const rev = await documents.revisionKey(this.o.db, actorId, docId, 'head');
    if (!rev) throw new Closed(CLOSE.ACCESS, 'no access to this file');
    const file = await this.o.storage.get(rev.key);
    if (!file) throw new Error(`stored file missing for document ${docId}`);
    const seeded = await this.o.saver.seed(file);
    return rooms.start(this.o.db, actorId, docId, { generation: randomUUID(), state: seeded.state, revision: head, replace });
  }

  private scheduleSave(room: Room): void {
    if (room.saveIdle) clearTimeout(room.saveIdle);
    const go = () => {
      if (room.saveIdle) clearTimeout(room.saveIdle);
      if (room.saveMax) clearTimeout(room.saveMax);
      room.saveIdle = room.saveMax = null;
      void room.run(() => this.save(room)).catch((e: unknown) => this.o.log.error('room save failed', { error: e, document: room.id }));
    };
    room.saveIdle = setTimeout(go, this.timing.saveIdleMs);
    room.saveMax ??= setTimeout(go, this.timing.saveMaxMs);
  }

  /** Saves the room as a new revision if it has unsaved edits. Runs inside room.run(). */
  private async save(room: Room): Promise<void> {
    if (!room.dirty || room.gone || !room.lastWriter) return;
    room.saving = true;
    try {
      const upto = room.lastId;
      const writer = room.lastWriter;
      const { file } = await this.o.saver.save(room.all());
      const kind = inspectFile(file); // what the core wrote is checked like any upload
      const sha256 = createHash('sha256').update(file).digest('hex');
      const current = await documents.get(this.o.db, writer, room.id);
      if (!current || current.deletedAt) {
        room.savedUpto = upto; // nothing to save into: the edits stay in the room only
        return;
      }
      let revision = current.headRevision;
      if (current.sha256 !== sha256) {
        const key = objectKey(room.id, sha256);
        let stored = false;
        const content: documents.Content = { key, sha256, size: file.byteLength, store: async () => { await this.o.storage.put(key, file); stored = true; } };
        const write = (base: number) => documents.write(this.o.db, writer, { id: room.id, base, kind, content, defaultLimit: this.o.config.limits.spaceBytes, action: 'doc.room_saved' });
        try {
          let done: documents.DocumentRow | null;
          try {
            done = await write(room.revision);
          } catch (e) {
            // Someone saved another way meanwhile: the room's content goes on top (theirs stays in the history).
            if (!(e instanceof documents.Conflict)) throw e;
            this.o.log.warn('room saved over a newer revision', { document: room.id, base: room.revision, head: e.current.headRevision });
            done = await write(e.current.headRevision);
          }
          if (!done) return;
          revision = done.headRevision;
        } catch (e) {
          if (stored) await documents.queueGarbage(this.o.db, key, room.id).catch(() => undefined);
          if (e instanceof documents.QuotaExceeded) {
            for (const c of room.sockets) sendControl(c, { type: 'notice', text: 'The file could not be saved: there is not enough space left. Your edits are kept in the room.' });
            return;
          }
          throw e;
        }
      }
      await rooms.saved(this.o.db, writer, room.id, room.generation, revision, upto);
      room.savedUpto = upto;
      room.revision = revision;
      for (const c of room.sockets) sendControl(c, { type: 'saved', revision });
    } finally {
      room.saving = false;
    }
  }

  /** Folds the updates into the state, in memory and in the database. Runs inside room.run(). */
  private async compact(room: Room): Promise<void> {
    if (room.updates.length === 0 || !room.lastWriter) return;
    const upto = room.lastId;
    const state = room.all();
    if (await rooms.compact(this.o.db, room.lastWriter, room.id, room.generation, upto, state)) room.compacted(upto, state);
  }

  private dropRoom(room: Room): void {
    room.gone = true;
    for (const t of [room.saveIdle, room.saveMax, room.unload]) if (t) clearTimeout(t);
    if (this.rooms.get(room.id) === room) this.rooms.delete(room.id);
  }
}

// MARK: - frames

function toBytes(data: RawData): Uint8Array {
  if (Array.isArray(data)) return new Uint8Array(Buffer.concat(data));
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
}

function frame(type: number, payload: Uint8Array): Uint8Array {
  const f = new Uint8Array(payload.byteLength + 1);
  f[0] = type;
  f.set(payload, 1);
  return f;
}

function presenceFrame(p: contract.PeerPresence): Uint8Array {
  return frame(MSG.PRESENCE, new TextEncoder().encode(JSON.stringify(p)));
}

function send(c: Conn, type: number, payload: Uint8Array): void {
  if (c.ws.readyState === WebSocket.OPEN) c.ws.send(frame(type, payload));
}

function sendPresence(c: Conn, p: contract.PeerPresence): void {
  if (c.ws.readyState === WebSocket.OPEN) c.ws.send(presenceFrame(p));
}

function sendControl(c: Conn, m: contract.RoomControl): void {
  if (c.ws.readyState === WebSocket.OPEN) c.ws.send(JSON.stringify(m));
}

function refuse(socket: Duplex, status: number): void {
  const text = { 403: 'Forbidden', 404: 'Not Found', 429: 'Too Many Requests' }[status] ?? 'Bad Request';
  socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}
