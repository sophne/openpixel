/* The HTTP server: Better Auth under /api/auth, our API under /api, health and discovery at the top.
   Order of the checks every request passes (each has a test):
   1. security headers on every answer; bodies capped;
   2. the client's address worked out from what can't be forged (src/net.ts) and handed to Better Auth;
   3. a request with both a session cookie and a bearer token is refused (the browser and the app never mix them);
   4. a cookie-carrying change must come from PUBLIC_URL's own origin (CSRF);
   5. the session becomes an Actor, and every route asks can() before it touches anything. */
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { getConnInfo } from '@hono/node-server/conninfo';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { type Action, type Actor, assertCan, assertCanWithPlan, NotFound, PlanRequired, roomPermission, type SpaceRole } from './access';
import { Billing, BillingError, createStripe } from './billing';
import { Plans, seatsUsed, type SpacePlan, takesSeat } from './billing/plans';
import { type Auth, FRESH_SESSION_SECONDS } from './auth';
import type { Config } from './config';
import * as contract from './contract';
import type { Db } from './db';
import * as audit from './db/repos/audit';
import * as documents from './db/repos/documents';
import * as health from './db/repos/health';
import * as invitations from './db/repos/invitations';
import * as limits from './db/repos/limits';
import * as roomRepo from './db/repos/rooms';
import * as sharing from './db/repos/sharing';
import * as teams from './db/repos/teams';
import * as users from './db/repos/users';
import type { RoomEvents } from './collab/relay';
import { personColor, Tickets } from './collab/tickets';
import { inspectFile, NotAnOpenPixelFile } from './files/inspect';
import type { Logger } from './log';
import type { Mailer } from './mail';
import { readWebApp, type WebApp, webCsp } from './web';
import { CLIENT_IP_HEADER, clientIp } from './net';
import { STATIC_FILES } from './static';
import { objectKey, type Storage } from './storage';
import { API_VERSION } from './version';

export interface AppDeps {
  config: Config;
  db: Db;
  auth: Auth;
  log: Logger;
  storage: Storage;
  /** The live rooms (src/collab/relay.ts), told when access or content changes; absent: no rooms (app tests). */
  rooms?: RoomEvents;
  /** The connection's own address (tests on app.request() have none). */
  remoteAddress?: (c: Context) => string | undefined;
  /** Sends invitations (without SMTP_URL it writes them to the log). Absent: nothing is sent (app tests). */
  mailer?: Mailer;
  /** The web editor's files (src/web.ts); absent: read from WEB_DIR when set. */
  web?: WebApp | null;
  /** What each space's plan allows (src/billing/plans.ts); absent: made here. The relay must use the same rules. */
  plans?: Plans;
  /** Stripe (src/billing): absent: made from the settings when billing is on. Tests pass one on a stand-in Stripe. */
  billing?: Billing | null;
}

type Env = { Variables: { actor: Actor; ip: string | undefined } };

/** Every route of our API, with the action it asks can() about. The permission matrix test reads this list: a route
    added without a row there fails CI. */
export const API_ROUTES: { method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; path: string; action: Action }[] = [];

/** Where Stripe sends its events (billing on). */
export const WEBHOOK_PATH = '/api/billing/webhook';

/** The two routes that take a file's bytes (everything else takes JSON of at most 64 KB). */
const UPLOAD = /^\/api\/(spaces\/[^/]+\/documents|documents\/[^/]+\/content)$/;

const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
/** Better Auth's "go here afterwards" parameters. */
const REDIRECT_KEYS = ['callbackURL', 'callbackUrl', 'redirectTo', 'errorCallbackURL', 'newUserCallbackURL', 'redirect_uri'] as const;

/** A path on this server ("/x", not "//x") or an absolute address on its own origin. */
export function sameOriginTarget(value: string, origin: string): boolean {
  if (value.startsWith('/') && !value.startsWith('//') && !value.startsWith('/\\')) return true;
  try {
    return new URL(value).origin === origin;
  } catch {
    return false;
  }
}
const SESSION_COOKIE = /(?:^|;\s*)(?:__Secure-|__Host-)?openpixel\.session_token=/;

const json = (c: Context, schema: z.ZodType, body: unknown, status: 200 | 201 = 200) => c.json(schema.parse(body) as object, status);
/** A name as it may appear in an email: one line, no control characters. */
const plain = (s: string) => s.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').trim().slice(0, 100);

export function createApp({ config, db, auth, log, storage, rooms, remoteAddress, mailer, web: webApp, plans: givenPlans, billing: givenBilling }: AppDeps): Hono<Env> {
  const app = new Hono<Env>();
  const plans = givenPlans ?? new Plans(config, db);
  const billing = givenBilling !== undefined ? givenBilling : config.billing.enabled ? new Billing(config, db, createStripe(config), plans, log) : null;
  if (config.billing.enabled && !billing) throw new Error('billing is on but no billing was given');
  const tickets = new Tickets(config.authSecret);
  const peer = remoteAddress ?? ((c: Context) => {
    try {
      return getConnInfo(c).remote.address;
    } catch {
      return undefined;
    }
  });

  // 1. Headers. JSON answers never render, so the CSP denies everything; the device page sets its own.
  app.use('*', async (c, next) => {
    await next();
    const h = c.res.headers;
    h.set('X-Content-Type-Options', 'nosniff');
    h.set('Referrer-Policy', 'no-referrer');
    h.set('X-Frame-Options', 'DENY');
    h.set('Cross-Origin-Opener-Policy', 'same-origin');
    h.set('Cross-Origin-Resource-Policy', 'same-origin');
    if (!h.has('Content-Security-Policy')) h.set('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
    if (config.secureCookies) h.set('Strict-Transport-Security', 'max-age=63072000; includeSubDomains');
    if (c.req.path.startsWith('/api/')) h.set('Cache-Control', 'no-store');
  });
  // A body refused half-read leaves the rest on the connection: close it, so the client doesn't reuse it.
  const tooLarge = (c: Context, error: string) => c.json({ error }, 413, { Connection: 'close' });
  const smallBodies = bodyLimit({ maxSize: 64 * 1024, onError: (c) => tooLarge(c, 'request too large') });
  const fileBodies = bodyLimit({ maxSize: config.limits.maxFileBytes, onError: (c) => tooLarge(c, `files may be at most ${Math.floor(config.limits.maxFileBytes / 1048576)} MB`) });
  const webhookBodies = bodyLimit({ maxSize: 512 * 1024, onError: (c) => tooLarge(c, 'request too large') });
  app.use('/api/*', (c, next) => {
    if (c.req.path === WEBHOOK_PATH && c.req.method === 'POST') return webhookBodies(c, next);
    return UPLOAD.test(c.req.path) && (c.req.method === 'POST' || c.req.method === 'PUT') ? fileBodies(c, next) : smallBodies(c, next);
  });

  // 2. The client's address.
  app.use('*', async (c, next) => {
    c.set('ip', clientIp(peer(c), c.req.header('x-forwarded-for') ?? null, config.trustProxyHops));
    await next();
  });

  // 3 and 4. Cookies and bearer tokens never together; cookie-carrying changes only from our own origin.
  app.use('/api/*', async (c, next) => {
    const cookie = c.req.header('cookie') ?? '';
    const hasSessionCookie = SESSION_COOKIE.test(cookie);
    const hasBearer = /^bearer\s/i.test(c.req.header('authorization') ?? '');
    if (hasSessionCookie && hasBearer) return c.json({ error: 'send a session cookie or a bearer token, not both' }, 400);
    if (cookie && UNSAFE.has(c.req.method)) {
      const origin = c.req.header('origin');
      const site = c.req.header('sec-fetch-site');
      const sameOrigin = origin !== undefined ? origin === config.origin : site === 'same-origin';
      if (!sameOrigin) return c.json({ error: 'cross-site request refused' }, 403);
    }
    await next();
  });

  // Better Auth. Its own rate limits read CLIENT_IP_HEADER, which only we set.
  app.on(['GET', 'POST'], '/api/auth/*', async (c) => {
    const path = c.req.path.slice('/api/auth'.length);
    const raw = c.req.method === 'GET' ? '' : await c.req.text();
    let body: Record<string, unknown> | null = null;
    try {
      const parsed: unknown = raw ? JSON.parse(raw) : null;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) body = parsed as Record<string, unknown>;
    } catch {
      // Not JSON: Better Auth answers it.
    }
    // Where Better Auth would send the browser afterwards (with a token in the address, for a reset) must be this
    // server: an emailed link may never forward anyone, or their token, to another site.
    const query = new URL(c.req.url).searchParams;
    for (const key of REDIRECT_KEYS) {
      for (const value of [body?.[key], query.get(key)]) {
        if (value === undefined || value === null) continue;
        if (typeof value !== 'string' || !sameOriginTarget(value, config.origin)) return c.json({ error: `${key} must be on this server` }, 400);
      }
    }
    // Who may make an account (SIGNUPS). Social sign-ups are held back by Better Auth (disableImplicitSignUp).
    if (path === '/sign-up/email' && c.req.method === 'POST') {
      if (config.signups === 'closed') return c.json({ error: 'Sign-up is closed on this server.' }, 403);
      if (config.signups === 'invite') {
        const email = typeof body?.email === 'string' ? body.email : '';
        if (!(await invitations.hasPendingFor(db, email))) return c.json({ error: 'Sign-up on this server needs an invitation.' }, 403);
      }
    }
    // Per account, next to Better Auth's per address: guessing one person's password from many addresses.
    if (path === '/sign-in/email' && c.req.method === 'POST' && typeof body?.email === 'string') {
      const ok = await limits.hit(db, limits.limitKey('sign-in', body.email.trim().toLowerCase()), 15 * 60, 10);
      if (!ok) return c.json({ error: 'too many attempts, try again later' }, 429);
    }
    // Approving a device code hands out a long-lived session: only from a session signed in within 10 minutes.
    if (path === '/device/approve' && c.req.method === 'POST') {
      const s = await auth.api.getSession({ headers: c.req.raw.headers });
      if (!s) return c.json({ error: 'sign in first' }, 401);
      if (Date.now() - new Date(s.session.createdAt).getTime() > FRESH_SESSION_SECONDS * 1000) {
        return c.json({ error: 'sign in again to approve a device' }, 403);
      }
    }
    const headers = new Headers(c.req.raw.headers);
    headers.delete(CLIENT_IP_HEADER);
    const ip = c.get('ip');
    if (ip) headers.set(CLIENT_IP_HEADER, ip);
    // The desktop app (or any program) signs in with no cookie and no Origin, but Node's fetch adds
    // Sec-Fetch-Mode, which Better Auth takes for a browser hiding its Origin. A browser sends Origin on every POST
    // and Sec-Fetch-Site on every request, so a request with neither is not a browser's; and without a cookie there
    // is no session for a forged one to use. Such a request loses its Fetch Metadata, so Better Auth treats it as the
    // program it is. A browser's request (login CSRF: a cross-site form) keeps its headers and is checked.
    if (!headers.has('cookie') && !headers.has('origin') && !headers.has('referer') && !headers.has('sec-fetch-site')) {
      for (const h of ['sec-fetch-mode', 'sec-fetch-dest', 'sec-fetch-user']) headers.delete(h);
    }
    const res = await auth.handler(new Request(c.req.url, { method: c.req.method, headers, ...(c.req.method === 'GET' ? {} : { body: raw }) }));
    // The device-code grant hands out the bare session token, but bearer tokens must be signed (requireSignature):
    // sign it the way Better Auth signs its session cookie, so the app gets the same kind of token as a sign-in.
    if (path === '/device/token' && res.status === 200) {
      const data = (await res.clone().json().catch(() => null)) as { access_token?: unknown } | null;
      if (data && typeof data.access_token === 'string' && !data.access_token.includes('.')) {
        const signed = `${data.access_token}.${createHmac('sha256', config.authSecret).update(data.access_token).digest('base64')}`;
        const out = new Headers(res.headers);
        out.delete('content-length');
        return new Response(JSON.stringify({ ...data, access_token: signed }), { status: 200, headers: out });
      }
    }
    return res;
  });

  // 5. Who is asking.
  app.use('/api/*', async (c, next) => {
    const s = await auth.api.getSession({ headers: c.req.raw.headers }).catch(() => null);
    if (s?.user) c.set('actor', { kind: 'user', userId: s.user.id, serverAdmin: await users.isServerAdmin(db, s.user.id) });
    else c.set('actor', { kind: 'anonymous' });
    await next();
  });

  const signedIn = (c: Context<Env>) => {
    const a = c.get('actor');
    return a.kind === 'user' ? a : null;
  };
  const route = (method: (typeof API_ROUTES)[number]['method'], path: string, action: Action, handler: (c: Context<Env>, actor: Extract<Actor, { kind: 'user' }>) => Promise<Response>) => {
    API_ROUTES.push({ method, path, action });
    app.on(method, path, async (c) => {
      const actor = signedIn(c);
      if (!actor) return c.json({ error: 'sign in first' }, 401);
      return handler(c, actor);
    });
  };
  /** A route anyone may call, signed in or not (the handler asks can() itself). */
  const publicRoute = (method: (typeof API_ROUTES)[number]['method'], path: string, action: Action, handler: (c: Context<Env>, actor: Actor) => Promise<Response>) => {
    API_ROUTES.push({ method, path, action });
    app.on(method, path, (c) => handler(c, c.get('actor')));
  };
  API_ROUTES.length = 0;

  const teamParams = (c: Context) => {
    const p = contract.TeamParams.safeParse(c.req.param());
    if (!p.success) throw new NotFound();
    return p.data;
  };
  const body = async <T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T>> => {
    const raw = await c.req.json().catch(() => undefined);
    const p = schema.safeParse(raw);
    if (!p.success) throw new BadRequest(p.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '));
    return p.data;
  };

  /** A team as can() sees it: the actor's role there, and whether its plan lets it collaborate. */
  const teamResource = async (actor: Extract<Actor, { kind: 'user' }>, teamId: string) => ({
    kind: 'team' as const,
    teamId,
    role: await teams.roleOf(db, actor.userId, teamId),
    collab: (await plans.team(teamId)).collab,
  });

  route('GET', '/api/me', 'account.read', async (c, actor) => {
    assertCan(actor, 'account.read', { kind: 'self' });
    const me = await users.me(db, actor.userId);
    if (!me) throw new NotFound();
    return json(c, contract.Me, me);
  });

  route('GET', '/api/teams', 'team.list', async (c, actor) => {
    assertCan(actor, 'team.list', { kind: 'self' });
    return json(c, contract.TeamList, { teams: await teams.listForActor(db, actor.userId) });
  });

  route('POST', '/api/teams', 'team.create', async (c, actor) => {
    assertCan(actor, 'team.create', { kind: 'self' });
    const { name } = await body(c, contract.CreateTeamBody);
    return json(c, contract.Team, await teams.create(db, actor.userId, name), 201);
  });

  route('GET', '/api/teams/:teamId', 'team.read', async (c, actor) => {
    const { teamId } = teamParams(c);
    const team = await teams.getForActor(db, actor.userId, teamId);
    assertCan(actor, 'team.read', { kind: 'team', teamId, role: team?.role ?? null, collab: (await plans.team(teamId)).collab });
    return json(c, contract.Team, team);
  });

  route('GET', '/api/teams/:teamId/members', 'member.list', async (c, actor) => {
    const { teamId } = teamParams(c);
    assertCan(actor, 'member.list', await teamResource(actor, teamId));
    return json(c, contract.MemberList, { members: await teams.membersForActor(db, actor.userId, teamId) });
  });

  type User = Extract<Actor, { kind: 'user' }>;
  const memberParams = (c: Context) => {
    const p = contract.MemberParams.safeParse(c.req.param());
    if (!p.success) throw new NotFound();
    return p.data;
  };

  route('PATCH', '/api/teams/:teamId', 'team.update', async (c, actor) => {
    const { teamId } = teamParams(c);
    assertCan(actor, 'team.update', await teamResource(actor, teamId));
    const { name } = await body(c, contract.UpdateTeamBody);
    const team = await teams.rename(db, actor.userId, teamId, name);
    if (!team) throw new NotFound();
    await audit.record(db, actor.userId, { action: 'team.renamed', teamId });
    return json(c, contract.Team, team);
  });

  route('DELETE', '/api/teams/:teamId', 'team.delete', async (c, actor) => {
    const { teamId } = teamParams(c);
    assertCan(actor, 'team.delete', await teamResource(actor, teamId));
    if (plans.billing && (await plans.team(teamId)).collab) throw new HttpError(409, 'The team still has a plan: cancel it in Manage billing first.');
    if ((await teams.remove(db, actor.userId, teamId)) === 'has-files') throw new HttpError(409, 'The team still has files (the trash counts too). Move or delete them first.');
    await audit.record(db, actor.userId, { action: 'team.deleted', teamId });
    return c.body(null, 204);
  });

  route('PATCH', '/api/teams/:teamId/members/:userId', 'member.setRole', async (c, actor) => {
    const { teamId, userId } = memberParams(c);
    assertCan(actor, 'member.setRole', await teamResource(actor, teamId));
    const { role } = await body(c, contract.SetRoleBody);
    const done = await teams.setRole(db, plans, teamId, userId, role);
    if (done === 'no-seat') throw new HttpError(402, NO_SEAT);
    if (!done) throw new NotFound();
    rooms?.revokeUser(userId);
    await audit.record(db, actor.userId, { action: 'member.role', teamId, detail: { user: userId, role } });
    return json(c, contract.MemberList, { members: await teams.membersForActor(db, actor.userId, teamId) });
  });

  route('DELETE', '/api/teams/:teamId/members/:userId', 'member.remove', async (c, actor) => {
    const { teamId, userId } = memberParams(c);
    assertCan(actor, 'member.remove', await teamResource(actor, teamId));
    if (!(await teams.removeMember(db, teamId, userId))) throw new NotFound();
    rooms?.revokeUser(userId);
    await audit.record(db, actor.userId, { action: 'member.removed', teamId, detail: { user: userId } });
    return c.body(null, 204);
  });

  route('POST', '/api/teams/:teamId/leave', 'team.leave', async (c, actor) => {
    const { teamId } = teamParams(c);
    assertCan(actor, 'team.leave', await teamResource(actor, teamId));
    if (!(await teams.removeMember(db, teamId, actor.userId))) throw new NotFound();
    rooms?.revokeUser(actor.userId);
    await audit.record(db, actor.userId, { action: 'member.left', teamId });
    return c.body(null, 204);
  });

  // Invitations: bound to an address, 7 days, once. The link opens the web editor (or the app) to accept it.
  const invitationLink = (id: string) => new URL(`/invite/${id}`, config.publicUrl).href;
  const toInvitation = (i: invitations.InvitationRow): z.infer<typeof contract.TeamInvitation> => ({
    id: i.id,
    email: i.email,
    role: i.role,
    inviter: i.inviter.trim().slice(0, 200) || 'Someone',
    expiresAt: i.expiresAt.toISOString(),
    link: invitationLink(i.id),
  });

  route('GET', '/api/teams/:teamId/invitations', 'invitation.manage', async (c, actor) => {
    const { teamId } = teamParams(c);
    assertCan(actor, 'invitation.manage', await teamResource(actor, teamId));
    return json(c, contract.TeamInvitationList, { invitations: (await invitations.listForTeam(db, teamId)).map(toInvitation) });
  });

  route('POST', '/api/teams/:teamId/invitations', 'member.invite', async (c, actor) => {
    const { teamId } = teamParams(c);
    assertCanWithPlan(actor, 'member.invite', await teamResource(actor, teamId));
    const want = await body(c, contract.InviteBody);
    // Told now rather than when they accept: an editor or admin needs a seat (accepting checks again, under a lock).
    if (takesSeat(want.role)) {
      const { seats } = await plans.team(teamId);
      if (seats !== null && (await seatsUsed(db, teamId)) >= seats) throw new HttpError(402, NO_SEAT);
    }
    if (await teams.hasMemberWithEmail(db, teamId, want.email)) throw new HttpError(409, 'Someone with that email address is already in the team.');
    if (!(await limits.hit(db, limits.limitKey('invite', actor.userId), 86400, 50))) throw new HttpError(429, 'too many invitations today, try again tomorrow');
    const inv = await invitations.create(db, { teamId, email: want.email, role: want.role, inviterId: actor.userId });
    const out = toInvitation(inv);
    let emailed = false;
    if (mailer) {
      // Without SMTP_URL the mailer writes the link to the log; the admin passes it on by hand (the app shows it).
      try {
        await mailer.send({
          to: inv.email,
          subject: `${plain(out.inviter)} invited you to ${plain(inv.teamName)} on OpenPixel`,
          text: `${plain(out.inviter)} invited you to the team “${plain(inv.teamName)}” on OpenPixel Cloud (${config.publicUrl}), as ${inv.role === 'viewer' ? 'a viewer' : `an ${inv.role}`}.\n\nTo join, open:\n${out.link}\n\nThe invitation is for this email address and works for ${invitations.INVITATION_DAYS} days. If you don't know the team, ignore this email.`,
          link: out.link,
        });
        emailed = Boolean(config.mail.smtpUrl);
      } catch (e) {
        log.warn('invitation email not sent', { error: e });
      }
    }
    await audit.record(db, actor.userId, { action: 'member.invited', teamId, detail: { role: inv.role } });
    return json(c, contract.InviteAnswer, { ...out, emailed }, 201);
  });

  route('DELETE', '/api/teams/:teamId/invitations/:invitationId', 'invitation.manage', async (c, actor) => {
    const p = contract.TeamInvitationParams.safeParse(c.req.param());
    if (!p.success) throw new NotFound();
    const { teamId, invitationId } = p.data;
    assertCan(actor, 'invitation.manage', await teamResource(actor, teamId));
    if (!(await invitations.cancel(db, teamId, invitationId))) throw new NotFound();
    await audit.record(db, actor.userId, { action: 'member.invitation-withdrawn', teamId });
    return c.body(null, 204);
  });

  /** The person asking, with a verified address: invitations go to addresses, so only a proven one may see or answer them. */
  const verifiedMe = async (actor: User) => {
    const me = await users.me(db, actor.userId);
    if (!me) throw new NotFound();
    return me;
  };

  route('GET', '/api/invitations', 'invitation.respond', async (c, actor) => {
    assertCan(actor, 'invitation.respond', { kind: 'self' });
    const me = await verifiedMe(actor);
    const list = me.emailVerified ? await invitations.listForEmail(db, me.email) : [];
    return json(c, contract.MyInvitationList, {
      invitations: list.map((i) => ({ id: i.id, team: { id: i.teamId, name: i.teamName }, role: i.role, inviter: i.inviter.trim().slice(0, 200) || 'Someone', expiresAt: i.expiresAt.toISOString() })),
    });
  });

  for (const [path, accept] of [['/api/invitations/:invitationId/accept', true], ['/api/invitations/:invitationId/decline', false]] as const) {
    route('POST', path, 'invitation.respond', async (c, actor) => {
      assertCan(actor, 'invitation.respond', { kind: 'self' });
      const p = contract.InvitationParams.safeParse(c.req.param());
      if (!p.success) throw new NotFound();
      const me = await verifiedMe(actor);
      if (!me.emailVerified) throw new HttpError(403, 'Confirm your email address first: the invitation is for that address.');
      const r = await invitations.respond(db, plans, p.data.invitationId, { id: actor.userId, email: me.email, emailVerified: me.emailVerified }, accept);
      if (!r.ok && r.reason === 'no-plan') throw new HttpError(402, 'The team has no active plan, so it can’t take new members now. Ask its admin.');
      if (!r.ok && r.reason === 'no-seat') throw new HttpError(402, 'The team has no free seat for an editor. Ask its admin to add one.');
      if (!r.ok) throw new NotFound();
      await audit.record(db, actor.userId, { action: accept ? 'member.joined' : 'member.declined', teamId: r.teamId });
      if (!accept) return c.body(null, 204);
      const team = await teams.getForActor(db, actor.userId, r.teamId);
      if (!team) throw new NotFound();
      return json(c, contract.Accepted, { team });
    });
  }

  // MARK: Files

  /** The space a request names, with the actor's role there (null: not theirs) and its plan. */
  const space = async (actor: User, spaceId: string): Promise<{ ref: documents.SpaceRef; role: SpaceRole | null; plan: SpacePlan }> => {
    const p = contract.SpaceId.safeParse(spaceId);
    if (!p.success) throw new NotFound();
    const ref: documents.SpaceRef = p.data === 'me' ? { kind: 'personal', ownerId: actor.userId } : { kind: 'team', teamId: p.data };
    const role: SpaceRole | null = p.data === 'me' ? 'owner' : await teams.roleOf(db, actor.userId, p.data);
    return { ref, role, plan: await plans.space(ref) };
  };
  const spaceResource = (s: { role: SpaceRole | null; plan: SpacePlan }) => ({ kind: 'space' as const, role: s.role, collab: s.plan.collab });
  const docParams = (c: Context) => {
    const p = contract.DocumentParams.safeParse({ docId: c.req.param('docId') });
    if (!p.success) throw new NotFound();
    return p.data;
  };
  const query = <T extends z.ZodType>(c: Context, schema: T): z.infer<T> => {
    const p = schema.safeParse(c.req.query());
    if (!p.success) throw new BadRequest(p.error.issues.map((i) => `${i.path.join('.') || 'query'}: ${i.message}`).join('; '));
    return p.data;
  };
  /** The document and its space's plan, after can() said yes to `action` on it; 404 for anything the actor can't
      see, 402 when only the plan is missing. */
  const loadDoc = async (c: Context, actor: User, action: Action) => {
    const { docId } = docParams(c);
    const doc = await documents.get(db, actor.userId, docId);
    const plan = doc ? await plans.ofDocument(doc) : { collab: false, limitBytes: 0 };
    assertCanWithPlan(actor, action, { kind: 'document', role: doc?.role ?? null, collab: plan.collab });
    return { ...doc!, plan };
  };
  const toDoc = (d: documents.DocumentRow): contract.CloudDocument => ({
    id: d.id,
    space: d.role === 'guest-edit' || d.role === 'guest-view' ? 'shared' : (d.teamId ?? 'me'),
    name: d.name,
    kind: d.kind,
    revision: d.headRevision,
    size: d.size,
    sha256: d.sha256,
    updatedAt: d.updatedAt.toISOString(),
    deletedAt: d.deletedAt?.toISOString() ?? null,
    role: d.role,
  });
  /** An uploaded file's bytes, checked: an OpenPixel file within the size cap. */
  const upload = async (c: Context, actor: User) => {
    if (!(c.req.header('content-type') ?? '').toLowerCase().startsWith('application/octet-stream')) throw new HttpError(415, 'send the file as application/octet-stream');
    if (!(await limits.hit(db, limits.limitKey('upload', actor.userId), 3600, 1200))) throw new HttpError(429, 'too many uploads, try again later');
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    if (bytes.byteLength === 0) throw new BadRequest('the file is empty');
    if (bytes.byteLength > config.limits.maxFileBytes) throw new HttpError(413, 'the file is too large');
    const kind = inspectFile(bytes);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    return { bytes, kind, sha256 };
  };
  const content = (docId: string, file: { bytes: Uint8Array; sha256: string }): documents.Content => {
    const key = objectKey(docId, file.sha256);
    return { key, sha256: file.sha256, size: file.bytes.byteLength, store: () => storage.put(key, file.bytes) };
  };
  /** Runs a save; if it fails after the bytes were stored, they are queued for deletion. */
  const saving = async <T>(docId: string, c: documents.Content, run: (c: documents.Content) => Promise<T>): Promise<T> => {
    let stored = false;
    const tracked = { ...c, store: async () => { await c.store(); stored = true; } };
    try {
      return await run(tracked);
    } catch (e) {
      if (stored) await documents.queueGarbage(db, c.key, docId).catch(() => undefined);
      throw e;
    }
  };
  const fileResponse = (c: Context, bytes: Uint8Array, rev: { number: number; sha256: string }) => {
    c.header('Content-Type', 'application/octet-stream');
    c.header('Content-Disposition', 'attachment');
    c.header('ETag', `"${rev.sha256}"`);
    c.header('X-OpenPixel-Revision', String(rev.number));
    return c.body(bytes as Uint8Array<ArrayBuffer>);
  };
  const readRevision = async (actor: User, docId: string, number: number | 'head') => {
    const rev = await documents.revisionKey(db, actor.userId, docId, number);
    if (!rev) throw new NotFound();
    const bytes = await storage.get(rev.key);
    if (!bytes) throw new Error(`stored file missing for document ${docId} revision ${rev.number}`);
    return { bytes, rev };
  };

  route('GET', '/api/spaces', 'space.list', async (c, actor) => {
    assertCan(actor, 'space.list', { kind: 'self' });
    const rows = await documents.spacesForActor(db, actor.userId);
    const spaces = [];
    for (const r of rows) {
      const plan = await plans.space(r.space);
      spaces.push({
        id: r.space.kind === 'personal' ? 'me' : r.space.teamId,
        kind: r.space.kind,
        name: r.name,
        role: r.role,
        usedBytes: r.usedBytes,
        limitBytes: r.limitBytes ?? plan.limitBytes,
        collab: plan.collab,
      });
    }
    return json(c, contract.SpaceList, { spaces });
  });

  for (const [path, trash] of [['/api/spaces/:spaceId/documents', false], ['/api/spaces/:spaceId/trash', true]] as const) {
    route('GET', path, 'doc.list', async (c, actor) => {
      const s = await space(actor, c.req.param('spaceId') ?? '');
      assertCan(actor, 'doc.list', spaceResource(s));
      return json(c, contract.DocumentList, { documents: (await documents.list(db, actor.userId, s.ref, trash)).map(toDoc) });
    });
  }

  route('POST', '/api/spaces/:spaceId/documents', 'doc.create', async (c, actor) => {
    const s = await space(actor, c.req.param('spaceId') ?? '');
    assertCanWithPlan(actor, 'doc.create', spaceResource(s));
    const { name } = query(c, contract.CreateQuery);
    const file = await upload(c, actor);
    const id = randomUUID();
    const doc = await saving(id, content(id, file), (ct) =>
      documents.create(db, actor.userId, { id, space: s.ref, name, kind: file.kind, content: ct, defaultLimit: s.plan.limitBytes }),
    );
    return json(c, contract.CloudDocument, toDoc(doc), 201);
  });

  route('GET', '/api/documents/:docId', 'doc.read', async (c, actor) => json(c, contract.CloudDocument, toDoc(await loadDoc(c, actor, 'doc.read'))));

  route('GET', '/api/documents/:docId/content', 'doc.read', async (c, actor) => {
    const doc = await loadDoc(c, actor, 'doc.read');
    const { bytes, rev } = await readRevision(actor, doc.id, 'head');
    return fileResponse(c, bytes, rev);
  });

  route('PUT', '/api/documents/:docId/content', 'doc.write', async (c, actor) => {
    const doc = await loadDoc(c, actor, 'doc.write');
    const { base } = query(c, contract.WriteQuery);
    const file = await upload(c, actor);
    const done = await saving(doc.id, content(doc.id, file), (ct) =>
      documents.write(db, actor.userId, { id: doc.id, base, kind: file.kind, content: ct, defaultLimit: doc.plan.limitBytes }),
    );
    if (!done) throw new NotFound();
    rooms?.contentChanged(doc.id);
    return json(c, contract.CloudDocument, toDoc(done));
  });

  route('PATCH', '/api/documents/:docId', 'doc.rename', async (c, actor) => {
    const doc = await loadDoc(c, actor, 'doc.rename');
    const { name } = await body(c, contract.RenameBody);
    const done = await documents.update(db, actor.userId, doc.id, { name });
    if (!done) throw new NotFound();
    return json(c, contract.CloudDocument, toDoc(done));
  });

  route('POST', '/api/documents/:docId/move', 'doc.move', async (c, actor) => {
    const doc = await loadDoc(c, actor, 'doc.move');
    const to = await space(actor, (await body(c, contract.MoveBody)).space);
    // Moving needs both: changing the file, and adding files where it goes.
    assertCanWithPlan(actor, 'doc.create', spaceResource(to));
    const done = await documents.move(db, actor.userId, doc.id, to.ref, to.plan.limitBytes);
    if (!done) throw new NotFound();
    rooms?.revoke(doc.id);
    return json(c, contract.CloudDocument, toDoc(done));
  });

  route('POST', '/api/documents/:docId/duplicate', 'doc.read', async (c, actor) => {
    const doc = await loadDoc(c, actor, 'doc.read');
    const want = await body(c, contract.DuplicateBody);
    const guest = doc.role === 'guest-edit' || doc.role === 'guest-view';
    const to = await space(actor, want.space ?? (guest ? 'me' : (doc.teamId ?? 'me')));
    assertCanWithPlan(actor, 'doc.create', spaceResource(to));
    const { bytes, rev } = await readRevision(actor, doc.id, 'head');
    const id = randomUUID();
    const name = want.name ?? `${doc.name.slice(0, 190)} copy`;
    const made = await saving(id, content(id, { bytes, sha256: rev.sha256 }), (ct) =>
      documents.create(db, actor.userId, { id, space: to.ref, name, kind: doc.kind, content: ct, defaultLimit: to.plan.limitBytes, action: 'doc.duplicated' }),
    );
    return json(c, contract.CloudDocument, toDoc(made), 201);
  });

  for (const [path, trash, action] of [['/api/documents/:docId/trash', true, 'doc.trash'], ['/api/documents/:docId/restore', false, 'doc.restore']] as const) {
    route('POST', path, action, async (c, actor) => {
      const doc = await loadDoc(c, actor, action);
      const done = await documents.update(db, actor.userId, doc.id, { trash });
      if (!done) throw new NotFound();
      if (trash) rooms?.revoke(doc.id);
      return json(c, contract.CloudDocument, toDoc(done));
    });
  }

  route('DELETE', '/api/documents/:docId', 'doc.purge', async (c, actor) => {
    const doc = await loadDoc(c, actor, 'doc.purge');
    const done = await documents.purge(db, actor.userId, doc.id);
    if (done === null) throw new NotFound();
    if (done === false) throw new HttpError(409, 'move the file to the trash first');
    rooms?.revoke(doc.id);
    return c.body(null, 204);
  });

  route('GET', '/api/documents/:docId/revisions', 'version.list', async (c, actor) => {
    const doc = await loadDoc(c, actor, 'version.list');
    const rows = await documents.revisions(db, actor.userId, doc.id);
    if (!rows) throw new NotFound();
    return json(c, contract.RevisionList, { revisions: rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })) });
  });

  const revParams = (c: Context) => {
    const p = contract.RevisionParams.safeParse(c.req.param());
    if (!p.success) throw new NotFound();
    return p.data;
  };

  route('GET', '/api/documents/:docId/revisions/:number/content', 'version.list', async (c, actor) => {
    const doc = await loadDoc(c, actor, 'version.list');
    const { bytes, rev } = await readRevision(actor, doc.id, revParams(c).number);
    return fileResponse(c, bytes, rev);
  });

  route('POST', '/api/documents/:docId/revisions/:number/restore', 'doc.write', async (c, actor) => {
    const doc = await loadDoc(c, actor, 'doc.write');
    const { number } = revParams(c);
    const { base } = await body(c, contract.RestoreRevisionBody);
    const done = await documents.restoreRevision(db, actor.userId, { id: doc.id, base, number, defaultLimit: doc.plan.limitBytes });
    if (!done) throw new NotFound();
    rooms?.contentChanged(doc.id);
    return json(c, contract.CloudDocument, toDoc(done));
  });

  // A ticket into the document's live room (src/collab/relay.ts): five minutes, renewed by the app while it is in.
  route('POST', '/api/documents/:docId/ticket', 'room.join', async (c, actor) => {
    const { docId } = docParams(c);
    const a = await roomRepo.access(db, actor.userId, docId);
    assertCanWithPlan(actor, 'room.join', { kind: 'document', role: a?.role ?? null, collab: a ? (await plans.ofDocument(a)).collab : false });
    if (a!.deleted) throw new HttpError(409, 'the file is in the trash');
    if (!(await limits.hit(db, limits.limitKey('ticket', actor.userId), 3600, 600))) throw new HttpError(429, 'too many tickets, try again later');
    const me = await users.me(db, actor.userId);
    if (!me) throw new NotFound();
    const permission = roomPermission(a!.role);
    const expires = Date.now() + contract.ROOM_LIMITS.ticketSeconds * 1000;
    const you = { id: actor.userId, name: me.name.trim().slice(0, 200) || 'Someone', color: personColor(actor.userId) };
    const ticket = tickets.sign({ doc: a!.id, epoch: a!.epoch, perm: permission, user: you.id, name: you.name, color: you.color, exp: expires });
    const url = new URL('/api/rooms', config.publicUrl);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    return json(c, contract.Ticket, { ticket, expiresAt: new Date(expires).toISOString(), url: url.href, permission, you });
  });

  // MARK: Sharing: a file's link and its guests

  const linksOn = () => {
    if (config.guestLinks === 'off') throw new HttpError(403, 'Share links are switched off on this server.');
  };
  const linkUrl = (docId: string, secret: string) => `${new URL(`/s/${docId}`, config.publicUrl).href}#${secret}`;
  const linkInfo = (l: sharing.LinkRow) => ({ role: l.role, createdAt: l.createdAt.toISOString() });
  /** The document, if the actor runs its space (and it isn't in the trash for changes to its sharing). Widening
      access (doc.share) needs the space's plan; narrowing it (doc.unshare) never does. */
  const sharedDoc = async (c: Context, actor: User, action: 'doc.share' | 'doc.unshare', live = true) => {
    const doc = await loadDoc(c, actor, action);
    if (live && doc.deletedAt) throw new documents.InTrash();
    return doc;
  };
  const sharingOf = async (actor: User, docId: string) => {
    const s = await sharing.sharing(db, actor.userId, docId);
    return {
      link: s.link ? linkInfo(s.link) : null,
      guests: s.guests.map((g) => ({ userId: g.userId, name: g.name.trim().slice(0, 200) || 'Someone', role: g.role, since: g.since.toISOString() })),
      guestLinks: config.guestLinks,
    };
  };

  route('GET', '/api/documents/:docId/sharing', 'doc.unshare', async (c, actor) => {
    const doc = await sharedDoc(c, actor, 'doc.unshare', false);
    return json(c, contract.Sharing, await sharingOf(actor, doc.id));
  });

  route('PUT', '/api/documents/:docId/link', 'doc.share', async (c, actor) => {
    const doc = await sharedDoc(c, actor, 'doc.share');
    linksOn();
    const { role } = await body(c, contract.LinkBody);
    const r = await sharing.setLink(db, actor.userId, doc.id, role);
    if (!r) throw new NotFound();
    rooms?.revoke(doc.id);
    if (r.secret) await audit.record(db, actor.userId, { action: 'link.created', teamId: doc.teamId, documentId: doc.id, detail: { role } });
    return json(c, contract.LinkAnswer, { link: linkInfo(r.link), ...(r.secret ? { url: linkUrl(doc.id, r.secret) } : {}) }, r.secret ? 201 : 200);
  });

  route('POST', '/api/documents/:docId/link/reset', 'doc.share', async (c, actor) => {
    const doc = await sharedDoc(c, actor, 'doc.share');
    linksOn();
    const r = await sharing.resetLink(db, actor.userId, doc.id);
    if (!r) throw new NotFound();
    rooms?.revoke(doc.id);
    await audit.record(db, actor.userId, { action: 'link.reset', teamId: doc.teamId, documentId: doc.id });
    return json(c, contract.LinkAnswer, { link: linkInfo(r.link), url: linkUrl(doc.id, r.secret) });
  });

  route('DELETE', '/api/documents/:docId/link', 'doc.unshare', async (c, actor) => {
    const doc = await sharedDoc(c, actor, 'doc.unshare', false);
    if (!(await sharing.removeLink(db, actor.userId, doc.id))) throw new NotFound();
    rooms?.revoke(doc.id);
    await audit.record(db, actor.userId, { action: 'link.removed', teamId: doc.teamId, documentId: doc.id });
    return c.body(null, 204);
  });

  const grantParams = (c: Context) => {
    const p = contract.GrantParams.safeParse(c.req.param());
    if (!p.success) throw new NotFound();
    return p.data;
  };

  route('PATCH', '/api/documents/:docId/guests/:userId', 'doc.unshare', async (c, actor) => {
    const { userId } = grantParams(c);
    const { role } = await body(c, contract.GrantBody);
    // Raising a guest to editor widens access (needs the plan); lowering one doesn't.
    const doc = await sharedDoc(c, actor, role === 'editor' ? 'doc.share' : 'doc.unshare', false);
    if (!(await sharing.setGuestRole(db, actor.userId, doc.id, userId, role))) throw new NotFound();
    rooms?.revoke(doc.id);
    await audit.record(db, actor.userId, { action: 'guest.role', teamId: doc.teamId, documentId: doc.id, detail: { user: userId, role } });
    return json(c, contract.Sharing, await sharingOf(actor, doc.id));
  });

  route('DELETE', '/api/documents/:docId/guests/:userId', 'doc.unshare', async (c, actor) => {
    const doc = await sharedDoc(c, actor, 'doc.unshare', false);
    const { userId } = grantParams(c);
    if (!(await sharing.removeGuest(db, actor.userId, doc.id, userId))) throw new NotFound();
    rooms?.revoke(doc.id);
    await audit.record(db, actor.userId, { action: 'guest.removed', teamId: doc.teamId, documentId: doc.id, detail: { user: userId } });
    return c.body(null, 204);
  });

  // A guest takes a file off their "Shared with you".
  route('POST', '/api/documents/:docId/leave', 'doc.leave', async (c, actor) => {
    const doc = await loadDoc(c, actor, 'doc.leave');
    await sharing.removeGuest(db, actor.userId, doc.id, actor.userId);
    rooms?.revoke(doc.id);
    return c.body(null, 204);
  });

  route('GET', '/api/shared', 'shared.list', async (c, actor) => {
    assertCan(actor, 'shared.list', { kind: 'self' });
    return json(c, contract.DocumentList, { documents: (await sharing.sharedWithMe(db, actor.userId)).map(toDoc) });
  });

  // Opening a share link while signed in: the file joins "Shared with you" (or is just opened, for its own people).
  route('POST', '/api/links/open', 'link.open', async (c, actor) => {
    assertCan(actor, 'link.open', { kind: 'self' });
    const want = await body(c, contract.OpenLinkBody);
    if (config.guestLinks === 'off') throw new NotFound();
    if (!(await limits.hit(db, limits.limitKey('link-open', actor.userId), 3600, 600))) throw new HttpError(429, 'too many tries, try again later');
    const link = await sharing.findLink(db, want.doc, want.secret);
    if (!link) throw new NotFound();
    // Nobody joins by link while the file's space has no plan (its own people still open it from their files).
    if (!(await plans.ofDocument(link)).collab && !(await documents.get(db, actor.userId, want.doc))) throw new PlanRequired('doc.share');
    const r = await sharing.openLink(db, actor.userId, want.doc, link);
    if (!r) throw new NotFound();
    if (r.joined) await audit.record(db, actor.userId, { action: 'guest.joined', teamId: r.doc.teamId, documentId: r.doc.id, detail: { role: link.role } });
    return json(c, contract.CloudDocument, toDoc(r.doc));
  });

  // A signed-out visitor's look at a shared file (GUEST_LINKS=anyone): its last saved version, never live, never
  // changed. The secret travels in a header, never in the address.
  const byLink = async (c: Context<Env>, actor: Actor) => {
    const { docId } = docParams(c);
    const secret = contract.LinkSecret.safeParse(c.req.header(contract.LINK_HEADER) ?? '');
    const ipKey = limits.limitKey('link-view', c.get('ip') ?? 'unknown');
    if (!(await limits.hit(db, ipKey, 3600, 1200))) throw new HttpError(429, 'too many tries, try again later');
    const found = config.guestLinks === 'anyone' && secret.success ? await sharing.findLink(db, docId, secret.data) : null;
    const link = found && (await plans.ofDocument(found)).collab ? found : null;
    assertCan(actor, 'link.view', { kind: 'link', open: link !== null });
    const v = await sharing.viewByLink(db, link!.id, docId);
    if (!v) throw new NotFound();
    return v;
  };

  publicRoute('GET', '/api/links/:docId', 'link.view', async (c, actor) => {
    const v = await byLink(c, actor);
    return json(c, contract.CloudDocument, toDoc({ ...v.doc, role: 'guest-view' }));
  });

  publicRoute('GET', '/api/links/:docId/content', 'link.view', async (c, actor) => {
    const v = await byLink(c, actor);
    const bytes = await storage.get(v.key);
    if (!bytes) throw new Error(`stored file missing for document ${v.doc.id} revision ${v.number}`);
    return fileResponse(c, bytes, { number: v.number, sha256: v.sha256 });
  });

  route('POST', '/api/documents/:docId/versions', 'version.create', async (c, actor) => {
    const doc = await loadDoc(c, actor, 'version.create');
    const { revision, name } = await body(c, contract.NameVersionBody);
    if (!(await documents.nameVersion(db, actor.userId, doc.id, revision, name))) throw new NotFound();
    return json(c, contract.RevisionList, { revisions: ((await documents.revisions(db, actor.userId, doc.id)) ?? []).map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })) });
  });

  // MARK: Plans (billing on: no route exists without a Stripe key)

  if (billing) {
    const teamPlan = async (teamId: string): Promise<z.infer<typeof contract.TeamPlan>> => {
      const p = await plans.team(teamId);
      return {
        status: p.status,
        active: p.collab,
        seats: p.seats ?? 0,
        seatsUsed: await seatsUsed(db, teamId),
        minSeats: plans.minSeats,
        limitBytes: p.limitBytes,
        currentPeriodEnd: p.currentPeriodEnd?.toISOString() ?? null,
        cancelAtPeriodEnd: p.cancelAtPeriodEnd,
      };
    };
    const adminOf = async (c: Context, actor: User) => {
      const { teamId } = teamParams(c);
      assertCan(actor, 'team.billing', await teamResource(actor, teamId));
      return teamId;
    };

    route('GET', '/api/teams/:teamId/plan', 'team.billing', async (c, actor) => json(c, contract.TeamPlan, await teamPlan(await adminOf(c, actor))));

    route('POST', '/api/teams/:teamId/plan/checkout', 'team.billing', async (c, actor) => {
      const teamId = await adminOf(c, actor);
      if (!(await limits.hit(db, limits.limitKey('billing', actor.userId), 3600, 60))) throw new HttpError(429, 'too many tries, try again later');
      const team = await teams.getForActor(db, actor.userId, teamId);
      const url = await billing.checkout(teamId, team?.name ?? 'Team');
      await audit.record(db, actor.userId, { action: 'plan.checkout', teamId });
      return json(c, contract.BillingUrl, { url });
    });

    route('POST', '/api/teams/:teamId/plan/portal', 'team.billing', async (c, actor) => {
      const teamId = await adminOf(c, actor);
      if (!(await limits.hit(db, limits.limitKey('billing', actor.userId), 3600, 60))) throw new HttpError(429, 'too many tries, try again later');
      return json(c, contract.BillingUrl, { url: await billing.portal(teamId) });
    });

    route('PUT', '/api/teams/:teamId/plan/seats', 'team.billing', async (c, actor) => {
      const teamId = await adminOf(c, actor);
      const { seats } = await body(c, contract.SeatsBody);
      if (!(await limits.hit(db, limits.limitKey('billing', actor.userId), 3600, 60))) throw new HttpError(429, 'too many tries, try again later');
      await billing.setSeats(teamId, seats);
      await audit.record(db, actor.userId, { action: 'plan.seats', teamId, detail: { seats } });
      return json(c, contract.TeamPlan, await teamPlan(teamId));
    });

    // Stripe's events: no session, the signature is the proof (src/billing/index.ts).
    app.post(WEBHOOK_PATH, async (c) => {
      const raw = await c.req.text();
      const r = await billing.webhook(raw, c.req.header('stripe-signature'));
      // A plan ended: live rooms in its spaces close, and their people join again as what they may do now.
      if (r.team && r.team.wasCollab && !r.team.collab) rooms?.recheckAll();
      return c.json({ received: true, status: r.status });
    });
  }

  // Health and discovery (no session needed).
  app.get('/ready', async (c) => {
    const ok = (await health.ready(db)) && (await storage.ready());
    return c.json(contract.Ready.parse({ ok }), ok ? 200 : 503);
  });
  app.get('/version', (c) => c.json(contract.Version.parse({ version: config.version, apiVersion: API_VERSION })));
  app.get('/.well-known/openpixel-cloud', (c) => c.json(discovery(config)));

  // The device-code approval page and the password reset page (static: no value from a request is put into HTML).
  for (const [path, file] of Object.entries(STATIC_FILES)) {
    app.get(path, (c) => {
      c.header('Content-Type', file.type);
      c.header('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
      c.header('Cache-Control', 'no-cache');
      return c.body(file.body);
    });
  }

  // The web editor (src/web.ts): its page at its own addresses, its files from a fixed list.
  const web = webApp === undefined ? readWebApp(config.webDir) : webApp;
  if (web) {
    const csp = webCsp(config.origin);
    const page = (c: Context) => {
      c.header('Content-Type', 'text/html; charset=utf-8');
      c.header('Content-Security-Policy', csp);
      c.header('Cache-Control', 'no-cache');
      return c.body(web.index);
    };
    app.get('/', page);
    app.get('/s/:docId', page);
    app.get('/invite/:invitationId', page);
    for (const prefix of ['/assets/*', '/licenses/*']) {
      app.get(prefix, (c) => {
        const f = web.files.get(c.req.path);
        if (!f) return c.json({ error: 'not found' }, 404);
        c.header('Content-Type', f.type);
        c.header('Cache-Control', f.immutable ? 'public, max-age=31536000, immutable' : 'no-cache');
        return c.body(f.body as Uint8Array<ArrayBuffer>);
      });
    }
  }

  app.notFound((c) => c.json({ error: 'not found' }, 404));
  app.onError((err, c) => {
    if (err instanceof NotFound) return c.json({ error: 'not found' }, 404);
    if (err instanceof BadRequest) return c.json({ error: err.message.slice(0, 500) }, 400);
    if (err instanceof HttpError) return c.json({ error: err.message.slice(0, 500) }, err.status);
    if (err instanceof NotAnOpenPixelFile) return c.json({ error: err.message.slice(0, 500) }, 422);
    if (err instanceof documents.Conflict) return c.json(contract.Conflict.parse({ error: 'conflict', document: toDoc(err.current) }), 409);
    if (err instanceof documents.InTrash) return c.json({ error: 'the file is in the trash; restore it first' }, 409);
    if (err instanceof teams.LastAdmin) return c.json({ error: 'A team must keep an admin: make someone else an admin first.' }, 409);
    if (err instanceof documents.QuotaExceeded) return c.json({ error: 'not enough storage left for this file' }, 507);
    if (err instanceof PlanRequired) return c.json({ error: err.message, plan: 'required' }, 402);
    if (err instanceof BillingError) return c.json({ error: err.message }, err.status);
    if (isStripeError(err)) {
      log.warn('stripe refused or did not answer', { path: c.req.path, type: (err as { type?: string }).type, code: (err as { code?: string }).code });
      return c.json({ error: 'The payment service didn’t answer. Try again in a moment.' }, 502);
    }
    log.error('request failed', { path: c.req.path, method: c.req.method, error: err });
    return c.json({ error: 'internal error' }, 500);
  });
  return app;
}

const NO_SEAT = 'Every seat in the team’s plan is taken: add seats in Plan first.';

export class HttpError extends Error {
  constructor(
    readonly status: 402 | 403 | 409 | 413 | 415 | 429,
    message: string,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

/** An error from Stripe's library (its classes all carry a `type` starting with Stripe). */
function isStripeError(e: unknown): boolean {
  const type = e instanceof Error ? (e as unknown as { type?: unknown }).type : undefined;
  return typeof type === 'string' && type.startsWith('Stripe');
}

export class BadRequest extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BadRequest';
  }
}

export function discovery(config: Config): contract.Discovery {
  return contract.Discovery.parse({
    service: 'openpixel-cloud',
    name: config.serverName,
    version: config.version,
    apiVersion: API_VERSION,
    minAppVersion: config.minAppVersion,
    auth: {
      emailPassword: true,
      deviceCode: true,
      twoFactor: true,
      social: contract.SOCIAL_PROVIDERS.filter((p) => config.social[p]),
    },
    signups: config.signups,
    billing: config.billing.enabled,
    limits: { maxFileMb: Math.floor(config.limits.maxFileBytes / 1048576) },
    rooms: true,
    sharing: { guestLinks: config.guestLinks, email: Boolean(config.mail.smtpUrl) },
  });
}
