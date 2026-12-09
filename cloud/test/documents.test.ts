/* Files in the Cloud end to end: upload and download, conflicts, quota, trash, history, moves, the cleanup worker and
   what uploads are refused. The permission side (who may do what) is in permissions.test.ts. */
import { createHash, randomUUID } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import * as contract from '../src/contract';
import { KEEP_REVISIONS } from '../src/db/repos/documents';
import { inspectFile } from '../src/files/inspect';
import { runCleanup } from '../src/jobs/cleanup';
import { silentLogger } from '../src/log';
import { objectKey } from '../src/storage';
import { canvasFile, modelFile, spriteFile, uploadNew } from './files';
import { type Client, startTestServer, type TestServer, verifiedUser } from './helpers';

let server: TestServer;
let small: TestServer;
let alice: Client;
let bob: Client;

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const asOwner = async <T>(f: (c: pg.Client) => Promise<T>) => {
  const c = new pg.Client({ connectionString: inject('ownerUrl') });
  await c.connect();
  try {
    return await f(c);
  } finally {
    await c.end();
  }
};
const usage = async (c: Client, space = 'me') => contract.SpaceList.parse((await c.get('/api/spaces')).body).spaces.find((s) => s.id === space)!;

beforeAll(async () => {
  server = await startTestServer();
  // 1 MB of space and 1 MB files, for the quota tests.
  small = await startTestServer({ PLAN_STORAGE_MB: '1', MAX_FILE_MB: '1' });
  alice = (await verifiedUser(server, 'Alice')).client;
  bob = (await verifiedUser(server, 'Bob')).client;
});
afterAll(async () => {
  await server.close();
  await small.close();
});

describe('upload and download', () => {
  it('a file goes in and comes back byte for byte, with its kind found by reading it', async () => {
    for (const [bytes, kind] of [[spriteFile(), 'sprite'], [modelFile(), 'model'], [canvasFile(), 'canvas']] as const) {
      const up = await uploadNew(alice, 'me', `A ${kind}`, bytes);
      expect(up.status, JSON.stringify(up.body)).toBe(201);
      const doc = contract.CloudDocument.parse(up.body);
      expect(doc).toMatchObject({ space: 'me', name: `A ${kind}`, kind, revision: 1, size: bytes.byteLength, sha256: sha(bytes), role: 'owner', deletedAt: null });
      const down = await alice.download(`/api/documents/${doc.id}/content`);
      expect(down.status).toBe(200);
      expect(Buffer.from(down.bytes).equals(Buffer.from(bytes))).toBe(true);
      expect(down.headers.get('x-openpixel-revision')).toBe('1');
      expect(down.headers.get('etag')).toBe(`"${sha(bytes)}"`);
      expect(down.headers.get('content-disposition')).toBe('attachment');
      expect(down.headers.get('content-type')).toBe('application/octet-stream');
      // Stored under a key the server made: docs/<id>/<sha-256>.
      expect(await server.storage.get(objectKey(doc.id, sha(bytes)))).not.toBeNull();
    }
    const list = contract.DocumentList.parse((await alice.get('/api/spaces/me/documents')).body);
    expect(list.documents.map((d) => d.kind).sort()).toEqual(['canvas', 'model', 'sprite']);
  });

  it('a save on top of the newest revision is the next revision; a save on an older one is a conflict', async () => {
    const doc = contract.CloudDocument.parse((await uploadNew(alice, 'me', 'Racing')).body);
    const one = spriteFile({ name: 'one' });
    const ok = await alice.upload('PUT', `/api/documents/${doc.id}/content?base=1`, one);
    expect(ok.status).toBe(200);
    expect(ok.body.revision).toBe(2);
    // Someone else saved revision 2 meanwhile: this save was made on revision 1.
    const stale = await alice.upload('PUT', `/api/documents/${doc.id}/content?base=1`, spriteFile({ name: 'two' }));
    expect(stale.status).toBe(409);
    const conflict = contract.Conflict.parse(stale.body);
    expect(conflict.document.revision).toBe(2);
    expect(Buffer.from((await alice.download(`/api/documents/${doc.id}/content`)).bytes).equals(Buffer.from(one))).toBe(true);
    // Two saves on the same base at once: exactly one wins.
    const both = await Promise.all([1, 2].map((n) => alice.upload('PUT', `/api/documents/${doc.id}/content?base=2`, spriteFile({ name: `race ${n}` }))));
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await alice.upload('PUT', `/api/documents/${doc.id}/content`, spriteFile())).status).toBe(400); // no base
  });

  it('only OpenPixel files are taken', async () => {
    const bad: [string, Uint8Array | string][] = [
      ['not json', 'hello'],
      ['json of something else', JSON.stringify({ format: 'photoshop' })],
      ['a newer version', JSON.stringify({ format: 'openpixel', version: 3, size: [1, 1, 1] })],
      ['too big a side', JSON.stringify({ format: 'openpixel', version: 1, size: [257, 1, 1] })],
      ['a png', new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
      ['a cel that unpacks to more than its grid', JSON.stringify({ format: 'openpixel', version: 1, size: [2, 2, 1], cels: [{ layer: 0, frame: 0, data: deflateRawSync(Buffer.alloc(10_000_000)).toString('base64') }] })],
      ['a cel too short', JSON.stringify({ format: 'openpixel', version: 1, size: [2, 2, 1], cels: [{ layer: 0, frame: 0, data: deflateRawSync(Buffer.alloc(3)).toString('base64') }] })],
      ['a 3D sheet in a canvas', JSON.stringify({ format: 'openpixel', version: 2, kind: 'canvas', sheets: [{ size: [2, 2, 2] }] })],
      ['too many layers × frames', JSON.stringify({ format: 'openpixel', version: 1, size: [256, 256, 256], layers: Array(20).fill({}) })],
    ];
    for (const [why, content] of bad) {
      const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content;
      const r = await alice.upload('POST', '/api/spaces/me/documents?name=Bad', bytes);
      expect(r.status, why).toBe(422);
      contract.ErrorBody.parse(r.body);
    }
    expect((await alice.upload('POST', '/api/spaces/me/documents?name=Bad', spriteFile(), 'text/plain')).status).toBe(415);
    expect((await alice.upload('POST', '/api/spaces/me/documents?name=Bad', new Uint8Array())).status).toBe(400);
    for (const name of ['', 'a/b', 'back\\slash', 'x'.repeat(201), 'tab\there']) {
      expect((await alice.upload('POST', `/api/spaces/me/documents?name=${encodeURIComponent(name)}`, spriteFile())).status, name).toBe(400);
    }
    expect((await alice.upload('POST', '/api/spaces/me/documents?name=X&extra=1', spriteFile())).status).toBe(400);
  });

  it('inspectFile follows the core: a file with no layers or cels is one empty layer', () => {
    expect(inspectFile(new TextEncoder().encode('﻿{"format":"openpixel","size":[3,3,1]}'))).toBe('sprite');
  });
});

describe('space and size limits', () => {
  it('a file over MAX_FILE_MB is refused before it is read', async () => {
    const c = (await verifiedUser(small, 'Big')).client;
    // The server answers 413 and closes the connection as soon as it sees the length; a client still sending may
    // only see the connection close. Either way nothing is stored, and the next request works.
    const status = await uploadNew(c, 'me', 'Huge', spriteFile({ w: 256, h: 256, frames: 12, noise: true })).then((r) => r.status, () => 'closed');
    expect([413, 'closed']).toContain(status);
    expect((await usage(c)).usedBytes).toBe(0);
  });

  it('uploads stop at the space limit, also when they run at the same time', async () => {
    const c = (await verifiedUser(small, 'Quota')).client;
    // ~370 KB each: two fit in 1 MB, the third doesn't.
    const file = () => spriteFile({ w: 256, h: 256, frames: 4, noise: true });
    const results = await Promise.all([1, 2, 3, 4].map((n) => uploadNew(c, 'me', `Q${n}`, file())));
    expect(results.filter((r) => r.status === 201)).toHaveLength(2);
    for (const r of results.filter((x) => x.status !== 201)) {
      expect(r.status).toBe(507);
      contract.ErrorBody.parse(r.body);
    }
    const u = await usage(c);
    expect(u.limitBytes).toBe(1024 * 1024);
    expect(u.usedBytes).toBe(results.filter((r) => r.status === 201).reduce((n, r) => n + r.body.size, 0));
    expect(u.usedBytes).toBeLessThanOrEqual(u.limitBytes);
    // Deleting gives the space back.
    const one = results.find((r) => r.status === 201)!.body.id;
    await c.post(`/api/documents/${one}/trash`);
    expect((await c.request('DELETE', `/api/documents/${one}`)).status).toBe(204);
    expect((await usage(c)).usedBytes).toBeLessThan(u.usedBytes);
    expect((await uploadNew(c, 'me', 'Fits again', file())).status).toBe(201);
  });
});

describe('trash, history and copies', () => {
  it('trash hides a file, restore brings it back, delete is only from the trash', async () => {
    const doc = contract.CloudDocument.parse((await uploadNew(alice, 'me', 'Binned')).body);
    expect((await alice.request('DELETE', `/api/documents/${doc.id}`)).status).toBe(409);
    const t = contract.CloudDocument.parse((await alice.post(`/api/documents/${doc.id}/trash`)).body);
    expect(t.deletedAt).not.toBeNull();
    const ids = (path: string) => alice.get(path).then((r) => contract.DocumentList.parse(r.body).documents.map((d) => d.id));
    expect(await ids('/api/spaces/me/documents')).not.toContain(doc.id);
    expect(await ids('/api/spaces/me/trash')).toContain(doc.id);
    // A file in the trash can't be saved to.
    expect((await alice.upload('PUT', `/api/documents/${doc.id}/content?base=1`, spriteFile())).status).toBe(409);
    expect(contract.CloudDocument.parse((await alice.post(`/api/documents/${doc.id}/restore`)).body).deletedAt).toBeNull();
    expect(await ids('/api/spaces/me/documents')).toContain(doc.id);
  });

  it('history keeps the newest revisions and every named version; an old revision can be brought back', async () => {
    const files = Array.from({ length: KEEP_REVISIONS + 5 }, (_, i) => spriteFile({ name: `rev ${i + 1}` }));
    const doc = contract.CloudDocument.parse((await uploadNew(alice, 'me', 'Long history', files[0])).body);
    // Name revision 1 before it would be pruned.
    expect((await alice.post(`/api/documents/${doc.id}/versions`, { revision: 1, name: 'First draft' })).status).toBe(200);
    for (let i = 1; i < files.length; i += 1) {
      const r = await alice.upload('PUT', `/api/documents/${doc.id}/content?base=${i}`, files[i]!);
      expect(r.status).toBe(200);
    }
    const revs = contract.RevisionList.parse((await alice.get(`/api/documents/${doc.id}/revisions`)).body).revisions;
    expect(revs[0]!.number).toBe(files.length);
    expect(revs.find((r) => r.number === 1)?.version).toBe('First draft');
    expect(revs.find((r) => r.number === 2)).toBeUndefined();
    expect(revs.filter((r) => r.version === null)).toHaveLength(KEEP_REVISIONS);
    expect(revs[0]!.author).toBe('Alice');
    // Old content, and bringing it back as the newest revision.
    const first = await alice.download(`/api/documents/${doc.id}/revisions/1/content`);
    expect(Buffer.from(first.bytes).equals(Buffer.from(files[0]!))).toBe(true);
    expect((await alice.download(`/api/documents/${doc.id}/revisions/2/content`)).status).toBe(404);
    const back = await alice.post(`/api/documents/${doc.id}/revisions/1/restore`, { base: files.length });
    expect(back.status).toBe(200);
    expect(back.body.revision).toBe(files.length + 1);
    expect(back.body.sha256).toBe(sha(files[0]!));
    // Pruned objects are queued for the cleanup worker.
    const queued = await asOwner((c) => c.query('select count(*)::int as n from storage_garbage where document_id = $1', [doc.id]));
    expect(queued.rows[0].n).toBeGreaterThan(0);
  });

  it('rename, duplicate and move between spaces (usage follows the file)', async () => {
    const { client: carol } = await verifiedUser(server, 'Carol');
    const team = (await carol.post('/api/teams', { name: 'Carol & co' })).body.id as string;
    const doc = contract.CloudDocument.parse((await uploadNew(carol, 'me', 'Mover')).body);
    const renamed = await carol.request('PATCH', `/api/documents/${doc.id}`, { name: 'Moved file' });
    expect(renamed.body.name).toBe('Moved file');
    const copy = contract.CloudDocument.parse((await carol.post(`/api/documents/${doc.id}/duplicate`, { space: team })).body);
    expect(copy).toMatchObject({ space: team, name: 'Moved file copy', revision: 1, sha256: doc.sha256, role: 'admin' });
    const before = await usage(carol);
    const moved = contract.CloudDocument.parse((await carol.post(`/api/documents/${doc.id}/move`, { space: team })).body);
    expect(moved.space).toBe(team);
    expect((await usage(carol)).usedBytes).toBe(before.usedBytes - doc.size);
    expect((await usage(carol, team)).usedBytes).toBe(doc.size * 2);
    // Not into a space that isn't yours.
    const bobTeam = (await bob.post('/api/teams', { name: "Bob's" })).body.id as string;
    expect((await carol.post(`/api/documents/${doc.id}/move`, { space: bobTeam })).status).toBe(404);
    expect((await carol.post(`/api/documents/${doc.id}/duplicate`, { space: bobTeam })).status).toBe(404);
  });
});

describe('the cleanup worker', () => {
  it('deletes what has been in the trash too long, and their stored objects, once', async () => {
    const { client: dan } = await verifiedUser(server, 'Dan');
    const old = contract.CloudDocument.parse((await uploadNew(dan, 'me', 'Old')).body);
    const recent = contract.CloudDocument.parse((await uploadNew(dan, 'me', 'Recent')).body);
    await dan.post(`/api/documents/${old.id}/trash`);
    await dan.post(`/api/documents/${recent.id}/trash`);
    await asOwner((c) => c.query("update document set deleted_at = now() - interval '31 days' where id = $1", [old.id]));
    const used = (await usage(dan)).usedBytes;
    const key = objectKey(old.id, old.sha256);
    expect(await server.storage.get(key)).not.toBeNull();

    const opts = { db: server.db, storage: server.storage, log: silentLogger, trashDays: 30 };
    const [a, b] = await Promise.all([runCleanup(opts), runCleanup(opts)]);
    // One instance ran; the other found the lock taken.
    expect([a.ran, b.ran].sort()).toEqual([false, true]);
    const report = a.ran ? a : b;
    expect(report.purged).toBeGreaterThanOrEqual(1);
    expect(await server.storage.get(key)).toBeNull();
    expect((await dan.get(`/api/documents/${old.id}`)).status).toBe(404);
    expect((await dan.get(`/api/documents/${recent.id}`)).status).toBe(200);
    expect((await usage(dan)).usedBytes).toBe(used - old.size);
    const audit = await asOwner((c) => c.query("select action from audit_event where document_id = $1 order by id", [old.id]));
    expect(audit.rows.map((r) => r.action)).toEqual(['doc.created', 'doc.trashed', 'doc.purged']);
  });

  it('never deletes an object a revision still uses', async () => {
    const { client: eve } = await verifiedUser(server, 'Eve');
    const doc = contract.CloudDocument.parse((await uploadNew(eve, 'me', 'Kept')).body);
    const key = objectKey(doc.id, doc.sha256);
    await asOwner((c) => c.query('insert into storage_garbage (key, document_id) values ($1, $2)', [key, doc.id]));
    await runCleanup({ db: server.db, storage: server.storage, log: silentLogger, trashDays: 30 });
    expect(await server.storage.get(key)).not.toBeNull();
    const left = await asOwner((c) => c.query('select count(*)::int as n from storage_garbage where key = $1', [key]));
    expect(left.rows[0].n).toBe(0);
  });
});

describe('row-level security (the second wall)', () => {
  const asApp = async <T>(f: (c: pg.Client) => Promise<T>) => {
    const c = new pg.Client({ connectionString: inject('databaseUrl') });
    await c.connect();
    try {
      return await f(c);
    } finally {
      await c.end();
    }
  };

  it('with no actor set the app sees no files; with one it sees only theirs', async () => {
    const { client: fay, id: fayId } = await verifiedUser(server, 'Fay');
    await uploadNew(fay, 'me', 'Fay only');
    const { id: gusId } = await verifiedUser(server, 'Gus');
    await asApp(async (c) => {
      for (const t of ['document', 'revision', 'version', 'storage_usage', 'audit_event']) {
        expect((await c.query(`select count(*)::int as n from ${t}`)).rows[0].n, t).toBe(0);
      }
      await c.query('begin');
      await c.query("select set_config('app.actor_id', $1, true)", [fayId]);
      expect((await c.query('select count(*)::int as n from document')).rows[0].n).toBe(1);
      expect((await c.query('select count(*)::int as n from revision')).rows[0].n).toBe(1);
      await c.query('commit');
      await c.query('begin');
      await c.query("select set_config('app.actor_id', $1, true)", [gusId]);
      expect((await c.query('select count(*)::int as n from document')).rows[0].n).toBe(0);
      // Nor can Gus put a file into Fay's space, or write an audit entry in her name.
      await expect(c.query("insert into document (owner_id, name, kind) values ($1, 'x', 'sprite')", [fayId])).rejects.toThrow(/row-level security/);
      await c.query('rollback');
      await c.query('begin');
      await c.query("select set_config('app.actor_id', $1, true)", [gusId]);
      await expect(c.query("insert into audit_event (actor_id, action) values ($1, 'forged')", [fayId])).rejects.toThrow(/row-level security/);
      await c.query('rollback');
    });
  });

  it('the audit log is append-only for the app', async () => {
    await asApp(async (c) => {
      await expect(c.query("update audit_event set action = 'x'")).rejects.toThrow(/permission denied/);
      await expect(c.query('delete from audit_event')).rejects.toThrow(/permission denied/);
    });
  });

  it('every file table forces row-level security', async () => {
    const r = await asOwner((c) =>
      c.query("select relname, relrowsecurity, relforcerowsecurity from pg_class where relname = any($1) order by relname", [['audit_event', 'document', 'revision', 'storage_usage', 'version']]),
    );
    expect(r.rows).toHaveLength(5);
    for (const row of r.rows) expect([row.relname, row.relrowsecurity, row.relforcerowsecurity]).toEqual([row.relname, true, true]);
  });

  it('a random document id is just not there', async () => {
    expect((await alice.get(`/api/documents/${randomUUID()}`)).status).toBe(404);
  });
});
