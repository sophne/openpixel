/* The permission matrix: every actor × every route, and every actor × every action of can(), each generated from one
   table. A route or action without a row fails here, so nothing reaches main unchecked. Team A's ids used by people
   outside team A answer 404, exactly like ids that don't exist (no IDOR, no existence leak). Every answer is checked
   against the strict response schema, so no field slips out. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ACTIONS, type Action, can, type Resource, TEAM_ROLES, type TeamRole } from '../src/access';
import { API_ROUTES } from '../src/app';
import * as contract from '../src/contract';
import * as teams from '../src/db/repos/teams';
import { member } from '../src/db/schema/auth';
import { type Client, startTestServer, verifiedUser, type TestServer } from './helpers';
import { Client as AnonClient } from './helpers';

type Who = 'anonymous' | 'outsider' | 'otherTeam' | TeamRole;
const WHO: Who[] = ['anonymous', 'outsider', 'otherTeam', 'admin', 'editor', 'viewer'];

/** What each kind of person gets from each route, on team A. */
const ROUTES: Record<string, { expect: Record<Who, number>; body?: unknown; schema?: { parse(v: unknown): unknown } }> = {
  'GET /api/me': { expect: { anonymous: 401, outsider: 200, otherTeam: 200, admin: 200, editor: 200, viewer: 200 }, schema: contract.Me },
  'GET /api/teams': { expect: { anonymous: 401, outsider: 200, otherTeam: 200, admin: 200, editor: 200, viewer: 200 }, schema: contract.TeamList },
  'POST /api/teams': { expect: { anonymous: 401, outsider: 201, otherTeam: 201, admin: 201, editor: 201, viewer: 201 }, body: { name: 'Made in the matrix' }, schema: contract.Team },
  'GET /api/teams/:teamId': { expect: { anonymous: 401, outsider: 404, otherTeam: 404, admin: 200, editor: 200, viewer: 200 }, schema: contract.Team },
  'GET /api/teams/:teamId/members': { expect: { anonymous: 401, outsider: 404, otherTeam: 404, admin: 200, editor: 200, viewer: 200 }, schema: contract.MemberList },
};

/** What can() allows each team role for each action (non-team actions: any signed-in person). */
const ACTION_ROWS: Record<Action, readonly TeamRole[] | 'self' | 'server'> = {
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
};

let server: TestServer;
const people = {} as Record<Exclude<Who, 'anonymous'>, Client>;
let teamA: string;
let teamB: string;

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
});
afterAll(() => server.close());

const call = (who: Who, method: string, path: string, body?: unknown) => {
  const c = who === 'anonymous' ? new AnonClient(server) : people[who];
  return c.request(method, path, method === 'GET' ? undefined : (body ?? {}));
};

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
        const r = await call(who, method, template.replace(':teamId', () => teamA), row.body);
        expect(r.status, JSON.stringify(r.body)).toBe(row.expect[who]);
        if (r.status < 300 && row.schema) row.schema.parse(r.body);
        else contract.ErrorBody.parse(r.body);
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
      for (const role of TEAM_ROLES) expect(can(user, action, resources(role)), role).toBe(row.includes(role));
      expect(can(user, action, resources(null))).toBe(false);
      expect(can(anon, action, resources('admin'))).toBe(false);
      // Running the server grants nothing inside teams.
      expect(can({ ...user, serverAdmin: true }, action, resources(null))).toBe(false);
    });
  }
});
