/* Phase 4: teams (invitations, roles, leaving, the last admin) and sharing a file (its link, its guests, signed-out
   views), through the API and, for row-level security, straight against the database as the app role would be. */
import { sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import * as contract from '../src/contract';
import { asActor } from '../src/db/repos/documents';
import * as teams from '../src/db/repos/teams';
import { member } from '../src/db/schema/auth';
import { spriteFile, uploadNew } from './files';
import { Client, PASSWORD, startTestServer, type TestServer, uniqueEmail, verifiedUser } from './helpers';
import { RoomClient } from './room-client';

let server: TestServer;
beforeAll(async () => {
  server = await startTestServer();
});
afterAll(() => server.close());

type Person = Awaited<ReturnType<typeof verifiedUser>>;
const person = (name: string) => verifiedUser(server, name);

/** A team made by `admin`, with these others in it. */
async function teamOf(admin: Person, others: [Person, 'admin' | 'editor' | 'viewer'][] = []): Promise<string> {
  const team = (await teams.create(server.db, admin.id, 'Studio')).id;
  if (others.length) await server.db.insert(member).values(others.map(([p, role]) => ({ organizationId: team, userId: p.id, role, createdAt: new Date() })));
  return team;
}

/** Signs up (and verifies) an account for an address the test chose. */
async function accountFor(email: string, name = 'Invitee'): Promise<Client> {
  const c = new Client(server);
  expect((await c.post('/api/auth/sign-up/email', { name, email, password: PASSWORD })).status).toBe(200);
  const link = new URL(server.mailer.lastTo(email)!.link);
  await c.get(link.pathname + link.search);
  c.cookies.clear();
  expect((await c.post('/api/auth/sign-in/email', { email, password: PASSWORD })).status).toBe(200);
  return c;
}

const secretOf = (url: string) => new URL(url).hash.slice(1);

/** A query as the tables' owner, past row-level security (what the app role can't see). */
async function asOwner<T extends pg.QueryResultRow>(text: string, values: unknown[] = []): Promise<T[]> {
  const c = new pg.Client({ connectionString: inject('ownerUrl') });
  await c.connect();
  try {
    return (await c.query<T>(text, values)).rows;
  } finally {
    await c.end();
  }
}

describe('invitations', () => {
  it('an admin invites an address; that person (verified) sees it and joins with its role, once', async () => {
    const admin = await person('Ana');
    const team = await teamOf(admin);
    const email = uniqueEmail('bo');
    const inv = await admin.client.post(`/api/teams/${team}/invitations`, { email, role: 'editor' });
    expect(inv.status).toBe(201);
    const made = contract.InviteAnswer.parse(inv.body);
    expect(made.link).toBe(`${server.url}/invite/${made.id}`);
    expect(made.emailed).toBe(false); // no SMTP_URL in tests: the admin passes the link on
    expect(server.mailer.lastTo(email)?.link).toBe(made.link);
    expect(contract.TeamInvitationList.parse((await admin.client.get(`/api/teams/${team}/invitations`)).body).invitations.map((i) => i.id)).toEqual([made.id]);

    const bo = await accountFor(email, 'Bo');
    const mine = contract.MyInvitationList.parse((await bo.get('/api/invitations')).body).invitations;
    expect(mine).toEqual([expect.objectContaining({ id: made.id, role: 'editor', inviter: 'Ana', team: { id: team, name: 'Studio' } })]);
    const ok = await bo.post(`/api/invitations/${made.id}/accept`);
    expect(ok.status).toBe(200);
    expect(contract.Accepted.parse(ok.body).team).toMatchObject({ id: team, role: 'editor' });
    expect((await bo.post(`/api/invitations/${made.id}/accept`)).status).toBe(404); // single use
    expect((await bo.get('/api/invitations')).body.invitations).toEqual([]);
    expect((await admin.client.get(`/api/teams/${team}/invitations`)).body.invitations).toEqual([]);
    // Inviting someone already in the team says so.
    expect((await admin.client.post(`/api/teams/${team}/invitations`, { email: email.toUpperCase(), role: 'viewer' })).status).toBe(409);
  });

  it('only the invited address can answer it; withdrawn and expired invitations are gone', async () => {
    const admin = await person('Ana');
    const team = await teamOf(admin);
    const email = uniqueEmail('cy');
    const id = (await admin.client.post(`/api/teams/${team}/invitations`, { email, role: 'viewer' })).body.id as string;
    const someoneElse = await person('Mallory');
    expect((await someoneElse.client.post(`/api/invitations/${id}/accept`)).status).toBe(404);
    expect((await someoneElse.client.post(`/api/invitations/${id}/decline`)).status).toBe(404);
    expect((await someoneElse.client.get('/api/invitations')).body.invitations).toEqual([]);

    expect((await admin.client.request('DELETE', `/api/teams/${team}/invitations/${id}`)).status).toBe(204);
    const cy = await accountFor(email, 'Cy');
    expect((await cy.post(`/api/invitations/${id}/accept`)).status).toBe(404);

    const again = (await admin.client.post(`/api/teams/${team}/invitations`, { email, role: 'viewer' })).body.id as string;
    await server.db.execute(sql`update invitation set expires_at = now() - interval '1 minute' where id = ${again}`);
    expect((await cy.post(`/api/invitations/${again}/accept`)).status).toBe(404);
    expect(await teams.roleOf(server.db, (await cy.get('/api/me')).body.id, team)).toBeNull();
  });

  it('an address that is not confirmed yet sees no invitations and can’t answer them', async () => {
    const admin = await person('Ana');
    const team = await teamOf(admin);
    const email = uniqueEmail('dee');
    const id = (await admin.client.post(`/api/teams/${team}/invitations`, { email, role: 'editor' })).body.id as string;
    // Someone signs up with that address but never follows the confirmation link.
    const impostor = new Client(server);
    await impostor.post('/api/auth/sign-up/email', { name: 'Dee?', email, password: PASSWORD });
    const signIn = await impostor.post('/api/auth/sign-in/email', { email, password: PASSWORD });
    if (signIn.status === 200) {
      expect((await impostor.get('/api/invitations')).body.invitations).toEqual([]);
      expect((await impostor.post(`/api/invitations/${id}/accept`)).status).toBe(403);
      expect((await impostor.post(`/api/invitations/${id}/decline`)).status).toBe(403);
    } else {
      expect(signIn.status).toBe(403); // the server requires a confirmed address to sign in at all
    }
  });

  it('declining marks it answered; a body may not pick another team or role', async () => {
    const admin = await person('Ana');
    const team = await teamOf(admin);
    const email = uniqueEmail('ed');
    const id = (await admin.client.post(`/api/teams/${team}/invitations`, { email, role: 'viewer' })).body.id as string;
    const ed = await accountFor(email, 'Ed');
    expect((await ed.post(`/api/invitations/${id}/decline`, { role: 'admin' })).status).toBe(204);
    expect((await ed.post(`/api/invitations/${id}/accept`)).status).toBe(404);
    for (const body of [{ email, role: 'owner' }, { email, role: 'admin', teamId: team }, { email: 'not an address', role: 'viewer' }]) {
      expect((await admin.client.post(`/api/teams/${team}/invitations`, body)).status, JSON.stringify(body)).toBe(400);
    }
  });
});

describe('members and admins', () => {
  it('a team always keeps an admin: a transfer works, stepping down alone does not', async () => {
    const ana = await person('Ana');
    const bo = await person('Bo');
    const team = await teamOf(ana, [[bo, 'editor']]);
    expect((await ana.client.request('PATCH', `/api/teams/${team}/members/${ana.id}`, { role: 'editor' })).status).toBe(409);
    expect((await ana.client.post(`/api/teams/${team}/leave`)).status).toBe(409);
    expect((await ana.client.request('DELETE', `/api/teams/${team}/members/${ana.id}`)).status).toBe(409);
    // Transfer: Bo becomes an admin, then Ana steps down and leaves.
    expect((await ana.client.request('PATCH', `/api/teams/${team}/members/${bo.id}`, { role: 'admin' })).status).toBe(200);
    expect((await ana.client.request('PATCH', `/api/teams/${team}/members/${ana.id}`, { role: 'viewer' })).status).toBe(200);
    expect((await ana.client.post(`/api/teams/${team}/leave`)).status).toBe(204);
    expect(await teams.roleOf(server.db, ana.id, team)).toBeNull();
    // Even straight in the database, the last admin can't go.
    await expect(server.db.delete(member).where(sql`${member.userId} = ${bo.id} and ${member.organizationId} = ${team}`)).rejects.toThrow();
    expect(await teams.roleOf(server.db, bo.id, team)).toBe('admin');
  });

  it('removing someone or lowering their role closes their live room at once', async () => {
    const ana = await person('Ana');
    const bo = await person('Bo');
    const cy = await person('Cy');
    const team = await teamOf(ana, [[bo, 'editor'], [cy, 'editor']]);
    const doc = (await uploadNew(ana.client, team, 'Live')).body.id as string;
    const boRoom = await RoomClient.join(bo.client, doc);
    const cyRoom = await RoomClient.join(cy.client, doc);
    const anaRoom = await RoomClient.join(ana.client, doc);

    expect((await ana.client.request('PATCH', `/api/teams/${team}/members/${cy.id}`, { role: 'viewer' })).status).toBe(200);
    await cyRoom.until(() => cyRoom.closed !== null);
    expect(cyRoom.closed?.code).toBe(contract.ROOM_CLOSE.ACCESS);
    const cyAgain = await RoomClient.join(cy.client, doc);
    expect(cyAgain.controls.find((m) => m.type === 'welcome')).toMatchObject({ you: { permission: 'view' } });

    expect((await ana.client.request('DELETE', `/api/teams/${team}/members/${bo.id}`)).status).toBe(204);
    await boRoom.until(() => boRoom.closed !== null);
    expect(boRoom.closed?.code).toBe(contract.ROOM_CLOSE.ACCESS);
    expect((await bo.client.post(`/api/documents/${doc}/ticket`)).status).toBe(404);
    expect(anaRoom.closed).toBeNull(); // nobody else is thrown out
    for (const r of [anaRoom, cyAgain]) r.ws.close();
  });

  it('a team is deleted only once it has no files; renaming is for admins', async () => {
    const ana = await person('Ana');
    const bo = await person('Bo');
    const team = await teamOf(ana, [[bo, 'editor']]);
    expect((await bo.client.request('PATCH', `/api/teams/${team}`, { name: 'Mine now' })).status).toBe(404);
    expect((await ana.client.request('PATCH', `/api/teams/${team}`, { name: 'Pixel Club' })).body).toMatchObject({ name: 'Pixel Club' });
    const doc = (await uploadNew(ana.client, team, 'Keep')).body.id as string;
    expect((await ana.client.request('DELETE', `/api/teams/${team}`)).status).toBe(409);
    await ana.client.post(`/api/documents/${doc}/trash`);
    expect((await ana.client.request('DELETE', `/api/teams/${team}`)).status).toBe(409); // the trash counts
    expect((await ana.client.request('DELETE', `/api/documents/${doc}`)).status).toBe(204);
    expect((await ana.client.request('DELETE', `/api/teams/${team}`)).status).toBe(204);
    expect((await bo.client.get('/api/teams')).body.teams).toEqual([]);
  });
});

describe('share links and guests', () => {
  async function shared(role: 'editor' | 'viewer' = 'editor') {
    const owner = await person('Ana');
    const doc = (await uploadNew(owner.client, 'me', 'Hero')).body.id as string;
    const made = await owner.client.request('PUT', `/api/documents/${doc}/link`, { role });
    expect(made.status).toBe(201);
    const answer = contract.LinkAnswer.parse(made.body);
    expect(answer.url).toMatch(new RegExp(`^${server.url}/s/${doc}#[A-Za-z0-9_-]{43}$`));
    return { owner, doc, secret: secretOf(answer.url!) };
  }

  it('the secret is shown once and never stored: only its SHA-256', async () => {
    const { owner, doc, secret } = await shared();
    const info = contract.Sharing.parse((await owner.client.get(`/api/documents/${doc}/sharing`)).body);
    expect(info.link).toMatchObject({ role: 'editor' });
    expect(JSON.stringify(info)).not.toContain(secret);
    // Changing the role keeps the link (and doesn't show it again).
    const again = contract.LinkAnswer.parse((await owner.client.request('PUT', `/api/documents/${doc}/link`, { role: 'viewer' })).body);
    expect(again.url).toBeUndefined();
    const rows = await asOwner<{ secret_hash: string }>('select secret_hash from share_link where document_id = $1', [doc]);
    expect(rows[0]!.secret_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(await asOwner('select * from share_link'))).not.toContain(secret);
  });

  it('opening the link makes a guest: Shared with you, edits allowed, managing not', async () => {
    const { owner, doc, secret } = await shared('editor');
    const guest = await person('Gus');
    expect((await guest.client.get(`/api/documents/${doc}`)).status).toBe(404); // nothing before the link
    const opened = await guest.client.post('/api/links/open', { doc, secret });
    expect(opened.status).toBe(200);
    expect(contract.CloudDocument.parse(opened.body)).toMatchObject({ id: doc, role: 'guest-edit', space: 'shared' });
    expect(contract.DocumentList.parse((await guest.client.get('/api/shared')).body).documents.map((d) => d.id)).toEqual([doc]);
    expect((await guest.client.upload('PUT', `/api/documents/${doc}/content?base=1`, spriteFile({ noise: true }))).status).toBe(200);
    const welcome = (await RoomClient.join(guest.client, doc)).controls.find((m) => m.type === 'welcome');
    expect(welcome).toMatchObject({ you: { permission: 'edit', name: 'Gus' } });
    for (const [method, path, body] of [
      ['PATCH', `/api/documents/${doc}`, { name: 'Mine' }],
      ['POST', `/api/documents/${doc}/move`, { space: 'me' }],
      ['POST', `/api/documents/${doc}/trash`, {}],
      ['GET', `/api/documents/${doc}/sharing`, undefined],
      ['PUT', `/api/documents/${doc}/link`, { role: 'editor' }],
      ['POST', `/api/documents/${doc}/link/reset`, {}],
    ] as const) {
      expect((await guest.client.request(method, path, body)).status, `${method} ${path}`).toBe(404);
    }
    // A copy goes into the guest's own files.
    const copy = await guest.client.post(`/api/documents/${doc}/duplicate`, {});
    expect(copy.status).toBe(201);
    expect(copy.body).toMatchObject({ space: 'me', role: 'owner' });
    // The owner sees the guest, and lowers them to viewer: their room is closed and they come back watching.
    const info = contract.Sharing.parse((await owner.client.get(`/api/documents/${doc}/sharing`)).body);
    expect(info.guests).toEqual([expect.objectContaining({ userId: guest.id, name: 'Gus', role: 'editor' })]);
    const room = await RoomClient.join(guest.client, doc);
    expect((await owner.client.request('PATCH', `/api/documents/${doc}/guests/${guest.id}`, { role: 'viewer' })).status).toBe(200);
    await room.until(() => room.closed !== null);
    expect((await guest.client.upload('PUT', `/api/documents/${doc}/content?base=2`, spriteFile())).status).toBe(404);
    const watching = await RoomClient.join(guest.client, doc);
    expect(watching.controls.find((m) => m.type === 'welcome')).toMatchObject({ you: { permission: 'view' } });
    watching.ws.close();
  });

  it('a wrong secret, another file’s secret or a malformed one opens nothing', async () => {
    const a = await shared();
    const b = await shared();
    const guest = await person('Gus');
    const flip = (s: string) => (s[0] === 'A' ? 'B' : 'A') + s.slice(1);
    for (const body of [{ doc: a.doc, secret: flip(a.secret) }, { doc: a.doc, secret: b.secret }, { doc: b.doc, secret: a.secret }]) {
      expect((await guest.client.post('/api/links/open', body)).status).toBe(404);
    }
    for (const body of [{ doc: a.doc, secret: 'short' }, { doc: a.doc }, { doc: 'x', secret: a.secret }, { doc: a.doc, secret: a.secret, role: 'editor' }]) {
      expect((await guest.client.post('/api/links/open', body)).status, JSON.stringify(body)).toBe(400);
    }
    expect((await guest.client.get('/api/shared')).body.documents).toEqual([]);
  });

  it('resetting or removing the link throws everyone who came by it out, at once', async () => {
    const { owner, doc, secret } = await shared();
    const guest = await person('Gus');
    await guest.client.post('/api/links/open', { doc, secret });
    const room = await RoomClient.join(guest.client, doc);
    const reset = contract.LinkAnswer.parse((await owner.client.post(`/api/documents/${doc}/link/reset`)).body);
    await room.until(() => room.closed !== null);
    expect(room.closed?.code).toBe(contract.ROOM_CLOSE.ACCESS);
    expect((await guest.client.get(`/api/documents/${doc}`)).status).toBe(404);
    expect((await guest.client.post('/api/links/open', { doc, secret })).status).toBe(404); // the old link
    const fresh = secretOf(reset.url!);
    expect((await guest.client.post('/api/links/open', { doc, secret: fresh })).status).toBe(200);
    expect((await owner.client.request('DELETE', `/api/documents/${doc}/link`)).status).toBe(204);
    expect((await guest.client.get(`/api/documents/${doc}`)).status).toBe(404);
    expect((await guest.client.post('/api/links/open', { doc, secret: fresh })).status).toBe(404);
    expect(contract.Sharing.parse((await owner.client.get(`/api/documents/${doc}/sharing`)).body)).toMatchObject({ link: null, guests: [] });
  });

  it('a guest can take a file off their list; a team member opening the link just gets the file', async () => {
    const ana = await person('Ana');
    const bo = await person('Bo');
    const team = await teamOf(ana, [[bo, 'viewer']]);
    const doc = (await uploadNew(ana.client, team, 'Team file')).body.id as string;
    const secret = secretOf((await ana.client.request('PUT', `/api/documents/${doc}/link`, { role: 'editor' })).body.url);
    // Bo is in the team: the link doesn't make him an editor.
    expect((await bo.client.post('/api/links/open', { doc, secret })).body).toMatchObject({ role: 'viewer', space: team });
    expect((await bo.client.get('/api/shared')).body.documents).toEqual([]);
    const gus = await person('Gus');
    await gus.client.post('/api/links/open', { doc, secret });
    expect((await gus.client.post(`/api/documents/${doc}/leave`)).status).toBe(204);
    expect((await gus.client.get('/api/shared')).body.documents).toEqual([]);
    expect((await gus.client.get(`/api/documents/${doc}`)).status).toBe(404);
  });

  it('moving a shared file keeps its guests (their access follows it)', async () => {
    const ana = await person('Ana');
    const team = await teamOf(ana);
    const doc = (await uploadNew(ana.client, team, 'Moving')).body.id as string;
    const secret = secretOf((await ana.client.request('PUT', `/api/documents/${doc}/link`, { role: 'viewer' })).body.url);
    const gus = await person('Gus');
    await gus.client.post('/api/links/open', { doc, secret });
    expect((await ana.client.post(`/api/documents/${doc}/move`, { space: 'me' })).status).toBe(200);
    expect((await gus.client.get(`/api/documents/${doc}`)).body).toMatchObject({ role: 'guest-view' });
    const rows = await asOwner('select team_id, owner_id from document_grant where document_id = $1', [doc]);
    expect(rows[0]).toEqual({ team_id: null, owner_id: ana.id });
  });
});

describe('sharing under row-level security (straight to the database)', () => {
  it('a guest editor can’t move the file, can’t make grants for others or without the link, and sees no links', async () => {
    const owner = await person('Ana');
    const doc = (await uploadNew(owner.client, 'me', 'Hero')).body.id as string;
    const secret = secretOf((await owner.client.request('PUT', `/api/documents/${doc}/link`, { role: 'editor' })).body.url);
    const gus = await person('Gus');
    const eve = await person('Eve');
    await gus.client.post('/api/links/open', { doc, secret });
    // Moving it into his own files: refused by the database itself.
    await expect(asActor(server.db, gus.id, (tx) => tx.execute(sql`update document set owner_id = ${gus.id} where id = ${doc}`))).rejects.toThrow();
    // A grant for someone else, or for himself on another file without its link: refused.
    await expect(asActor(server.db, gus.id, (tx) => tx.execute(sql`insert into document_grant (document_id, user_id, role) values (${doc}, ${eve.id}, 'editor')`))).rejects.toThrow();
    const other = (await uploadNew(owner.client, 'me', 'Private')).body.id as string;
    await expect(asActor(server.db, gus.id, (tx) => tx.execute(sql`insert into document_grant (document_id, user_id, role) values (${other}, ${gus.id}, 'editor')`))).rejects.toThrow();
    // His own grant can't be raised by him; the link's hash is invisible to him.
    const raised = await asActor(server.db, gus.id, (tx) => tx.execute(sql`update document_grant set role = 'editor' where user_id = ${gus.id} returning 1`));
    expect(raised.rows).toEqual([]);
    expect((await asActor(server.db, gus.id, (tx) => tx.execute(sql`select * from share_link`))).rows).toEqual([]);
    // Eve, with nothing, sees nothing.
    expect((await asActor(server.db, eve.id, (tx) => tx.execute(sql`select id from document where id = ${doc}`))).rows).toEqual([]);
    expect((await asActor(server.db, eve.id, (tx) => tx.execute(sql`select * from document_grant`))).rows).toEqual([]);
  });

  it('a link id set without a person shows that one file and nothing else', async () => {
    const owner = await person('Ana');
    const doc = (await uploadNew(owner.client, 'me', 'Shown')).body.id as string;
    const other = (await uploadNew(owner.client, 'me', 'Hidden')).body.id as string;
    await owner.client.request('PUT', `/api/documents/${doc}/link`, { role: 'viewer' });
    const link = (await asOwner<{ id: string }>('select id from share_link where document_id = $1', [doc]))[0]!.id;
    const seen = await server.db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.link_id', ${link}, true)`);
      return (await tx.execute<{ id: string }>(sql`select id from document`)).rows.map((r) => r.id);
    });
    expect(seen).toEqual([doc]);
    expect(seen).not.toContain(other);
  });
});

describe('who a link lets in (GUEST_LINKS)', () => {
  it('off: no links are made and none open', async () => {
    const off = await startTestServer({ GUEST_LINKS: 'off' });
    try {
      const ana = await verifiedUser(off, 'Ana');
      const doc = (await uploadNew(ana.client, 'me', 'Hero')).body.id as string;
      expect((await ana.client.request('PUT', `/api/documents/${doc}/link`, { role: 'viewer' })).status).toBe(403);
      expect((await ana.client.post('/api/links/open', { doc, secret: 'A'.repeat(43) })).status).toBe(404);
      expect((await new Client(off).get('/.well-known/openpixel-cloud')).body.sharing).toEqual({ guestLinks: 'off', email: false });
    } finally {
      await off.close();
    }
  });

  it('anyone: a signed-out visitor with the secret (in a header) sees the saved file, and nothing more', async () => {
    const open = await startTestServer({ GUEST_LINKS: 'anyone' });
    try {
      const ana = await verifiedUser(open, 'Ana');
      const doc = (await uploadNew(ana.client, 'me', 'Hero')).body.id as string;
      const secret = secretOf((await ana.client.request('PUT', `/api/documents/${doc}/link`, { role: 'editor' })).body.url);
      const visitor = new Client(open);
      const meta = await visitor.request('GET', `/api/links/${doc}`, undefined, { [contract.LINK_HEADER]: secret });
      expect(meta.status).toBe(200);
      expect(contract.CloudDocument.parse(meta.body)).toMatchObject({ id: doc, role: 'guest-view', space: 'shared' });
      const bytes = await visitor.request('GET', `/api/links/${doc}/content`, undefined, { [contract.LINK_HEADER]: secret });
      expect(bytes.status).toBe(200);
      expect(bytes.headers.get('x-openpixel-revision')).toBe('1');
      for (const header of [{}, { [contract.LINK_HEADER]: 'A'.repeat(43) }, { [contract.LINK_HEADER]: `${secret}x` }] as Record<string, string>[]) {
        expect((await visitor.request('GET', `/api/links/${doc}`, undefined, header)).status).toBe(404);
      }
      // The link opens only its own file, and a signed-out visitor still can't use the API.
      const other = (await uploadNew(ana.client, 'me', 'Other')).body.id as string;
      expect((await visitor.request('GET', `/api/links/${other}`, undefined, { [contract.LINK_HEADER]: secret })).status).toBe(404);
      expect((await visitor.request('GET', `/api/documents/${doc}`, undefined, { [contract.LINK_HEADER]: secret })).status).toBe(401);
      expect((await visitor.request('POST', `/api/documents/${doc}/ticket`, {}, { [contract.LINK_HEADER]: secret })).status).toBe(401);
      // Reset: the old secret stops working for visitors too.
      await ana.client.post(`/api/documents/${doc}/link/reset`);
      expect((await visitor.request('GET', `/api/links/${doc}`, undefined, { [contract.LINK_HEADER]: secret })).status).toBe(404);
    } finally {
      await open.close();
    }
  });
});
