/* The permission matrix: every actor × every route, and every actor × every action of can(), each generated from one
   table. A route or action without a row fails here, so nothing reaches main unchecked. Team A's ids used by people
   outside team A answer 404, exactly like ids that don't exist (no IDOR, no existence leak). Every answer is checked
   against the strict response schema, so no field slips out. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ACTIONS, type Action, can, type Resource, SPACE_ROLES, type SpaceRole, TEAM_ROLES, type TeamRole } from '../src/access';
import { API_ROUTES } from '../src/app';
import * as contract from '../src/contract';
import * as teams from '../src/db/repos/teams';
import { member } from '../src/db/schema/auth';
import { spriteFile, uploadNew } from './files';
import { type Client, startTestServer, verifiedUser, type TestServer } from './helpers';
import { Client as AnonClient } from './helpers';

type Who = 'anonymous' | 'outsider' | 'otherTeam' | TeamRole;
const WHO: Who[] = ['anonymous', 'outsider', 'otherTeam', 'admin', 'editor', 'viewer'];

const members = (ok: number) => ({ anonymous: 401, outsider: 404, otherTeam: 404, admin: ok, editor: ok, viewer: ok });
const writers = (ok: number) => ({ anonymous: 401, outsider: 404, otherTeam: 404, admin: ok, editor: ok, viewer: 404 });
const admins = (ok: number) => ({ anonymous: 401, outsider: 404, otherTeam: 404, admin: ok, editor: 404, viewer: 404 });

/** What each kind of person gets from each route, on team A (and team A's document). `fresh` makes a new document
    for the call (routes that change it), `trashed` one in the trash; `raw` sends a file instead of JSON. */
const ROUTES: Record<string, { expect: Record<Who, number>; body?: unknown; raw?: boolean; query?: string; fresh?: 'doc' | 'trashed'; schema?: { parse(v: unknown): unknown } }> = {
  'GET /api/me': { expect: { anonymous: 401, outsider: 200, otherTeam: 200, admin: 200, editor: 200, viewer: 200 }, schema: contract.Me },
  'GET /api/teams': { expect: { anonymous: 401, outsider: 200, otherTeam: 200, admin: 200, editor: 200, viewer: 200 }, schema: contract.TeamList },
  'POST /api/teams': { expect: { anonymous: 401, outsider: 201, otherTeam: 201, admin: 201, editor: 201, viewer: 201 }, body: { name: 'Made in the matrix' }, schema: contract.Team },
  'GET /api/teams/:teamId': { expect: { anonymous: 401, outsider: 404, otherTeam: 404, admin: 200, editor: 200, viewer: 200 }, schema: contract.Team },
  'GET /api/teams/:teamId/members': { expect: { anonymous: 401, outsider: 404, otherTeam: 404, admin: 200, editor: 200, viewer: 200 }, schema: contract.MemberList },
  'GET /api/spaces': { expect: { anonymous: 401, outsider: 200, otherTeam: 200, admin: 200, editor: 200, viewer: 200 }, schema: contract.SpaceList },
  'GET /api/spaces/:spaceId/documents': { expect: members(200), schema: contract.DocumentList },
  'GET /api/spaces/:spaceId/trash': { expect: members(200), schema: contract.DocumentList },
  'POST /api/spaces/:spaceId/documents': { expect: writers(201), raw: true, query: '?name=Matrix', schema: contract.CloudDocument },
  'GET /api/documents/:docId': { expect: members(200), schema: contract.CloudDocument },
  'GET /api/documents/:docId/content': { expect: members(200) },
  'PUT /api/documents/:docId/content': { expect: writers(200), raw: true, query: '?base=1', fresh: 'doc', schema: contract.CloudDocument },
  'PATCH /api/documents/:docId': { expect: writers(200), body: { name: 'Renamed' }, fresh: 'doc', schema: contract.CloudDocument },
  'POST /api/documents/:docId/move': { expect: writers(200), body: { space: 'me' }, fresh: 'doc', schema: contract.CloudDocument },
  'POST /api/documents/:docId/duplicate': { expect: writers(201), body: {}, schema: contract.CloudDocument },
  'POST /api/documents/:docId/trash': { expect: writers(200), fresh: 'doc', schema: contract.CloudDocument },
  'POST /api/documents/:docId/restore': { expect: writers(200), fresh: 'trashed', schema: contract.CloudDocument },
  'DELETE /api/documents/:docId': { expect: admins(204), fresh: 'trashed' },
  'GET /api/documents/:docId/revisions': { expect: members(200), schema: contract.RevisionList },
  'GET /api/documents/:docId/revisions/:number/content': { expect: members(200) },
  'POST /api/documents/:docId/revisions/:number/restore': { expect: writers(200), body: { base: 1 }, fresh: 'doc', schema: contract.CloudDocument },
  'POST /api/documents/:docId/versions': { expect: writers(200), body: { revision: 1, name: 'Named' }, fresh: 'doc', schema: contract.RevisionList },
  'POST /api/documents/:docId/ticket': { expect: members(200), schema: contract.Ticket },
};

/** What can() allows each team role for each action (non-team actions: any signed-in person). */
const ACTION_ROWS: Record<Action, readonly SpaceRole[] | 'self' | 'server'> = {
  'server.discover': 'server',
  'account.read': 'self',
  'team.create': 'self',
  'team.list': 'self',
  'team.read': ['admin', 'editor', 'viewer'],
  'team.update': ['admin'],
  'team.delete': ['admin'],
  'member.list': ['admin', 'editor', 'viewer'],
  'member.invite': ['admin'],
  'member.remove': ['admin'],
  'member.setRole': ['admin'],
  'space.list': 'self',
  'doc.list': ['owner', 'admin', 'editor', 'viewer'],
  'doc.create': ['owner', 'admin', 'editor'],
  'doc.read': ['owner', 'admin', 'editor', 'viewer'],
  'doc.write': ['owner', 'admin', 'editor'],
  'doc.rename': ['owner', 'admin', 'editor'],
  'doc.move': ['owner', 'admin', 'editor'],
  'doc.trash': ['owner', 'admin', 'editor'],
  'doc.restore': ['owner', 'admin', 'editor'],
  'doc.purge': ['owner', 'admin'],
  'version.list': ['owner', 'admin', 'editor', 'viewer'],
  'version.create': ['owner', 'admin', 'editor'],
  'room.join': ['owner', 'admin', 'editor', 'viewer'],
};
const DOC_ON_SPACE = new Set<Action>(['doc.list', 'doc.create']);

let server: TestServer;
const people = {} as Record<Exclude<Who, 'anonymous'>, Client>;
let teamA: string;
let teamB: string;
let docA: string;
let docB: string;

/** A new document of team A (made by its admin), optionally in the trash. */
async function newDoc(trashed = false): Promise<string> {
  const r = await uploadNew(people.admin, teamA, 'Matrix doc');
  if (r.status !== 201) throw new Error(`upload failed: ${r.status} ${JSON.stringify(r.body)}`);
  if (trashed) await people.admin.post(`/api/documents/${r.body.id}/trash`);
  return r.body.id as string;
}

beforeAll(async () => {
  server = await startTestServer();
  for (const who of ['outsider', 'otherTeam', 'admin', 'editor', 'viewer'] as const) people[who] = (await verifiedUser(server, `Matrix ${who}`)).client;
  const ids = {} as Record<string, string>;
  for (const [who, c] of Object.entries(people)) ids[who] = (await c.get('/api/me')).body.id;
  teamA = (await teams.create(server.db, ids.admin!, 'Team A')).id;
  teamB = (await teams.create(server.db, ids.otherTeam!, 'Team B')).id;
  const now = new Date();
  await server.db.insert(member).values([
    { organizationId: teamA, userId: ids.editor!, role: 'editor', createdAt: now },
    { organizationId: teamA, userId: ids.viewer!, role: 'viewer', createdAt: now },
  ]);
  docA = await newDoc();
  docB = (await uploadNew(people.otherTeam, teamB, 'Team B doc')).body.id;
});
afterAll(() => server.close());

const call = (who: Who, method: string, path: string, body?: unknown, raw?: boolean) => {
  const c = who === 'anonymous' ? new AnonClient(server) : people[who];
  if (raw) return c.request(method, path, undefined, { 'content-type': 'application/octet-stream' }, spriteFile({ name: 'Matrix' }));
  return c.request(method, path, method === 'GET' || method === 'DELETE' ? undefined : (body ?? {}));
};
const fill = (template: string, doc: string, team = teamA) =>
  template.replace(':teamId', () => team).replace(':spaceId', () => team).replace(':docId', () => doc).replace(':number', '1');

describe('every route has a row', () => {
  it('the matrix lists exactly the routes the app serves', () => {
    expect(Object.keys(ROUTES).sort()).toEqual(API_ROUTES.map((r) => `${r.method} ${r.path}`).sort());
  });
  it('every action of can() has a row', () => {
    expect(Object.keys(ACTION_ROWS).sort()).toEqual([...ACTIONS].sort());
  });
});

describe('routes × people', () => {
  for (const [key, row] of Object.entries(ROUTES)) {
    for (const who of WHO) {
      it(`${key} as ${who} → ${row.expect[who]}`, async () => {
        const [method, template] = key.split(' ') as [string, string];
        const doc = row.fresh ? await newDoc(row.fresh === 'trashed') : docA;
        const r = await call(who, method, fill(template, doc) + (row.query ?? ''), row.body, row.raw);
        expect(r.status, JSON.stringify(r.body)).toBe(row.expect[who]);
        if (r.status < 300 && row.schema) row.schema.parse(r.body);
        else if (r.status >= 300) contract.ErrorBody.parse(r.body);
      });
    }
  }
});

describe('ids of other teams (IDOR)', () => {
  const teamRoutes = Object.keys(ROUTES).filter((k) => k.includes(':teamId'));
  for (const key of teamRoutes) {
    it(`${key}: another team's id, a random id and a malformed id all answer 404 for team A's admin`, async () => {
      const [method, template] = key.split(' ') as [string, string];
      for (const id of [teamB, randomUUID(), 'not-a-uuid', `${teamA}'`, '../teams']) {
        const r = await call('admin', method, template.replace(':teamId', () => encodeURIComponent(id)));
        expect(r.status, `${id}: ${JSON.stringify(r.body)}`).toBe(404);
      }
    });
  }

  const docRoutes = Object.keys(ROUTES).filter((k) => k.includes(':docId') || k.includes(':spaceId'));
  for (const key of docRoutes) {
    it(`${key}: another team's ids, random ids and malformed ids all answer 404 for team A's admin`, async () => {
      const [method, template] = key.split(' ') as [string, string];
      const row = ROUTES[key]!;
      const bad = template.includes(':docId') ? [docB, randomUUID(), 'not-a-uuid', `${docA}'`] : [teamB, randomUUID(), 'not-a-uuid', 'me/../x'];
      for (const id of bad) {
        const path = template.includes(':docId') ? fill(template, encodeURIComponent(id)) : fill(template, docA, encodeURIComponent(id));
        const r = await call('admin', method, path + (row.query ?? ''), row.body, row.raw);
        expect(r.status, `${id}: ${JSON.stringify(r.body)}`).toBe(404);
      }
    });
  }

  it("someone else's own files are invisible, even by id", async () => {
    const mine = await uploadNew(people.outsider, 'me', 'Private');
    expect(mine.status).toBe(201);
    for (const who of ['admin', 'otherTeam'] as const) {
      expect((await call(who, 'GET', `/api/documents/${mine.body.id}`)).status).toBe(404);
      expect((await call(who, 'GET', `/api/documents/${mine.body.id}/content`)).status).toBe(404);
    }
    const list = contract.DocumentList.parse((await call('admin', 'GET', '/api/spaces/me/documents')).body);
    expect(list.documents.map((d) => d.id)).not.toContain(mine.body.id);
  });

  it("a team list never contains another team's team", async () => {
    const r = await call('otherTeam', 'GET', '/api/teams');
    const list = contract.TeamList.parse(r.body).teams.map((t) => t.id);
    expect(list).toContain(teamB);
    expect(list).not.toContain(teamA);
  });

  it('members are listed with names and roles only (no emails)', async () => {
    const r = await call('viewer', 'GET', `/api/teams/${teamA}/members`);
    const members = contract.MemberList.parse(r.body).members;
    expect(members.map((m) => m.role).sort()).toEqual(['admin', 'editor', 'viewer']);
    expect(JSON.stringify(r.body)).not.toContain('@example.com');
  });
});

describe('request bodies are strict', () => {
  it('a body may not set fields it was not meant to (mass assignment)', async () => {
    for (const body of [{ name: 'X', role: 'admin' }, { name: 'X', id: randomUUID() }, { name: '' }, { name: 'x'.repeat(101) }, [], 'name']) {
      const r = await call('outsider', 'POST', '/api/teams', body);
      expect(r.status, JSON.stringify(body)).toBe(400);
    }
  });
});

describe('can() × roles', () => {
  const resources = (role: TeamRole | null): Resource => ({ kind: 'team', teamId: randomUUID(), role });
  for (const action of ACTIONS) {
    if (action.startsWith('doc.') || action.startsWith('version.') || action.startsWith('room.')) {
      const row = ACTION_ROWS[action] as readonly SpaceRole[];
      const kind = DOC_ON_SPACE.has(action) ? 'space' : 'document';
      const other = kind === 'space' ? 'document' : 'space';
      it(`${action}`, () => {
        const user = { kind: 'user', userId: randomUUID(), serverAdmin: false } as const;
        for (const role of SPACE_ROLES) expect(can(user, action, { kind, role }), role).toBe(row.includes(role));
        expect(can(user, action, { kind, role: null })).toBe(false);
        expect(can(user, action, { kind: other, role: 'owner' })).toBe(false);
        expect(can({ kind: 'anonymous' }, action, { kind, role: 'owner' })).toBe(false);
        expect(can({ ...user, serverAdmin: true }, action, { kind, role: null })).toBe(false);
      });
      continue;
    }
    const row = ACTION_ROWS[action];
    it(`${action}`, () => {
      const user = { kind: 'user', userId: randomUUID(), serverAdmin: false } as const;
      const anon = { kind: 'anonymous' } as const;
      if (row === 'server') {
        expect(can(anon, action, { kind: 'server' })).toBe(true);
        return;
      }
      if (row === 'self') {
        expect(can(user, action, { kind: 'self' })).toBe(true);
        expect(can(anon, action, { kind: 'self' })).toBe(false);
        expect(can(user, action, resources('admin'))).toBe(false);
        return;
      }
      for (const role of TEAM_ROLES) expect(can(user, action, resources(role)), role).toBe((row as readonly string[]).includes(role));
      expect(can(user, action, resources(null))).toBe(false);
      expect(can(anon, action, resources('admin'))).toBe(false);
      // Running the server grants nothing inside teams.
      expect(can({ ...user, serverAdmin: true }, action, resources(null))).toBe(false);
    });
  }
});
