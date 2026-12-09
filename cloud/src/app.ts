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
import { type Action, type Actor, assertCan, NotFound, type SpaceRole } from './access';
import { type Auth, FRESH_SESSION_SECONDS } from './auth';
import type { Config } from './config';
import * as contract from './contract';
import type { Db } from './db';
import * as documents from './db/repos/documents';
import * as health from './db/repos/health';
import * as invitations from './db/repos/invitations';
import * as limits from './db/repos/limits';
import * as roomRepo from './db/repos/rooms';
import * as teams from './db/repos/teams';
import * as users from './db/repos/users';
import type { RoomEvents } from './collab/relay';
import { personColor, Tickets } from './collab/tickets';
import { inspectFile, NotAnOpenPixelFile } from './files/inspect';
import type { Logger } from './log';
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
}

type Env = { Variables: { actor: Actor; ip: string | undefined } };

/** Every route of our API, with the action it asks can() about. The permission matrix test reads this list: a route
    added without a row there fails CI. */
export const API_ROUTES: { method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; path: string; action: Action }[] = [];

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

export function createApp({ config, db, auth, log, storage, rooms, remoteAddress }: AppDeps): Hono<Env> {
  const app = new Hono<Env>();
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
  app.use('/api/*', (c, next) => (UPLOAD.test(c.req.path) && (c.req.method === 'POST' || c.req.method === 'PUT') ? fileBodies(c, next) : smallBodies(c, next)));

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

  // MARK: Files

  type User = Extract<Actor, { kind: 'user' }>;
  /** The space a request names, with the actor's role there (null: not theirs). */
  const space = async (actor: User, spaceId: string): Promise<{ ref: documents.SpaceRef; role: SpaceRole | null }> => {
    const p = contract.SpaceId.safeParse(spaceId);
    if (!p.success) throw new NotFound();
    if (p.data === 'me') return { ref: { kind: 'personal', ownerId: actor.userId }, role: 'owner' };
    const role = await teams.roleOf(db, actor.userId, p.data);
    return { ref: { kind: 'team', teamId: p.data }, role };
  };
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
  /** The document, after can() said yes to `action` on it; 404 for anything the actor can't see. */
  const loadDoc = async (c: Context, actor: User, action: Action) => {
    const { docId } = docParams(c);
    const doc = await documents.get(db, actor.userId, docId);
    assertCan(actor, action, { kind: 'document', role: doc?.role ?? null });
    return doc!;
  };
  const toDoc = (d: documents.DocumentRow): contract.CloudDocument => ({
    id: d.id,
    space: d.teamId ?? 'me',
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
    const rows = await documents.spacesForActor(db, actor.userId, config.limits.spaceBytes);
    return json(c, contract.SpaceList, {
      spaces: rows.map((r) => ({
        id: r.space.kind === 'personal' ? 'me' : r.space.teamId,
        kind: r.space.kind,
        name: r.name,
        role: r.role,
        usedBytes: r.usedBytes,
        limitBytes: r.limitBytes,
      })),
    });
  });

  for (const [path, trash] of [['/api/spaces/:spaceId/documents', false], ['/api/spaces/:spaceId/trash', true]] as const) {
    route('GET', path, 'doc.list', async (c, actor) => {
      const s = await space(actor, c.req.param('spaceId') ?? '');
      assertCan(actor, 'doc.list', { kind: 'space', role: s.role });
      return json(c, contract.DocumentList, { documents: (await documents.list(db, actor.userId, s.ref, trash)).map(toDoc) });
    });
  }

  route('POST', '/api/spaces/:spaceId/documents', 'doc.create', async (c, actor) => {
    const s = await space(actor, c.req.param('spaceId') ?? '');
    assertCan(actor, 'doc.create', { kind: 'space', role: s.role });
    const { name } = query(c, contract.CreateQuery);
    const file = await upload(c, actor);
    const id = randomUUID();
    const doc = await saving(id, content(id, file), (ct) =>
      documents.create(db, actor.userId, { id, space: s.ref, name, kind: file.kind, content: ct, defaultLimit: config.limits.spaceBytes }),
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
      documents.write(db, actor.userId, { id: doc.id, base, kind: file.kind, content: ct, defaultLimit: config.limits.spaceBytes }),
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
    assertCan(actor, 'doc.create', { kind: 'space', role: to.role });
    const done = await documents.move(db, actor.userId, doc.id, to.ref, config.limits.spaceBytes);
    if (!done) throw new NotFound();
    rooms?.revoke(doc.id);
    return json(c, contract.CloudDocument, toDoc(done));
  });

  route('POST', '/api/documents/:docId/duplicate', 'doc.read', async (c, actor) => {
    const doc = await loadDoc(c, actor, 'doc.read');
    const want = await body(c, contract.DuplicateBody);
    const to = await space(actor, want.space ?? doc.teamId ?? 'me');
    assertCan(actor, 'doc.create', { kind: 'space', role: to.role });
    const { bytes, rev } = await readRevision(actor, doc.id, 'head');
    const id = randomUUID();
    const name = want.name ?? `${doc.name.slice(0, 190)} copy`;
    const made = await saving(id, content(id, { bytes, sha256: rev.sha256 }), (ct) =>
      documents.create(db, actor.userId, { id, space: to.ref, name, kind: doc.kind, content: ct, defaultLimit: config.limits.spaceBytes, action: 'doc.duplicated' }),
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
    const done = await documents.restoreRevision(db, actor.userId, { id: doc.id, base, number, defaultLimit: config.limits.spaceBytes });
    if (!done) throw new NotFound();
    rooms?.contentChanged(doc.id);
    return json(c, contract.CloudDocument, toDoc(done));
  });

  // A ticket into the document's live room (src/collab/relay.ts): five minutes, renewed by the app while it is in.
  route('POST', '/api/documents/:docId/ticket', 'room.join', async (c, actor) => {
    const { docId } = docParams(c);
    const a = await roomRepo.access(db, actor.userId, docId);
    assertCan(actor, 'room.join', { kind: 'document', role: a?.role ?? null });
    if (a!.deleted) throw new HttpError(409, 'the file is in the trash');
    if (!(await limits.hit(db, limits.limitKey('ticket', actor.userId), 3600, 600))) throw new HttpError(429, 'too many tickets, try again later');
    const me = await users.me(db, actor.userId);
    if (!me) throw new NotFound();
    const permission = a!.role === 'viewer' ? 'view' : 'edit';
    const expires = Date.now() + contract.ROOM_LIMITS.ticketSeconds * 1000;
    const you = { id: actor.userId, name: me.name.trim().slice(0, 200) || 'Someone', color: personColor(actor.userId) };
    const ticket = tickets.sign({ doc: a!.id, epoch: a!.epoch, perm: permission, user: you.id, name: you.name, color: you.color, exp: expires });
    const url = new URL('/api/rooms', config.publicUrl);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    return json(c, contract.Ticket, { ticket, expiresAt: new Date(expires).toISOString(), url: url.href, permission, you });
  });

  route('POST', '/api/documents/:docId/versions', 'version.create', async (c, actor) => {
    const doc = await loadDoc(c, actor, 'version.create');
    const { revision, name } = await body(c, contract.NameVersionBody);
    if (!(await documents.nameVersion(db, actor.userId, doc.id, revision, name))) throw new NotFound();
    return json(c, contract.RevisionList, { revisions: ((await documents.revisions(db, actor.userId, doc.id)) ?? []).map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })) });
  });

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

  app.notFound((c) => c.json({ error: 'not found' }, 404));
  app.onError((err, c) => {
    if (err instanceof NotFound) return c.json({ error: 'not found' }, 404);
    if (err instanceof BadRequest) return c.json({ error: err.message.slice(0, 500) }, 400);
    if (err instanceof HttpError) return c.json({ error: err.message.slice(0, 500) }, err.status);
    if (err instanceof NotAnOpenPixelFile) return c.json({ error: err.message.slice(0, 500) }, 422);
    if (err instanceof documents.Conflict) return c.json(contract.Conflict.parse({ error: 'conflict', document: toDoc(err.current) }), 409);
    if (err instanceof documents.InTrash) return c.json({ error: 'the file is in the trash; restore it first' }, 409);
    if (err instanceof documents.QuotaExceeded) return c.json({ error: 'not enough storage left for this file' }, 507);
    log.error('request failed', { path: c.req.path, method: c.req.method, error: err });
    return c.json({ error: 'internal error' }, 500);
  });
  return app;
}

export class HttpError extends Error {
  constructor(
    readonly status: 409 | 413 | 415 | 429,
    message: string,
  ) {
    super(message);
    this.name = 'HttpError';
  }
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
  });
}
