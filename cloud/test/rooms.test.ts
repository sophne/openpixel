/* Live rooms end to end: tickets, the relay (src/collab/relay.ts) and the saver, with real OpenPixel cores as clients.
   The security cases from the plan are here: viewers' updates are never stored or passed on, nobody can write or
   appear as someone else, revoking access closes sockets within a second, and malformed frames only close the
   socket that sent them. */
import { randomBytes } from 'node:crypto';
import { and, count, eq } from 'drizzle-orm';
import WebSocket from 'ws';
import * as Y from 'yjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Tickets } from '../src/collab/tickets';
import * as contract from '../src/contract';
import { asActor } from '../src/db/repos/documents';
import * as teams from '../src/db/repos/teams';
import { roomUpdate } from '../src/db/schema/app';
import { member } from '../src/db/schema/auth';
import { spriteFile, uploadNew } from './files';
import { type Client, startTestServer, verifiedUser, type TestServer } from './helpers';
import { presence, RoomClient } from './room-client';

const { ROOM_MESSAGE: MSG, ROOM_CLOSE: CLOSE } = contract;

let server: TestServer;
const people = {} as Record<'admin' | 'editor' | 'viewer' | 'outsider', { client: Client; id: string; name: string }>;
let team: string;
const open: RoomClient[] = [];

const newDoc = async (name = 'Room doc') => {
  const r = await uploadNew(people.admin.client, team, name, spriteFile({ w: 16, h: 16, name }));
  if (r.status !== 201) throw new Error(`upload: ${r.status}`);
  return r.body.id as string;
};
const join = async (who: keyof typeof people, doc: string, engine = false) => {
  const c = await RoomClient.join(people[who].client, doc, { engine });
  open.push(c);
  return c;
};
/** How many updates the room of `doc` has stored (read as its owner: row-level security hides rooms from no one). */
const stored = async (doc: string) =>
  asActor(server.db, people.admin.id, async (tx) => (await tx.select({ n: count() }).from(roomUpdate).where(eq(roomUpdate.documentId, doc)))[0]!.n);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const pixel = (x: number, y: number, color: string) => ({ pixels: [[x, y, color]] });

beforeAll(async () => {
  server = await startTestServer({}, { timing: { saveIdleMs: 300, saveMaxMs: 2000, unloadMs: 500, compactEvery: 5 } });
  for (const who of ['admin', 'editor', 'viewer', 'outsider'] as const) {
    const name = `Room ${who}`;
    const u = await verifiedUser(server, name);
    people[who] = { client: u.client, id: u.id, name };
  }
  team = (await teams.create(server.db, people.admin.id, 'Room team')).id;
  const now = new Date();
  await server.db.insert(member).values([
    { organizationId: team, userId: people.editor.id, role: 'editor', createdAt: now },
    { organizationId: team, userId: people.viewer.id, role: 'viewer', createdAt: now },
  ]);
}, 30_000);
afterAll(async () => {
  for (const c of open) c.close();
  await server.close();
});

describe('tickets', () => {
  it('members get one, with their permission, name and colour; others get 404', async () => {
    const doc = await newDoc();
    const t = contract.Ticket.parse((await people.editor.client.post(`/api/documents/${doc}/ticket`)).body);
    expect(t.permission).toBe('edit');
    expect(t.you).toMatchObject({ id: people.editor.id, name: people.editor.name });
    expect(t.url).toBe(server.url.replace('http:', 'ws:') + '/api/rooms');
    expect(contract.Ticket.parse((await people.viewer.client.post(`/api/documents/${doc}/ticket`)).body).permission).toBe('view');
    expect((await people.outsider.client.post(`/api/documents/${doc}/ticket`)).status).toBe(404);
  });

  it('a ticket is signed: changing any part of it makes it worthless', () => {
    const tickets = new Tickets(server.config.authSecret);
    const good = tickets.sign({ doc: crypto.randomUUID(), epoch: 0, perm: 'view', user: crypto.randomUUID(), name: 'A', color: '#000000', exp: Date.now() + 1000 });
    expect(tickets.read(good)).not.toBeNull();
    const [body, mac] = good.split('.') as [string, string];
    const p = JSON.parse(Buffer.from(body, 'base64url').toString());
    const forged = Buffer.from(JSON.stringify({ ...p, perm: 'edit' })).toString('base64url');
    expect(tickets.read(`${forged}.${mac}`)).toBeNull();
    expect(new Tickets('another secret that is long enough to be one').read(good)).toBeNull();
    expect(tickets.read('garbage')).toBeNull();
  });
});

describe('the relay', () => {
  it('passes one person’s edits to another, stores them, and saves them as a revision', async () => {
    const doc = await newDoc();
    const a = await join('admin', doc, true);
    const b = await join('editor', doc, true);
    expect(a.welcome.you.name).toBe(people.admin.name);
    expect(a.welcome.revision).toBe(1);
    const sent = a.edit('set_pixels', pixel(3, 4, '#ff0000'));
    expect(sent.length).toBeGreaterThan(0);
    await b.until(() => b.updates.length >= sent.length);
    expect(Buffer.from(b.engine.encodeStateVector())).toEqual(Buffer.from(a.engine.encodeStateVector()));
    expect(await stored(doc)).toBeGreaterThan(0);
    // The saver turns the room into revision 2 shortly after the edits settle.
    await a.until(() => a.controls.some((m) => m.type === 'saved'), 10_000);
    const meta = (await people.admin.client.get(`/api/documents/${doc}`)).body;
    expect(meta.revision).toBe(2);
    const revs = (await people.admin.client.get(`/api/documents/${doc}/revisions`)).body.revisions;
    expect(revs[0].author).toBe(people.admin.name);
    // A newcomer gets everything in one SYNC2.
    const c = await join('viewer', doc, true);
    expect(Buffer.from(c.engine.encodeStateVector())).toEqual(Buffer.from(a.engine.encodeStateVector()));
  }, 20_000);

  it('never stores or passes on a viewer’s edits', async () => {
    const doc = await newDoc();
    const editor = await join('editor', doc, true);
    const viewer = await join('viewer', doc, true);
    expect(viewer.welcome.you.permission).toBe('view');
    const before = await stored(doc);
    viewer.edit('set_pixels', pixel(1, 1, '#00ff00'));
    // Something from the editor after it proves the viewer's frame was handled (and dropped) first.
    await sleep(200);
    editor.presenceOf(presence({ cursor: [1, 1] }));
    await viewer.until(() => viewer.presence.some((p) => p.who.user === people.editor.id && p.state?.cursor !== null));
    expect(editor.updates).toHaveLength(0);
    expect(await stored(doc)).toBe(before);
    expect(viewer.closed).toBeNull();
  });

  it('closes a socket that sends an update in someone else’s name', async () => {
    const doc = await newDoc();
    const a = await join('admin', doc, true);
    const b = await join('editor', doc, true);
    const ups = a.edit('set_pixels', pixel(2, 2, '#0000ff'));
    await b.until(() => b.updates.length >= ups.length);
    // The editor replays the admin's update as their own: the client ids in it belong to the admin.
    const forged = Y.mergeUpdatesV2(ups);
    const later = a.engine;
    later.execute('set_pixels', JSON.stringify(pixel(5, 5, '#0000ff')), 'test');
    const next: Uint8Array[] = later.takeUpdates();
    b.send(MSG.UPDATE, next[0]!);
    await b.until(() => b.closed !== null);
    expect(b.closed!.code).toBe(CLOSE.MALFORMED);
    expect(forged.byteLength).toBeGreaterThan(0);
  });

  it('stamps presence with the ticket’s name and colour, and refuses presence that claims to be someone', async () => {
    const doc = await newDoc();
    const a = await join('admin', doc);
    const b = await join('editor', doc);
    a.presenceOf(presence({ cursor: [3, 3], tool: 'pen', view: { mode: '2d', zoom: 4, panX: 0, panY: 0 }, viewport: [800, 600] }));
    await b.until(() => b.presence.some((p) => p.who.user === people.admin.id && p.state?.cursor?.[0] === 3));
    const seen = b.presence.findLast((p) => p.who.user === people.admin.id)!;
    expect(seen.who.name).toBe(people.admin.name);
    expect(seen.who.color).toMatch(/^#[0-9a-f]{6}$/);
    // Presence is strict: a "who" (or any field the contract doesn't have) closes the socket.
    a.presenceOf({ ...presence(), who: { name: 'Someone else' } });
    await a.until(() => a.closed !== null);
    expect(a.closed!.code).toBe(CLOSE.MALFORMED);
    // The others are told the person left.
    await b.until(() => b.presence.some((p) => p.who.user === people.admin.id && p.state === null));
  });

  it('closes every socket within a second when the file moves to the trash', async () => {
    const doc = await newDoc();
    const a = await join('editor', doc);
    const b = await join('viewer', doc);
    const t0 = Date.now();
    expect((await people.admin.client.post(`/api/documents/${doc}/trash`)).status).toBe(200);
    await a.until(() => a.closed !== null && b.closed !== null, 1000);
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(a.closed!.code).toBe(CLOSE.ACCESS);
    expect(b.closed!.code).toBe(CLOSE.ACCESS);
    // The old ticket no longer opens the room (its epoch is gone), and no new one is given out.
    const again = new RoomClient(a.ticket!.url);
    await again.opened();
    again.hello(a.ticket!.ticket);
    await again.until(() => again.closed !== null);
    expect(again.closed!.code).toBe(CLOSE.ACCESS);
    expect((await people.editor.client.post(`/api/documents/${doc}/ticket`)).status).toBe(409);
  });

  it('starts a quiet room again when the file is replaced another way', async () => {
    const doc = await newDoc();
    const a = await join('admin', doc);
    const r = await people.admin.client.upload('PUT', `/api/documents/${doc}/content?base=1`, spriteFile({ w: 8, h: 8, name: 'Replaced' }));
    expect(r.status).toBe(200);
    await a.until(() => a.closed !== null);
    expect(a.closed!.code).toBe(CLOSE.RESET);
    const b = await join('admin', doc);
    expect(b.welcome.revision).toBe(2);
    expect(b.welcome.room).not.toBe(a.welcome.room);
  });
});

describe('what the relay refuses', () => {
  it('answers 403 to a page from another site', async () => {
    const c = new RoomClient(server.url.replace('http:', 'ws:') + '/api/rooms', 'https://evil.example');
    await expect(c.opened()).rejects.toThrow(/403/);
  });

  it('closes a socket that sends no ticket, a forged one, or binary before hello', async () => {
    const url = server.url.replace('http:', 'ws:') + '/api/rooms';
    const forged = new RoomClient(url);
    await forged.opened();
    forged.hello(`${randomBytes(30).toString('base64url')}.${randomBytes(32).toString('base64url')}`);
    await forged.until(() => forged.closed !== null);
    expect(forged.closed!.code).toBe(CLOSE.TICKET);
    const early = new RoomClient(url);
    await early.opened();
    early.send(MSG.UPDATE, new Uint8Array([1, 2, 3]));
    await early.until(() => early.closed !== null);
    expect(early.closed!.code).toBe(CLOSE.TICKET);
  });

  it('closes a socket that says nothing within 5 seconds', async () => {
    const quiet = new RoomClient(server.url.replace('http:', 'ws:') + '/api/rooms');
    await quiet.opened();
    await quiet.until(() => quiet.closed !== null, 6000);
    expect(quiet.closed!.code).toBe(CLOSE.TICKET);
  }, 8000);

  it('refuses a frame over 256 KiB', async () => {
    const doc = await newDoc();
    const a = await join('admin', doc);
    a.send(MSG.UPDATE, new Uint8Array(contract.ROOM_LIMITS.frameBytes + 10));
    await a.until(() => a.closed !== null);
    expect(a.closed!.code).toBe(1009);
  });

  it('survives random frames: each bad one closes only its own socket, nothing is stored', async () => {
    const doc = await newDoc();
    const witness = await join('editor', doc, true);
    const before = await stored(doc);
    let seed = 1234;
    const rand = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    for (let i = 0; i < 40; i++) {
      const c = await join('admin', doc);
      const len = Math.floor(rand() * 200);
      const junk = new Uint8Array(len + 1);
      for (let j = 0; j < junk.length; j++) junk[j] = Math.floor(rand() * 256);
      junk[0] = [MSG.SYNC1, MSG.SYNC2, MSG.UPDATE, MSG.PRESENCE, 7, 255][i % 6]!;
      c.sendRaw(i % 7 === 6 ? junk.toString() : junk);
      // Either the socket is closed as malformed, or the frame did nothing.
      await Promise.race([c.until(() => c.closed !== null), sleep(300)]);
      if (c.closed) expect([CLOSE.MALFORMED, CLOSE.TOO_LARGE]).toContain(c.closed.code);
      c.close();
    }
    expect(await stored(doc)).toBe(before);
    expect(witness.closed).toBeNull();
    // The room still works.
    const ok = await join('admin', doc, true);
    const ups = ok.edit('set_pixels', pixel(0, 0, '#123456'));
    await witness.until(() => witness.updates.length >= ups.length);
  }, 30_000);
});

describe('the database side', () => {
  it('a viewer cannot write room updates even straight to the database (row-level security)', async () => {
    const doc = await newDoc();
    await join('admin', doc);
    await expect(
      asActor(server.db, people.viewer.id, (tx) => tx.insert(roomUpdate).values({ documentId: doc, generation: crypto.randomUUID(), data: new Uint8Array([0]), authorId: people.viewer.id })),
    ).rejects.toThrow();
    await expect(
      asActor(server.db, people.editor.id, (tx) => tx.insert(roomUpdate).values({ documentId: doc, generation: crypto.randomUUID(), data: new Uint8Array([0]), authorId: people.admin.id })),
    ).rejects.toThrow();
    const n = await asActor(server.db, people.admin.id, (tx) => tx.select({ n: count() }).from(roomUpdate).where(and(eq(roomUpdate.documentId, doc), eq(roomUpdate.authorId, people.viewer.id))));
    expect(n[0]!.n).toBe(0);
  });
});

// Keep the ws import used (the RoomClient builds on it).
void WebSocket;
