/* The permission matrix: every actor × every route, and every actor × every action of can(), each generated from one
   table. A route or action without a row fails here, so nothing reaches main unchecked. Team A's ids used by people
   outside team A answer 404, exactly like ids that don't exist (no IDOR, no existence leak). Every answer is checked
   against the strict response schema, so no field slips out. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ACTIONS, type Action, can, DOC_ROLES, type DocRole, type Resource, SPACE_ROLES, TEAM_ROLES, type TeamRole } from '../src/access';
import { API_ROUTES } from '../src/app';
import * as contract from '../src/contract';
import * as teams from '../src/db/repos/teams';
import { member } from '../src/db/schema/auth';
import { spriteFile, uploadNew } from './files';
import { type Client, startTestServer, verifiedUser, type TestServer } from './helpers';
import { Client as AnonClient } from './helpers';

type Who = 'anonymous' | 'outsider' | 'otherTeam' | TeamRole | 'guestEdit' | 'guestView';
const WHO: Who[] = ['anonymous', 'outsider', 'otherTeam', 'admin', 'editor', 'viewer', 'guestEdit', 'guestView'];
const SIGNED_IN = { anonymous: 401, outsider: 200, otherTeam: 200, admin: 200, editor: 200, viewer: 200, guestEdit: 200, guestView: 200 };

/** Guests (people outside team A who opened a file's link while signed in) only reach that file. */
const no = { anonymous: 401, outsider: 404, otherTeam: 404, guestEdit: 404, guestView: 404 } as const;
const members = (ok: number) => ({ ...no, admin: ok, editor: ok, viewer: ok });
const writers = (ok: number) => ({ ...no, admin: ok, editor: ok, viewer: 404 });
const admins = (ok: number) => ({ ...no, admin: ok, editor: 404, viewer: 404 });
/** On one shared file: its team's members and its guests. */
const readers = (ok: number) => ({ ...members(ok), guestEdit: ok, guestView: ok });
const editors = (ok: number) => ({ ...writers(ok), guestEdit: ok });
const self = (ok: number) => ({ ...SIGNED_IN, outsider: ok, otherTeam: ok, admin: ok, editor: ok, viewer: ok, guestEdit: ok, guestView: ok });

/** Something made for one call: a new shared document (`doc`), one in the trash, a new team with the three roles
    (`team`), a pending invitation of team A, or a document whose link the body carries (`link`). */
type Fresh = 'doc' | 'trashed' | 'team' | 'invitation' | 'link';
interface Made { doc: string; team: string; invitation: string; secret: string }

/** What each kind of person gets from each route, on team A (and team A's document, shared with both guests).
    `raw` sends a file instead of JSON. */
const ROUTES: Record<string, { expect: Record<Who, number>; body?: unknown | ((m: Made) => unknown); raw?: boolean; query?: string; fresh?: Fresh; schema?: { parse(v: unknown): unknown } }> = {
  'GET /api/me': { expect: SIGNED_IN, schema: contract.Me },
  'GET /api/teams': { expect: SIGNED_IN, schema: contract.TeamList },
  'POST /api/teams': { expect: self(201), body: { name: 'Made in the matrix' }, schema: contract.Team },
  'GET /api/teams/:teamId': { expect: members(200), schema: contract.Team },
  'PATCH /api/teams/:teamId': { expect: admins(200), body: { name: 'Team A' }, schema: contract.Team },
  'DELETE /api/teams/:teamId': { expect: admins(204), fresh: 'team' },
  'GET /api/teams/:teamId/members': { expect: members(200), schema: contract.MemberList },
  'PATCH /api/teams/:teamId/members/:userId': { expect: admins(200), body: { role: 'viewer' }, schema: contract.MemberList },
  'DELETE /api/teams/:teamId/members/:userId': { expect: admins(204), fresh: 'team' },
  // A fresh team's only admin can't leave it: the database keeps every team an admin.
  'POST /api/teams/:teamId/leave': { expect: { ...members(204), admin: 409 }, fresh: 'team' },
  'GET /api/teams/:teamId/invitations': { expect: admins(200), schema: contract.TeamInvitationList },
  'POST /api/teams/:teamId/invitations': { expect: admins(201), body: { email: 'matrix-invite@example.com', role: 'viewer' }, schema: contract.InviteAnswer },
  'DELETE /api/teams/:teamId/invitations/:invitationId': { expect: admins(204), fresh: 'invitation' },
  // Nobody here was invited: an invitation id answers 404 to everyone but the person it was sent to.
  'GET /api/invitations': { expect: SIGNED_IN, schema: contract.MyInvitationList },
  'POST /api/invitations/:invitationId/accept': { expect: self(404), fresh: 'invitation' },
  'POST /api/invitations/:invitationId/decline': { expect: self(404), fresh: 'invitation' },
  'GET /api/spaces': { expect: SIGNED_IN, schema: contract.SpaceList },
  'GET /api/spaces/:spaceId/documents': { expect: members(200), schema: contract.DocumentList },
  'GET /api/spaces/:spaceId/trash': { expect: members(200), schema: contract.DocumentList },
  'POST /api/spaces/:spaceId/documents': { expect: writers(201), raw: true, query: '?name=Matrix', schema: contract.CloudDocument },
  'GET /api/shared': { expect: SIGNED_IN, schema: contract.DocumentList },
  'GET /api/documents/:docId': { expect: readers(200), schema: contract.CloudDocument },
  'GET /api/documents/:docId/content': { expect: readers(200) },
  'PUT /api/documents/:docId/content': { expect: editors(200), raw: true, query: '?base=1', fresh: 'doc', schema: contract.CloudDocument },
  'PATCH /api/documents/:docId': { expect: writers(200), body: { name: 'Renamed' }, fresh: 'doc', schema: contract.CloudDocument },
  'POST /api/documents/:docId/move': { expect: writers(200), body: { space: 'me' }, fresh: 'doc', schema: contract.CloudDocument },
  // A copy goes into the team (members) or the person's own files (guests): a team viewer may not add files there.
  'POST /api/documents/:docId/duplicate': { expect: { ...readers(201), viewer: 404 }, body: {}, schema: contract.CloudDocument },
  'POST /api/documents/:docId/trash': { expect: writers(200), fresh: 'doc', schema: contract.CloudDocument },
  'POST /api/documents/:docId/restore': { expect: writers(200), fresh: 'trashed', schema: contract.CloudDocument },
  'DELETE /api/documents/:docId': { expect: admins(204), fresh: 'trashed' },
  'GET /api/documents/:docId/revisions': { expect: readers(200), schema: contract.RevisionList },
  'GET /api/documents/:docId/revisions/:number/content': { expect: readers(200) },
  'POST /api/documents/:docId/revisions/:number/restore': { expect: editors(200), body: { base: 1 }, fresh: 'doc', schema: contract.CloudDocument },
  'POST /api/documents/:docId/versions': { expect: editors(200), body: { revision: 1, name: 'Named' }, fresh: 'doc', schema: contract.RevisionList },
  'POST /api/documents/:docId/ticket': { expect: readers(200), schema: contract.Ticket },
  'GET /api/documents/:docId/sharing': { expect: writers(200), schema: contract.Sharing },
  // A fresh document has a link already (made for its guests): changing the role answers 200.
  'PUT /api/documents/:docId/link': { expect: writers(200), body: { role: 'viewer' }, fresh: 'doc', schema: contract.LinkAnswer },
  'POST /api/documents/:docId/link/reset': { expect: writers(200), fresh: 'doc', schema: contract.LinkAnswer },
  'DELETE /api/documents/:docId/link': { expect: writers(204), fresh: 'doc' },
  'PATCH /api/documents/:docId/guests/:userId': { expect: writers(200), body: { role: 'viewer' }, schema: contract.Sharing },
  'DELETE /api/documents/:docId/guests/:userId': { expect: writers(204), fresh: 'doc' },
  'POST /api/documents/:docId/leave': { expect: { ...no, admin: 404, editor: 404, viewer: 404, guestEdit: 204, guestView: 204 }, fresh: 'doc' },
  // Opening a link while signed in: anyone with the secret (a team member just gets the file; anyone else becomes a guest).
  'POST /api/links/open': { expect: self(200), fresh: 'link', body: (m: Made) => ({ doc: m.doc, secret: m.secret }), schema: contract.CloudDocument },
  // Signed-out views need GUEST_LINKS=anyone and the secret in a header (test/sharing.test.ts): here, none of either.
  'GET /api/links/:docId': { expect: { ...self(404), anonymous: 404 } },
  'GET /api/links/:docId/content': { expect: { ...self(404), anonymous: 404 } },
};

/** What can() allows each role for each action (non-team actions: any signed-in person). */
const ACTION_ROWS: Record<Action, readonly DocRole[] | 'self' | 'server' | 'link'> = {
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
  'team.leave': ['admin', 'editor', 'viewer'],
  'team.billing': ['admin'],
  'invitation.manage': ['admin'],
  'invitation.respond': 'self',
  'space.list': 'self',
  'shared.list': 'self',
  'link.open': 'self',
  'doc.list': ['owner', 'admin', 'editor', 'viewer'],
  'doc.create': ['owner', 'admin', 'editor'],
  'doc.read': ['owner', 'admin', 'editor', 'viewer', 'guest-edit', 'guest-view'],
  'doc.write': ['owner', 'admin', 'editor', 'guest-edit'],
  'doc.rename': ['owner', 'admin', 'editor'],
  'doc.move': ['owner', 'admin', 'editor'],
  'doc.trash': ['owner', 'admin', 'editor'],
  'doc.restore': ['owner', 'admin', 'editor'],
  'doc.purge': ['owner', 'admin'],
  'version.list': ['owner', 'admin', 'editor', 'viewer', 'guest-edit', 'guest-view'],
  'version.create': ['owner', 'admin', 'editor', 'guest-edit'],
  'room.join': ['owner', 'admin', 'editor', 'viewer', 'guest-edit', 'guest-view'],
  'doc.share': ['owner', 'admin', 'editor'],
  'doc.unshare': ['owner', 'admin', 'editor'],
  'doc.leave': ['guest-edit', 'guest-view'],
  'link.view': 'link',
};
const DOC_ON_SPACE = new Set<Action>(['doc.list', 'doc.create']);
/** Actions a space's plan must allow, whoever asks; and those that change content (only owners without a plan). */
const PLAN_ONLY = new Set<Action>(['doc.share', 'room.join']);
const CONTENT = new Set<Action>(['doc.create', 'doc.write', 'version.create']);

let server: TestServer;
const people = {} as Record<Exclude<Who, 'anonymous'>, Client>;
const ids = {} as Record<Exclude<Who, 'anonymous'>, string>;
let teamA: string;
let teamB: string;
let docA: string;
let docB: string;

/** A new document of team A (made by its admin), shared by link with both guests (one lowered to viewer), optionally
    in the trash. Answers its id and the link's secret. */
async function newDoc(trashed = false): Promise<{ doc: string; secret: string }> {
  const r = await uploadNew(people.admin, teamA, 'Matrix doc');
  if (r.status !== 201) throw new Error(`upload failed: ${r.status} ${JSON.stringify(r.body)}`);
  const doc = r.body.id as string;
  const link = await people.admin.request('PUT', `/api/documents/${doc}/link`, { role: 'editor' });
  if (link.status !== 201) throw new Error(`link failed: ${link.status} ${JSON.stringify(link.body)}`);
  const secret = new URL(link.body.url as string).hash.slice(1);
  for (const who of ['guestEdit', 'guestView'] as const) {
    const o = await people[who].post('/api/links/open', { doc, secret });
    if (o.status !== 200) throw new Error(`open failed: ${o.status} ${JSON.stringify(o.body)}`);
  }
  await people.admin.request('PATCH', `/api/documents/${doc}/guests/${ids.guestView}`, { role: 'viewer' });
  if (trashed) await people.admin.post(`/api/documents/${doc}/trash`);
  return { doc, secret };
}

/** A new team with team A's admin, editor and viewer in their roles (and no files). */
async function newTeam(): Promise<string> {
  const team = (await teams.create(server.db, ids.admin, 'Fresh team')).id;
  const now = new Date();
  await server.db.insert(member).values([
    { organizationId: team, userId: ids.editor, role: 'editor', createdAt: now },
    { organizationId: team, userId: ids.viewer, role: 'viewer', createdAt: now },
  ]);
  return team;
}

let invited = 0;
async function newInvitation(): Promise<string> {
  invited += 1;
  const r = await people.admin.post(`/api/teams/${teamA}/invitations`, { email: `matrix-${invited}-${Date.now()}@example.com`, role: 'editor' });
  if (r.status !== 201) throw new Error(`invite failed: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.id as string;
}

beforeAll(async () => {
  server = await startTestServer();
  for (const who of ['outsider', 'otherTeam', 'admin', 'editor', 'viewer', 'guestEdit', 'guestView'] as const) people[who] = (await verifiedUser(server, `Matrix ${who}`)).client;
  for (const [who, c] of Object.entries(people)) ids[who as keyof typeof ids] = (await c.get('/api/me')).body.id;
  teamA = (await teams.create(server.db, ids.admin, 'Team A')).id;
  teamB = (await teams.create(server.db, ids.otherTeam, 'Team B')).id;
  const now = new Date();
  await server.db.insert(member).values([
    { organizationId: teamA, userId: ids.editor, role: 'editor', createdAt: now },
    { organizationId: teamA, userId: ids.viewer, role: 'viewer', createdAt: now },
  ]);
  docA = (await newDoc()).doc;
  docB = (await uploadNew(people.otherTeam, teamB, 'Team B doc')).body.id;
});
afterAll(() => server.close());

const call = (who: Who, method: string, path: string, body?: unknown, raw?: boolean) => {
  const c = who === 'anonymous' ? new AnonClient(server) : people[who];
  if (raw) return c.request(method, path, undefined, { 'content-type': 'application/octet-stream' }, spriteFile({ name: 'Matrix' }));
  return c.request(method, path, method === 'GET' || method === 'DELETE' ? undefined : (body ?? {}));
};
const fill = (template: string, doc: string, team = teamA, invitation = '00000000-0000-4000-8000-000000000000') =>
  template
    .replace(':teamId', () => team)
    .replace(':spaceId', () => team)
    .replace(':docId', () => doc)
    .replace(':number', '1')
    .replace(':invitationId', () => invitation)
    // On a file: its guest viewer; in a team: its viewer.
    .replace(':userId', () => (template.includes(':docId') ? ids.guestView : ids.viewer));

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
        const made: Made = { doc: docA, team: teamA, invitation: '00000000-0000-4000-8000-000000000000', secret: '' };
        if (row.fresh === 'doc' || row.fresh === 'trashed' || row.fresh === 'link') Object.assign(made, await newDoc(row.fresh === 'trashed'));
        if (row.fresh === 'team') made.team = await newTeam();
        if (row.fresh === 'invitation') made.invitation = await newInvitation();
        const body = typeof row.body === 'function' ? (row.body as (m: Made) => unknown)(made) : row.body;
        const r = await call(who, method, fill(template, made.doc, made.team, made.invitation) + (row.query ?? ''), body, row.raw);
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
  const resources = (role: TeamRole | null, collab = true): Resource => ({ kind: 'team', teamId: randomUUID(), role, collab });
  for (const action of ACTIONS) {
    if (action.startsWith('doc.') || action.startsWith('version.') || action.startsWith('room.')) {
      const row = ACTION_ROWS[action] as readonly DocRole[];
      const kind = DOC_ON_SPACE.has(action) ? 'space' : 'document';
      const other = kind === 'space' ? 'document' : 'space';
      it(`${action}`, () => {
        const user = { kind: 'user', userId: randomUUID(), serverAdmin: false } as const;
        const roles: readonly DocRole[] = kind === 'space' ? SPACE_ROLES : DOC_ROLES;
        const at = (k: 'space' | 'document', role: DocRole | null, collab: boolean) => ({ kind: k, role, collab }) as Resource;
        for (const role of roles) {
          expect(can(user, action, at(kind, role, true)), role).toBe(row.includes(role));
          // Without the space's plan: nobody shares or joins a room, and only an owner changes their own files.
          const withoutPlan = PLAN_ONLY.has(action) ? false : CONTENT.has(action) ? role === 'owner' && row.includes(role) : row.includes(role);
          expect(can(user, action, at(kind, role, false)), `${role} without a plan`).toBe(withoutPlan);
        }
        expect(can(user, action, at(kind, null, true))).toBe(false);
        expect(can(user, action, at(other, 'owner', true))).toBe(false);
        expect(can({ kind: 'anonymous' }, action, at(kind, 'owner', true))).toBe(false);
        expect(can({ ...user, serverAdmin: true }, action, at(kind, null, true))).toBe(false);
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
      if (row === 'link') {
        for (const who of [anon, user]) {
          expect(can(who, action, { kind: 'link', open: true })).toBe(true);
          expect(can(who, action, { kind: 'link', open: false })).toBe(false);
          expect(can(who, action, { kind: 'document', role: 'owner', collab: true })).toBe(false);
        }
        return;
      }
      if (row === 'self') {
        expect(can(user, action, { kind: 'self' })).toBe(true);
        expect(can(anon, action, { kind: 'self' })).toBe(false);
        expect(can(user, action, resources('admin'))).toBe(false);
        return;
      }
      for (const role of TEAM_ROLES) {
        expect(can(user, action, resources(role)), role).toBe((row as readonly string[]).includes(role));
        // Inviting needs the team's plan; running the team (and leaving it, and its billing) never does.
        expect(can(user, action, resources(role, false)), `${role} without a plan`).toBe(action !== 'member.invite' && (row as readonly string[]).includes(role));
      }
      expect(can(user, action, resources(null))).toBe(false);
      expect(can(anon, action, resources('admin'))).toBe(false);
      // Running the server grants nothing inside teams.
      expect(can({ ...user, serverAdmin: true }, action, resources(null))).toBe(false);
    });
  }
});
