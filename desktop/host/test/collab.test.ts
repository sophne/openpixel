// Live rooms on the app's side (host/collab/room.ts), with real cores (desktop/core-pkg: `npm run build:core`) and
// a small relay in this process that speaks the server's protocol (cloud/src/contract/room.ts): joining, edits both
// ways, edits made offline arriving after a reconnect, viewers, presence, losing access, and a room that started
// again from a newer revision. The server's own relay is tested in cloud/test/rooms.test.ts.
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import * as contract from '../../../cloud/src/contract';
import type { CloudHost } from '../cloud/index';
import { Room, type RoomEvents } from '../collab/room';
import { Core, type CorePackage, type Engine } from '../core';
import type { Platform, RoomSocket, RoomSocketEvents } from '../platform';
import { memoryPlatform } from './fakes';

const { ROOM_MESSAGE: MSG, ROOM_CLOSE: CLOSE } = contract;
const PKG = path.resolve(process.cwd(), 'core-pkg');
const haveCore = fs.existsSync(path.join(PKG, 'openpixel_wasm.js'));

async function loadCore(): Promise<CorePackage & { initSync(o: { module: Uint8Array }): void }> {
  const pkg = await import(pathToFileURL(path.join(PKG, 'openpixel_wasm.js')).href);
  pkg.initSync({ module: fs.readFileSync(path.join(PKG, 'openpixel_wasm_bg.wasm')) });
  return pkg;
}

const frame = (type: number, payload: Uint8Array) => {
  const f = new Uint8Array(payload.byteLength + 1);
  f[0] = type;
  f.set(payload, 1);
  return f;
};

/** People's ids are UUIDs, as on a server. */
const ids = new Map<string, string>();
const idOf = (who: string) => {
  if (!ids.has(who)) ids.set(who, crypto.randomUUID());
  return ids.get(who)!;
};

interface Sock { events: RoomSocketEvents; peer: contract.Peer; open: boolean }

/** The server's side, kept in one core of its own (the real relay keeps encoded updates instead; the protocol is
    the same). */
class FakeRelay {
  doc: Engine;
  generation = crypto.randomUUID();
  readonly sockets = new Set<Sock>();
  permission: Record<string, contract.RoomPermission> = {};
  /** Updates the relay took in, from whom. */
  readonly received: { user: string; bytes: number }[] = [];
  private next = 1;
  private readonly core: Core;

  constructor(core: Core, seed: (e: Engine) => void) {
    this.core = core;
    this.doc = this.fresh(seed);
  }

  fresh(seed: (e: Engine) => void): Engine {
    const e = this.core.engine();
    seed(e);
    e.share(999_999);
    e.takeUpdates();
    return e;
  }

  /** Starts the room again from new content: everyone is told to join again. */
  restart(seed: (e: Engine) => void): void {
    this.doc = this.fresh(seed);
    this.generation = crypto.randomUUID();
    for (const s of [...this.sockets]) this.drop(s, CLOSE.RESET, 'the file changed: join again');
  }

  drop(s: Sock, code: number, reason: string): void {
    if (!s.open) return;
    s.open = false;
    this.sockets.delete(s);
    for (const o of this.sockets) o.events.message(frame(MSG.PRESENCE, new TextEncoder().encode(JSON.stringify({ who: s.peer, state: null }))));
    setTimeout(() => s.events.close(code, reason), 0);
  }

  /** CloudServices.connect: a socket into this relay. `user` comes from the ticket's URL (fake). */
  connect(url: string, events: RoomSocketEvents): RoomSocket {
    const user = new URL(url).searchParams.get('user') ?? 'someone';
    const s: Sock = { events, open: true, peer: { peer: this.next++, user: idOf(user), name: `Name of ${user}`, color: '#3e63dd', permission: this.permission[user] ?? 'edit' } };
    setTimeout(() => events.open(), 0);
    return {
      send: (data) => {
        if (!s.open) return;
        setTimeout(() => this.receive(s, data), 0);
      },
      close: () => this.drop(s, 1000, 'closed'),
      buffered: 0,
    };
  }

  private receive(s: Sock, data: string | Uint8Array): void {
    if (!s.open) return;
    if (typeof data === 'string') {
      const m = JSON.parse(data);
      if (m.type === 'hello') {
        this.sockets.add(s);
        s.events.message(JSON.stringify({ type: 'welcome', you: s.peer, room: this.generation, revision: 1 }));
        s.events.message(frame(MSG.SYNC1, this.doc.encodeStateVector()));
      }
      return;
    }
    const payload = data.subarray(1);
    if (data[0] === MSG.SYNC1) s.events.message(frame(MSG.SYNC2, this.doc.encodeDiff(payload)));
    else if (data[0] === MSG.SYNC2 || data[0] === MSG.UPDATE) {
      if (s.peer.permission !== 'edit') return;
      this.received.push({ user: s.peer.user, bytes: payload.byteLength });
      this.doc.applyUpdate(payload);
      for (const o of this.sockets) if (o !== s) o.events.message(frame(MSG.UPDATE, payload));
    } else if (data[0] === MSG.PRESENCE) {
      const state = JSON.parse(new TextDecoder().decode(payload));
      for (const o of this.sockets) if (o !== s) o.events.message(frame(MSG.PRESENCE, new TextEncoder().encode(JSON.stringify({ who: s.peer, state }))));
    }
  }
}

interface Seen { notes: string[]; saved: number[]; changes: number }
/** Every room made, so a failed check can't leave one reconnecting forever. */
const made: Room[] = [];

function room(core: Core, relay: FakeRelay, user: string, platform: Platform): { room: Room; engine: Engine; seen: Seen } {
  const engine = core.engine();
  engine.execute('new_sprite', { width: 8, height: 8, name: 'Mine' }, 'sample');
  const seen: Seen = { notes: [], saved: [], changes: 0 };
  const events: RoomEvents = { changed: () => seen.changes++, note: (t) => seen.notes.push(t), saved: (r) => seen.saved.push(r) };
  const cloud = async () => ({
    ticket: async () => ({ ticket: { ticket: 'x'.repeat(40), expiresAt: new Date(Date.now() + 300_000).toISOString(), url: `ws://relay.test/api/rooms?user=${user}`, permission: 'edit', you: { id: crypto.randomUUID(), name: user, color: '#000000' } }, serverName: 'Test' }),
  }) as unknown as CloudHost;
  const p = { ...platform, cloud: { request: async () => { throw new Error('no'); }, tokens: { persistent: false, get: () => null, set() {}, remove() {} }, connect: (url: string, ev: RoomSocketEvents) => relay.connect(url, ev) } } as Platform;
  const r: Room = new Room({ platform: p, cloud, server: 'server-1', doc: crypto.randomUUID(), name: 'Shared sprite', engine, events, retryMs: () => 5 });
  made.push(r);
  // What host/documents does: the tab's own changes go to the room.
  engine.onChange = (tool) => {
    if (tool !== 'remote' && tool !== 'share') r.local();
  };
  return { room: r, engine, seen };
}

const until = async (check: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 5));
  }
};
const pixelAt = (e: Engine, x: number, y: number) => JSON.stringify(e.execute('get_voxel', { at: [x, 7 - y, 0] }, 'person').json);
const same = (a: Engine, b: Engine) => Buffer.from(a.encodeStateVector()).equals(Buffer.from(b.encodeStateVector()));

test('live rooms on the app’s side', { skip: haveCore ? false : 'core-pkg is not built (npm run build:core)' }, async (t) => {
  const platform = memoryPlatform();
  const core = new Core(await loadCore(), platform);
  const seed = (e: Engine) => e.execute('new_sprite', { width: 8, height: 8, name: 'Shared' }, 'sample');
  t.after(() => {
    for (const r of made) r.dispose();
  });

  await t.test('two people: joining makes the file the room’s, and edits go both ways', async () => {
    const relay = new FakeRelay(core, seed);
    const a = room(core, relay, 'ada', platform);
    const b = room(core, relay, 'bo', platform);
    a.room.start();
    b.room.start();
    await until(() => a.room.status === 'live' && b.room.status === 'live');
    assert.equal(a.engine.name, 'Shared', 'the document became the room’s');
    assert.ok(a.engine.isShared);
    a.engine.execute('set_pixels', { pixels: [[1, 2, '#ff0000']] }, 'person');
    await until(() => same(a.engine, b.engine));
    assert.equal(pixelAt(b.engine, 1, 2), pixelAt(a.engine, 1, 2));
    b.engine.execute('set_pixels', { pixels: [[4, 4, '#00ff00']] }, 'person');
    await until(() => same(a.engine, b.engine) && same(a.engine, relay.doc));
    assert.deepEqual(new Set(relay.received.map((r) => r.user)), new Set([idOf('ada'), idOf('bo')]));
    a.room.dispose();
    b.room.dispose();
  });

  await t.test('edits made while offline arrive after the reconnect', async () => {
    const relay = new FakeRelay(core, seed);
    const a = room(core, relay, 'ada', platform);
    const b = room(core, relay, 'bo', platform);
    a.room.start();
    b.room.start();
    await until(() => a.room.status === 'live' && b.room.status === 'live');
    // The relay loses Ada (a network drop); she keeps drawing.
    const sock = [...relay.sockets].find((s) => s.peer.user === idOf('ada'))!;
    relay.drop(sock, 1006, '');
    await until(() => a.room.status !== 'live');
    a.engine.execute('set_pixels', { pixels: [[6, 1, '#0000ff']] }, 'person');
    assert.ok(!same(a.engine, b.engine));
    await until(() => a.room.status === 'live' && same(a.engine, b.engine));
    assert.equal(pixelAt(b.engine, 6, 1), pixelAt(a.engine, 6, 1));
    a.room.dispose();
    b.room.dispose();
  });

  await t.test('a viewer’s edits stay home, and presence reaches the others with the server’s name', async () => {
    const relay = new FakeRelay(core, seed);
    relay.permission.vi = 'view';
    const a = room(core, relay, 'ada', platform);
    const v = room(core, relay, 'vi', platform);
    a.room.start();
    v.room.start();
    await until(() => a.room.status === 'live' && v.room.status === 'live');
    assert.equal(v.room.canEdit, false);
    v.engine.execute('set_pixels', { pixels: [[0, 0, '#ff00ff']] }, 'person');
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(relay.received.length, 0, 'nothing from the viewer was sent');
    v.room.presence({ cursor: [2, 3], sheet: null, layer: null, frame: null, slice: null, tool: 'pen', color: null, selection: null, view: { mode: '2d', zoom: 8, panX: 0, panY: 0 }, viewport: [640, 480], agent: null });
    await until(() => [...a.room.peers.values()].some((p) => p.user === idOf('vi') && p.state?.cursor?.[0] === 2));
    const vi = [...a.room.peers.values()].find((p) => p.user === idOf('vi'))!;
    assert.equal(vi.name, 'Name of vi');
    a.room.agentActive('Claude Code');
    await until(() => [...v.room.peers.values()].some((p) => p.user === idOf('ada') && p.state?.agent === 'Claude Code'));
    v.room.dispose();
    await until(() => a.room.peers.size === 0);
    a.room.dispose();
  });

  await t.test('losing access ends the room: the tab keeps the file and stops sharing', async () => {
    const relay = new FakeRelay(core, seed);
    const a = room(core, relay, 'ada', platform);
    a.room.start();
    await until(() => a.room.status === 'live');
    a.engine.execute('set_pixels', { pixels: [[3, 3, '#123456']] }, 'person');
    const drawn = pixelAt(a.engine, 3, 3);
    relay.drop([...relay.sockets][0]!, CLOSE.ACCESS, 'access to this file changed');
    await until(() => a.room.status === 'closed');
    assert.equal(a.engine.isShared, false);
    assert.match(a.seen.notes.join(' '), /no longer have access/);
    assert.equal(pixelAt(a.engine, 3, 3), drawn, 'the tab keeps what it had');
    assert.notEqual(drawn, pixelAt(a.engine, 0, 0));
  });

  await t.test('a room that started again from a newer revision is joined afresh', async () => {
    const relay = new FakeRelay(core, seed);
    const a = room(core, relay, 'ada', platform);
    a.room.start();
    await until(() => a.room.status === 'live');
    relay.restart((e) => e.execute('new_sprite', { width: 16, height: 16, name: 'Newer' }, 'sample'));
    await until(() => a.room.status === 'live' && a.engine.name === 'Newer');
    assert.deepEqual(a.engine.size.slice(0, 2), [16, 16]);
    a.room.dispose();
  });
});
