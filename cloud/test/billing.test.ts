/* Phase 5: plans. With billing on (a stand-in Stripe, test/fake-stripe.ts), collaboration is what a team pays for:
   checkout, the webhook (signatures, replays, order, the other mode, other teams), seats under concurrency, a plan
   that ends (rooms close, files read-only, nothing deleted), and the nightly check. With billing off, nothing changes. */
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WEBHOOK_PATH } from '../src/app';
import * as contract from '../src/contract';
import * as invitations from '../src/db/repos/invitations';
import * as teams from '../src/db/repos/teams';
import { entitlement, stripeEvent } from '../src/db/schema/app';
import { invitation, member, user } from '../src/db/schema/auth';
import { FakeStripe, STRIPE_ENV } from './fake-stripe';
import { uploadNew } from './files';
import { startTestServer, type TestServer, uniqueEmail, verifiedUser } from './helpers';
import { RoomClient } from './room-client';

let server: TestServer;
const stripe = new FakeStripe();
beforeAll(async () => {
  await stripe.start();
  server = await startTestServer(STRIPE_ENV, { stripe: stripe.client });
});
afterAll(async () => {
  await server.close();
  await stripe.close();
});

type Person = Awaited<ReturnType<typeof verifiedUser>>;
const person = (name: string) => verifiedUser(server, name);

/** A team made by `admin`, with these others in it. */
async function teamOf(admin: Person, others: [Person, 'admin' | 'editor' | 'viewer'][] = []): Promise<string> {
  const team = (await teams.create(server.db, admin.id, 'Studio')).id;
  if (others.length) await server.db.insert(member).values(others.map(([p, role]) => ({ organizationId: team, userId: p.id, role, createdAt: new Date() })));
  return team;
}

/** Stripe's webhook request: the raw body and its signature, no session, no Origin. */
async function deliver(e: { body: string; signature: string } | { body: string; signature?: string }): Promise<{ status: number; body: any }> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (e.signature) headers['stripe-signature'] = e.signature;
  const res = await fetch(server.url + WEBHOOK_PATH, { method: 'POST', headers, body: e.body });
  return { status: res.status, body: await res.json().catch(() => null) };
}

const customerOf = async (team: string) => (await server.db.select().from(entitlement).where(eq(entitlement.teamId, team)))[0]?.stripeCustomerId;

/** Checkout through the API, then Stripe's subscription and its webhook: the team has a plan of `seats`. */
async function subscribe(admin: Person, team: string, seats = 5) {
  expect((await admin.client.post(`/api/teams/${team}/plan/checkout`)).status).toBe(200);
  const sub = stripe.subscribe((await customerOf(team))!, seats, { metadata: { team_id: team } });
  expect((await deliver(stripe.event('customer.subscription.created', sub))).body.status).toBe('applied');
  return sub;
}

const planOf = async (admin: Person, team: string) => contract.TeamPlan.parse((await admin.client.get(`/api/teams/${team}/plan`)).body);

describe('without a plan (billing on)', () => {
  it('a free account keeps its own files but can’t share, invite or open a room; a team without a plan is read-only', async () => {
    const ana = await person('Ana');
    const bo = await person('Bo');
    const mine = contract.CloudDocument.parse((await uploadNew(ana.client, 'me')).body);
    // Own files: create, write, read, no sharing.
    expect((await ana.client.request('PUT', `/api/documents/${mine.id}/link`, { role: 'viewer' })).status).toBe(402);
    expect((await ana.client.post(`/api/documents/${mine.id}/ticket`)).status).toBe(402);
    const spaces = contract.SpaceList.parse((await ana.client.get('/api/spaces')).body).spaces;
    expect(spaces[0]).toMatchObject({ id: 'me', collab: false, limitBytes: server.config.plans.freeBytes });

    const team = await teamOf(ana, [[bo, 'editor']]);
    const invite = await ana.client.post(`/api/teams/${team}/invitations`, { email: uniqueEmail(), role: 'viewer' });
    expect(invite.status).toBe(402);
    expect(invite.body.plan).toBe('required');
    expect((await uploadNew(ana.client, team)).status).toBe(402);
    // Someone outside the team still gets 404: a plan never says what exists.
    const stranger = await person('Cy');
    expect((await stranger.client.post(`/api/teams/${team}/invitations`, { email: uniqueEmail(), role: 'viewer' })).status).toBe(404);
    expect((await stranger.client.request('PUT', `/api/documents/${mine.id}/link`, { role: 'viewer' })).status).toBe(404);
    // The admin may see the plan, an editor may not.
    expect(await planOf(ana, team)).toMatchObject({ status: null, active: false, seats: 0, seatsUsed: 2, minSeats: 5 });
    expect((await bo.client.get(`/api/teams/${team}/plan`)).status).toBe(404);
  });
});

describe('checkout', () => {
  it('uses the configured price, counts seats on the server (at least 5) and turns on Stripe Tax', async () => {
    const ana = await person('Ana');
    const others = await Promise.all([1, 2, 3, 4, 5, 6].map((i) => person(`E${i}`)));
    const team = await teamOf(ana, others.map((p) => [p, 'editor'] as [Person, 'editor']));
    stripe.calls.length = 0;
    // Whatever the client sends, price and quantity come from the server.
    const r = await ana.client.post(`/api/teams/${team}/plan/checkout`, { price: 'price_cheap', quantity: 1 });
    expect(r.status).toBe(200);
    expect(contract.BillingUrl.parse(r.body).url).toMatch(/^https:\/\/checkout\.stripe\.test\//);
    const session = stripe.calls.find((c) => c.path === '/v1/checkout/sessions')!.params as any;
    expect(session.line_items['0']).toEqual({ price: 'price_team', quantity: '7' });
    expect(session.mode).toBe('subscription');
    expect(session.automatic_tax).toEqual({ enabled: 'true' });
    expect(session.subscription_data.metadata.team_id).toBe(team);
    expect(session.customer).toBe(await customerOf(team));
    // One customer per team, kept: a second checkout reuses it.
    await ana.client.post(`/api/teams/${team}/plan/checkout`);
    expect(stripe.calls.filter((c) => c.path === '/v1/customers')).toHaveLength(1);
  });

  it('only admins; 409 once the team has a plan; a stranger gets 404', async () => {
    const ana = await person('Ana');
    const bo = await person('Bo');
    const team = await teamOf(ana, [[bo, 'editor']]);
    expect((await bo.client.post(`/api/teams/${team}/plan/checkout`)).status).toBe(404);
    expect((await (await person('Cy')).client.post(`/api/teams/${team}/plan/checkout`)).status).toBe(404);
    await subscribe(ana, team);
    expect((await ana.client.post(`/api/teams/${team}/plan/checkout`)).status).toBe(409);
    expect(contract.BillingUrl.parse((await ana.client.post(`/api/teams/${team}/plan/portal`)).body).url).toMatch(/^https:\/\/billing\.stripe\.test\//);
    expect((await bo.client.post(`/api/teams/${team}/plan/portal`)).status).toBe(404);
  });

  it('Stripe unreachable: 502, nothing changes', async () => {
    const ana = await person('Ana');
    const team = await teamOf(ana);
    stripe.down = true;
    try {
      expect((await ana.client.post(`/api/teams/${team}/plan/checkout`)).status).toBe(502);
    } finally {
      stripe.down = false;
    }
    expect((await planOf(ana, team)).active).toBe(false);
  });
});

describe('the webhook', () => {
  it('refuses unsigned, wrongly signed and stale requests', async () => {
    const ana = await person('Ana');
    const team = await teamOf(ana);
    await ana.client.post(`/api/teams/${team}/plan/checkout`);
    const sub = stripe.subscribe((await customerOf(team))!, 5);
    const good = stripe.event('customer.subscription.created', sub);
    expect((await deliver({ body: good.body })).status).toBe(400);
    expect((await deliver(stripe.event('customer.subscription.created', sub, { secret: 'whsec_wrongsecret' }))).status).toBe(400);
    expect((await deliver(stripe.event('customer.subscription.created', sub, { timestamp: Math.floor(Date.now() / 1000) - 600 }))).status).toBe(400);
    // A signature over another body.
    expect((await deliver({ body: good.body.replace('"active"', '"trialing"'), signature: good.signature })).status).toBe(400);
    expect((await planOf(ana, team)).active).toBe(false);
  });

  it('applies what Stripe says now (not the event body); a replay or duplicate changes nothing', async () => {
    const ana = await person('Ana');
    const team = await teamOf(ana);
    await ana.client.post(`/api/teams/${team}/plan/checkout`);
    const sub = stripe.subscribe((await customerOf(team))!, 8, { metadata: { team_id: team } });
    // The body claims 100 seats; Stripe says 8.
    const claimed = { ...sub, items: { ...sub.items, data: [{ ...sub.items.data[0]!, quantity: 100 }] } };
    const e = stripe.event('customer.subscription.updated', claimed);
    expect((await deliver(e)).body.status).toBe('applied');
    expect(await planOf(ana, team)).toMatchObject({ active: true, status: 'active', seats: 8, limitBytes: 8 * server.config.plans.seatBytes });
    stripe.subscriptions.get(sub.id)!.status = 'canceled';
    expect((await deliver(e)).body.status).toBe('duplicate');
    expect((await planOf(ana, team)).active).toBe(true);
  });

  it('the same event twice at once: applied once', async () => {
    const ana = await person('Ana');
    const team = await teamOf(ana);
    await ana.client.post(`/api/teams/${team}/plan/checkout`);
    const sub = stripe.subscribe((await customerOf(team))!, 5);
    const e = stripe.event('customer.subscription.created', sub);
    const answers = await Promise.all([deliver(e), deliver(e), deliver(e)]);
    expect(answers.map((a) => a.body.status).sort()).toEqual(['applied', 'duplicate', 'duplicate']);
    expect(await server.db.select().from(stripeEvent).where(eq(stripeEvent.id, e.id))).toHaveLength(1);
  });

  it('`deleted` before `updated`: the plan ends and stays ended', async () => {
    const ana = await person('Ana');
    const team = await teamOf(ana);
    const sub = await subscribe(ana, team);
    const updated = stripe.event('customer.subscription.updated', { ...sub, status: 'active' });
    stripe.subscriptions.get(sub.id)!.status = 'canceled';
    expect((await deliver(stripe.event('customer.subscription.deleted', { ...sub, status: 'canceled' }))).body.status).toBe('applied');
    expect((await deliver(updated)).body.status).toBe('applied');
    expect(await planOf(ana, team)).toMatchObject({ active: false, status: 'canceled', seats: 0 });
  });

  it('ignores the other mode, unknown customers, and subscriptions naming another team', async () => {
    const ana = await person('Ana');
    const team = await teamOf(ana);
    const other = await teamOf(await person('Bo'));
    await ana.client.post(`/api/teams/${team}/plan/checkout`);
    const sub = stripe.subscribe((await customerOf(team))!, 5);
    expect((await deliver(stripe.event('customer.subscription.created', sub, { livemode: true }))).body.status).toBe('ignored');
    expect((await deliver(stripe.event('customer.subscription.created', stripe.subscribe('cus_nobody', 5)))).body.status).toBe('ignored');
    stripe.subscriptions.get(sub.id)!.metadata = { team_id: other };
    expect((await deliver(stripe.event('customer.subscription.created', sub))).body.status).toBe('ignored');
    expect((await planOf(ana, team)).active).toBe(false);
    expect(await server.db.select().from(entitlement).where(eq(entitlement.teamId, other))).toEqual([]);
    // Events about anything else are stored and ignored.
    expect((await deliver(stripe.event('invoice.paid', { object: 'invoice', id: 'in_1' }))).body.status).toBe('ignored');
  });

  it('Stripe unreachable while applying: 5xx, the event stays new so Stripe sends it again', async () => {
    const ana = await person('Ana');
    const team = await teamOf(ana);
    await ana.client.post(`/api/teams/${team}/plan/checkout`);
    const e = stripe.event('customer.subscription.created', stripe.subscribe((await customerOf(team))!, 5));
    stripe.down = true;
    try {
      expect((await deliver(e)).status).toBeGreaterThanOrEqual(500);
    } finally {
      stripe.down = false;
    }
    expect((await deliver(e)).body.status).toBe('applied');
  });

  it('a past-due plan keeps collaborating while Stripe retries; unpaid ends it', async () => {
    const ana = await person('Ana');
    const team = await teamOf(ana);
    const sub = await subscribe(ana, team);
    stripe.subscriptions.get(sub.id)!.status = 'past_due';
    await deliver(stripe.event('customer.subscription.updated', sub));
    expect((await planOf(ana, team)).active).toBe(true);
    stripe.subscriptions.get(sub.id)!.status = 'unpaid';
    await deliver(stripe.event('customer.subscription.updated', sub));
    expect((await planOf(ana, team)).active).toBe(false);
  });
});

describe('with a plan', () => {
  it('invitations, share links and live rooms work; members joined by invitation pay nothing', async () => {
    const ana = await person('Ana');
    const team = await teamOf(ana);
    await subscribe(ana, team);
    const bo = await person('Bo');
    await server.db.update(user).set({ email: bo.email }).where(eq(user.id, bo.id));
    const inv = await ana.client.post(`/api/teams/${team}/invitations`, { email: bo.email, role: 'editor' });
    expect(inv.status).toBe(201);
    expect((await bo.client.post(`/api/invitations/${inv.body.id}/accept`)).status).toBe(200);
    const doc = contract.CloudDocument.parse((await uploadNew(bo.client, team)).body);
    expect([200, 201]).toContain((await bo.client.request('PUT', `/api/documents/${doc.id}/link`, { role: 'viewer' })).status);
    const room = await RoomClient.join(bo.client, doc.id);
    room.close();
    // Bo's own files collaborate too while Bo holds a seat in a paid team.
    const own = contract.CloudDocument.parse((await uploadNew(bo.client, 'me')).body);
    expect([200, 201]).toContain((await bo.client.request('PUT', `/api/documents/${own.id}/link`, { role: 'viewer' })).status);
    expect(contract.SpaceList.parse((await bo.client.get('/api/spaces')).body).spaces.map((s) => s.collab)).toEqual([true, true]);
  });

  it('seats: editors and admins take one; viewers don’t; the plan never goes below them', async () => {
    const ana = await person('Ana');
    const eds = await Promise.all([1, 2, 3, 4].map((i) => person(`E${i}`)));
    const viewer = await person('V');
    const team = await teamOf(ana, [...eds.map((p) => [p, 'editor'] as [Person, 'editor']), [viewer, 'viewer']]);
    await subscribe(ana, team, 5);
    expect(await planOf(ana, team)).toMatchObject({ seats: 5, seatsUsed: 5 });
    expect((await ana.client.post(`/api/teams/${team}/invitations`, { email: uniqueEmail(), role: 'editor' })).status).toBe(402);
    expect((await ana.client.post(`/api/teams/${team}/invitations`, { email: uniqueEmail(), role: 'viewer' })).status).toBe(201);
    expect((await ana.client.request('PATCH', `/api/teams/${team}/members/${viewer.id}`, { role: 'editor' })).status).toBe(402);
    // Fewer seats than editors and admins, or than 5: refused before Stripe is asked.
    expect((await ana.client.request('PUT', `/api/teams/${team}/plan/seats`, { seats: 4 })).status).toBe(409);
    const more = await ana.client.request('PUT', `/api/teams/${team}/plan/seats`, { seats: 6 });
    expect(more.status).toBe(200);
    expect(contract.TeamPlan.parse(more.body)).toMatchObject({ seats: 6, seatsUsed: 5 });
    expect((await ana.client.request('PATCH', `/api/teams/${team}/members/${viewer.id}`, { role: 'editor' })).status).toBe(200);
    expect((await eds[0]!.client.request('PUT', `/api/teams/${team}/plan/seats`, { seats: 9 })).status).toBe(404);
  });

  it('50 people accepting at once with one seat left: exactly one joins as an editor', async () => {
    const ana = await person('Ana');
    const team = await teamOf(ana);
    await subscribe(ana, team, 5);
    const filler = await Promise.all([1, 2, 3].map((i) => person(`F${i}`)));
    await server.db.insert(member).values(filler.map((p) => ({ organizationId: team, userId: p.id, role: 'editor', createdAt: new Date() })));
    // 50 verified accounts, each with an invitation as an editor.
    const people = Array.from({ length: 50 }, () => ({ id: randomUUID(), email: uniqueEmail('rush'), emailVerified: true }));
    await server.db.insert(user).values(people.map((p) => ({ id: p.id, name: 'Rush', email: p.email, emailVerified: true })));
    const invs = await server.db
      .insert(invitation)
      .values(people.map((p) => ({ organizationId: team, email: p.email, role: 'editor', status: 'pending', expiresAt: new Date(Date.now() + 86400_000), inviterId: ana.id })))
      .returning({ id: invitation.id, email: invitation.email });
    const byEmail = new Map(invs.map((i) => [i.email, i.id]));
    const answers = await Promise.all(people.map((p) => invitations.respond(server.db, server.plans, byEmail.get(p.email)!, p, true)));
    expect(answers.filter((a) => a.ok)).toHaveLength(1);
    expect(answers.filter((a) => !a.ok && a.reason === 'no-seat')).toHaveLength(49);
    expect(await planOf(ana, team)).toMatchObject({ seats: 5, seatsUsed: 5 });
  });

  it('a team with a plan can’t be deleted until it is cancelled', async () => {
    const ana = await person('Ana');
    const team = await teamOf(ana);
    const sub = await subscribe(ana, team);
    expect((await ana.client.request('DELETE', `/api/teams/${team}`)).status).toBe(409);
    stripe.subscriptions.get(sub.id)!.status = 'canceled';
    await deliver(stripe.event('customer.subscription.deleted', sub));
    expect((await ana.client.request('DELETE', `/api/teams/${team}`)).status).toBe(204);
  });
});

describe('when a plan ends', () => {
  it('live rooms close, files are read-only (nothing deleted), links stop working, sharing can still be narrowed', async () => {
    const ana = await person('Ana');
    const bo = await person('Bo');
    const team = await teamOf(ana, [[bo, 'editor']]);
    const sub = await subscribe(ana, team);
    const doc = contract.CloudDocument.parse((await uploadNew(ana.client, team)).body);
    const link = contract.LinkAnswer.parse((await ana.client.request('PUT', `/api/documents/${doc.id}/link`, { role: 'editor' })).body);
    const own = contract.CloudDocument.parse((await uploadNew(bo.client, 'me')).body);
    const room = await RoomClient.join(bo.client, doc.id);

    stripe.subscriptions.get(sub.id)!.status = 'canceled';
    expect((await deliver(stripe.event('customer.subscription.deleted', sub))).body.status).toBe('applied');
    await room.until(() => room.closed !== null);
    expect(room.closed).not.toBeNull();

    // Read-only: reading works, changing doesn't; nothing was deleted.
    expect((await bo.client.download(`/api/documents/${doc.id}/content`)).status).toBe(200);
    expect((await bo.client.upload('PUT', `/api/documents/${doc.id}/content?base=1`, new Uint8Array([1]))).status).toBe(402);
    expect((await uploadNew(ana.client, team)).status).toBe(402);
    expect((await bo.client.post(`/api/documents/${doc.id}/ticket`)).status).toBe(402);
    // Nobody new joins by the link; an admin can still turn it off.
    const cy = await person('Cy');
    expect((await cy.client.post('/api/links/open', { doc: doc.id, secret: new URL(link.url!).hash.slice(1) })).status).toBe(402);
    expect((await ana.client.request('DELETE', `/api/documents/${doc.id}/link`)).status).toBe(204);
    // Bo's own files: still Bo's to change, no longer shareable.
    expect((await bo.client.request('PUT', `/api/documents/${own.id}/link`, { role: 'viewer' })).status).toBe(402);
    expect(contract.SpaceList.parse((await bo.client.get('/api/spaces')).body).spaces.find((s) => s.id === team)).toMatchObject({ collab: false });
  });
});

describe('the nightly check', () => {
  it('finds a checkout whose webhook never came, and a cancellation whose webhook was lost', async () => {
    const ana = await person('Ana');
    const team = await teamOf(ana);
    await ana.client.post(`/api/teams/${team}/plan/checkout`);
    const sub = stripe.subscribe((await customerOf(team))!, 6);
    await server.billing!.reconcile();
    expect(await planOf(ana, team)).toMatchObject({ active: true, seats: 6 });
    stripe.subscriptions.get(sub.id)!.status = 'canceled';
    const report = await server.billing!.reconcile();
    expect(report.ended).toContain(team);
    expect((await planOf(ana, team)).active).toBe(false);
  });
});

describe('billing off (self-hosting)', () => {
  let off: TestServer;
  beforeAll(async () => {
    off = await startTestServer({ PLAN_MAX_EDITORS: '2' });
  });
  afterAll(() => off.close());

  it('no billing routes; everything collaborates; PLAN_MAX_EDITORS limits editors', async () => {
    const ana = await verifiedUser(off, 'Ana');
    const bo = await verifiedUser(off, 'Bo');
    const cy = await verifiedUser(off, 'Cy');
    const team = (await teams.create(off.db, ana.id, 'Studio')).id;
    await off.db.insert(member).values([{ organizationId: team, userId: bo.id, role: 'editor', createdAt: new Date() }, { organizationId: team, userId: cy.id, role: 'viewer', createdAt: new Date() }]);
    expect((await ana.client.get(`/api/teams/${team}/plan`)).status).toBe(404);
    expect((await fetch(off.url + WEBHOOK_PATH, { method: 'POST', body: '{}' })).status).toBe(404);
    expect((await ana.client.get('/api/discovery')).body?.billing ?? false).toBe(false);
    const doc = contract.CloudDocument.parse((await uploadNew(bo.client, team)).body);
    expect([200, 201]).toContain((await bo.client.request('PUT', `/api/documents/${doc.id}/link`, { role: 'viewer' })).status);
    (await RoomClient.join(bo.client, doc.id)).close();
    expect(contract.SpaceList.parse((await ana.client.get('/api/spaces')).body).spaces.every((s) => s.collab)).toBe(true);
    // Two editors and admins (Ana, Bo) already: Cy can't be made one.
    expect((await ana.client.request('PATCH', `/api/teams/${team}/members/${cy.id}`, { role: 'editor' })).status).toBe(402);
    expect((await ana.client.post(`/api/teams/${team}/invitations`, { email: uniqueEmail(), role: 'editor' })).status).toBe(402);
    expect((await ana.client.post(`/api/teams/${team}/invitations`, { email: uniqueEmail(), role: 'viewer' })).status).toBe(201);
  });
});
