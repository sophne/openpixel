/* The HTTP server: Better Auth under /api/auth, our API under /api, health and discovery at the top.
   Order of the checks every request passes (each has a test):
   1. security headers on every answer; bodies capped;
   2. the client's address worked out from what can't be forged (src/net.ts) and handed to Better Auth;
   3. a request with both a session cookie and a bearer token is refused (the browser and the app never mix them);
   4. a cookie-carrying change must come from PUBLIC_URL's own origin (CSRF);
   5. the session becomes an Actor, and every route asks can() before it touches anything. */
import { createHmac } from 'node:crypto';
import { getConnInfo } from '@hono/node-server/conninfo';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { type Action, type Actor, assertCan, NotFound } from './access';
import { type Auth, FRESH_SESSION_SECONDS } from './auth';
import type { Config } from './config';
import * as contract from './contract';
import type { Db } from './db';
import * as health from './db/repos/health';
import * as invitations from './db/repos/invitations';
import * as limits from './db/repos/limits';
import * as teams from './db/repos/teams';
import * as users from './db/repos/users';
import type { Logger } from './log';
import { CLIENT_IP_HEADER, clientIp } from './net';
import { STATIC_FILES } from './static';
import { API_VERSION } from './version';

export interface AppDeps {
  config: Config;
  db: Db;
  auth: Auth;
  log: Logger;
  /** The connection's own address (tests on app.request() have none). */
  remoteAddress?: (c: Context) => string | undefined;
}

type Env = { Variables: { actor: Actor; ip: string | undefined } };

/** Every route of our API, with the action it asks can() about. The permission matrix test reads this list: a route
    added without a row there fails CI. */
export const API_ROUTES: { method: 'GET' | 'POST' | 'PATCH' | 'DELETE'; path: string; action: Action }[] = [];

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

export function createApp({ config, db, auth, log, remoteAddress }: AppDeps): Hono<Env> {
  const app = new Hono<Env>();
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
  app.use('/api/*', bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.json({ error: 'request too large' }, 413) }));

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
    assertCan(actor, 'team.read', { kind: 'team', teamId, role: team?.role ?? null });
    return json(c, contract.Team, team);
  });

  route('GET', '/api/teams/:teamId/members', 'member.list', async (c, actor) => {
    const { teamId } = teamParams(c);
    assertCan(actor, 'member.list', { kind: 'team', teamId, role: await teams.roleOf(db, actor.userId, teamId) });
    return json(c, contract.MemberList, { members: await teams.membersForActor(db, actor.userId, teamId) });
  });

  // Health and discovery (no session needed).
  app.get('/ready', async (c) => {
    const ok = await health.ready(db);
    return c.json(contract.Ready.parse({ ok }), ok ? 200 : 503);
  });
  app.get('/version', (c) => c.json(contract.Version.parse({ version: config.version, apiVersion: API_VERSION })));
  app.get('/.well-known/openpixel-cloud', (c) => c.json(discovery(config)));

  // The device-code approval page (static: no value from a request is ever put into HTML).
  for (const [path, file] of Object.entries(STATIC_FILES)) {
    app.get(path, (c) => {
      c.header('Content-Type', file.type);
      c.header('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
      c.header('Cache-Control', 'no-cache');
      return c.body(file.body);
    });
  }

  app.notFound((c) => c.json({ error: 'not found' }, 404));
  app.onError((err, c) => {
    if (err instanceof NotFound) return c.json({ error: 'not found' }, 404);
    if (err instanceof BadRequest) return c.json({ error: err.message.slice(0, 500) }, 400);
    log.error('request failed', { path: c.req.path, method: c.req.method, error: err });
    return c.json({ error: 'internal error' }, 500);
  });
  return app;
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
      social: [...(config.social.github ? ['github' as const] : []), ...(config.social.google ? ['google' as const] : [])],
    },
    signups: config.signups,
    billing: config.billing.enabled,
    limits: { maxFileMb: 32 },
  });
}
