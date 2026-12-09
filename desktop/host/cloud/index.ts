/* Settings → Cloud, the app's half: the servers, signing in and out, and the one way the app talks to a server,
   `cloudFetch(serverId, path)`. It runs in the main process; the page only sends `{kind:'cloud', action}` and names
   servers by id. Every answer is checked against the server's own contract (cloud/src/contract) and capped in
   size, redirects are refused (one could carry the token elsewhere), and a token is only ever sent to the exact
   origin it came from. */
import { z } from 'zod';
import * as contract from '../../../cloud/src/contract';
import type { CloudMethod, CloudServices, Platform } from '../platform';
import { OFFICIAL, ServerList, serverOrigin, type CloudServer } from './servers';

/** The API version this app speaks (cloud/src/version.ts API_VERSION). */
export const API_VERSION = 1;
export const DESKTOP_CLIENT_ID = 'openpixel-desktop';
const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';
const LIMITS = { small: 16 * 1024, normal: 256 * 1024, lists: 4 * 1024 * 1024, timeoutMs: 15_000, fileTimeoutMs: 120_000 };
/** Better Auth's signed bearer token: the session token, a dot, its HMAC in base64. */
const TOKEN = /^[A-Za-z0-9_-]{16,256}\.[A-Za-z0-9+/_-]{16,128}={0,2}$/;

export class CloudError extends Error {}

/** Where a plan is bought and managed: Stripe Checkout and Stripe's billing portal. */
const STRIPE_PAGES = new Set(['https://checkout.stripe.com', 'https://billing.stripe.com']);

interface Answer<T> { status: number; data: T; headers: Record<string, string> }
interface Pending { deviceCode: string; expiresAt: number; interval: number; verify: string }

type Body = Record<string, unknown>;
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

/** What the page shows for a server. Never its token. */
export interface ServerView {
  id: string;
  name: string;
  origin: string;
  builtIn: boolean;
  signedIn: boolean;
}

export class CloudHost {
  readonly servers: ServerList;
  private pending = new Map<string, Pending>();
  private platform: Platform;
  private net: CloudServices;

  constructor(platform: Platform, net: CloudServices, newId: () => string = () => crypto.randomUUID()) {
    this.platform = platform;
    this.net = net;
    this.servers = new ServerList(platform.fs, platform.paths, newId, net.builtIn ?? OFFICIAL);
  }

  /** `{kind:'cloud', action, …}` from the page. */
  async handle(action: string, body: Body): Promise<unknown> {
    switch (action) {
      case 'servers':
        return { servers: this.list(), tokensKept: this.net.tokens.persistent, onlyBuiltIn: this.net.onlyBuiltIn === true };
      case 'inspect': {
        // What the page shows before the person agrees to add a server: its name and its address in punycode.
        const origin = serverOrigin(str(body.url) ?? '');
        const d = await this.discover(origin);
        return { origin, name: d.name, version: d.version, signups: d.signups, auth: d.auth, known: !!this.servers.byOrigin(origin) };
      }
      case 'add': {
        const origin = serverOrigin(str(body.url) ?? '');
        if (this.net.onlyBuiltIn && origin !== this.servers.builtIn.origin) throw new CloudError('The web version of OpenPixel works with this server only. Use the app for others.');
        if (body.confirmed !== true && origin !== this.servers.builtIn.origin) throw new CloudError('Adding a server needs the person to confirm it.');
        const d = await this.discover(origin);
        return this.view(this.servers.add(origin, d.name));
      }
      case 'remove': {
        const s = this.server(body);
        if (s.builtIn) throw new CloudError('OpenPixel Cloud is built in and can’t be removed.');
        await this.signOut(s);
        this.servers.remove(s.id);
        return true;
      }
      case 'discover': {
        const s = this.server(body);
        const d = await this.discover(s.origin);
        return { name: d.name, origin: s.origin, version: d.version, signups: d.signups, auth: d.auth };
      }
      case 'signIn':
        return this.signIn(this.server(body), body);
      case 'signUp':
        return this.signUp(this.server(body), body);
      case 'forgotPassword':
        return this.forgotPassword(this.server(body), body);
      case 'deviceStart':
        return this.deviceStart(this.server(body));
      case 'devicePoll':
        return this.devicePoll(this.server(body));
      case 'openVerification': {
        const s = this.server(body);
        const p = this.pending.get(s.id);
        // Only ever the server's own page: never an address the server's answer pointed somewhere else.
        if (!p || new URL(p.verify).origin !== s.origin) return false;
        // "Continue with Google": the page starts that provider's sign-in at once (one of the names it knows).
        const url = new URL(p.verify);
        const provider = str(body.provider);
        if (provider && (contract.SOCIAL_PROVIDERS as readonly string[]).includes(provider)) url.searchParams.set('provider', provider);
        return this.platform.ui.openExternal(url.href);
      }
      case 'signOut':
        await this.signOut(this.server(body));
        return true;
      case 'account':
        return this.account(this.server(body));
      // Files. Ids are checked against the contract before they go into a path.
      case 'spaces':
        return (await this.cloudFetch(this.server(body).origin, '/api/spaces', contract.SpaceList, { auth: true })).data;
      case 'documents': {
        const s = this.server(body);
        const space = spaceId(body.space);
        return (await this.cloudFetch(s.origin, `/api/spaces/${space}/${body.trash === true ? 'trash' : 'documents'}`, contract.DocumentList, { auth: true, maxBytes: LIMITS.lists })).data;
      }
      case 'rename':
        return this.docCall(body, 'PATCH', '', { name: str(body.name) ?? '' });
      case 'move':
        return this.docCall(body, 'POST', '/move', { space: spaceId(body.space) });
      case 'duplicate':
        return this.docCall(body, 'POST', '/duplicate', {}, 201);
      case 'trash':
        return this.docCall(body, 'POST', '/trash', {});
      case 'restore':
        return this.docCall(body, 'POST', '/restore', {});
      case 'purge': {
        const s = this.server(body);
        await this.cloudFetch(s.origin, `/api/documents/${docId(body.doc)}`, z.unknown(), { method: 'DELETE', auth: true, accept: [204], maxBytes: LIMITS.small });
        return true;
      }
      // Teams: the server decides who may (admins for most of it); the page only offers what the role allows.
      case 'teams':
        return (await this.cloudFetch(this.server(body).origin, '/api/teams', contract.TeamList, { auth: true })).data;
      case 'teamCreate':
        return this.call(body, 'POST', '/api/teams', contract.Team, { name: str(body.name) ?? '' }, 201);
      case 'teamRename':
        return this.call(body, 'PATCH', `/api/teams/${uuid(body.team)}`, contract.Team, { name: str(body.name) ?? '' });
      case 'teamDelete':
        return this.call(body, 'DELETE', `/api/teams/${uuid(body.team)}`, null);
      case 'members':
        return this.call(body, 'GET', `/api/teams/${uuid(body.team)}/members`, contract.MemberList);
      case 'memberRole':
        return this.call(body, 'PATCH', `/api/teams/${uuid(body.team)}/members/${uuid(body.user)}`, contract.MemberList, { role: str(body.role) ?? '' });
      case 'memberRemove':
        return this.call(body, 'DELETE', `/api/teams/${uuid(body.team)}/members/${uuid(body.user)}`, null);
      case 'teamLeave':
        return this.call(body, 'POST', `/api/teams/${uuid(body.team)}/leave`, null, {});
      case 'teamInvitations':
        return this.call(body, 'GET', `/api/teams/${uuid(body.team)}/invitations`, contract.TeamInvitationList);
      case 'invite':
        return this.call(body, 'POST', `/api/teams/${uuid(body.team)}/invitations`, contract.InviteAnswer, { email: str(body.email)?.trim() ?? '', role: str(body.role) ?? '' }, 201);
      case 'inviteCancel':
        return this.call(body, 'DELETE', `/api/teams/${uuid(body.team)}/invitations/${uuid(body.invitation)}`, null);
      case 'invitations':
        return this.call(body, 'GET', '/api/invitations', contract.MyInvitationList);
      // A team's plan (servers with billing): its admins see it, buy it and change seats; paying happens on Stripe.
      case 'plan':
        return this.call(body, 'GET', `/api/teams/${uuid(body.team)}/plan`, contract.TeamPlan);
      case 'planSeats':
        return this.call(body, 'PUT', `/api/teams/${uuid(body.team)}/plan/seats`, contract.TeamPlan, { seats: Number(body.seats) });
      case 'planCheckout':
      case 'planPortal': {
        const path = `/api/teams/${uuid(body.team)}/plan/${action === 'planCheckout' ? 'checkout' : 'portal'}`;
        const { url } = (await this.call(body, 'POST', path, contract.BillingUrl, {})) as { url: string };
        // Only ever Stripe's own pages, whatever the server answered.
        if (!STRIPE_PAGES.has(new URL(url).origin)) throw new CloudError('The server answered with a payment page that isn’t Stripe’s.');
        return this.platform.ui.openExternal(url);
      }
      case 'invitationAnswer': {
        const id = uuid(body.invitation);
        return body.accept === true
          ? this.call(body, 'POST', `/api/invitations/${id}/accept`, contract.Accepted, {})
          : this.call(body, 'POST', `/api/invitations/${id}/decline`, null, {});
      }
      // Sharing a file: its link (the secret comes back only when made or reset) and its guests.
      case 'sharing':
        return this.call(body, 'GET', `/api/documents/${docId(body.doc)}/sharing`, contract.Sharing);
      case 'linkSet':
        return this.call(body, 'PUT', `/api/documents/${docId(body.doc)}/link`, contract.LinkAnswer, { role: str(body.role) ?? '' }, [200, 201]);
      case 'linkReset':
        return this.call(body, 'POST', `/api/documents/${docId(body.doc)}/link/reset`, contract.LinkAnswer, {});
      case 'linkRemove':
        return this.call(body, 'DELETE', `/api/documents/${docId(body.doc)}/link`, null);
      case 'guestRole':
        return this.call(body, 'PATCH', `/api/documents/${docId(body.doc)}/guests/${uuid(body.user)}`, contract.Sharing, { role: str(body.role) ?? '' });
      case 'guestRemove':
        return this.call(body, 'DELETE', `/api/documents/${docId(body.doc)}/guests/${uuid(body.user)}`, null);
      case 'leaveShared':
        return this.call(body, 'POST', `/api/documents/${docId(body.doc)}/leave`, null, {});
      case 'shared':
        return this.call(body, 'GET', '/api/shared', contract.DocumentList, undefined, 200, LIMITS.lists);
      // A link someone pasted or opened (openpixel://cloud?url=…, or the web editor's own address): what it is and
      // which server it is on. Nothing is fetched; the page decides what to do (add the server, sign in, open).
      case 'parseLink':
        return this.parseLink(str(body.url) ?? '');
      case 'openLink': {
        const link = this.parseLink(str(body.url) ?? '');
        if (link.kind !== 'share' || !link.server) throw new CloudError('That is not a share link of a server in your list.');
        return this.call({ server: link.server }, 'POST', '/api/links/open', contract.CloudDocument, { doc: link.doc, secret: link.secret });
      }
      default:
        throw new CloudError('unknown cloud action');
    }
  }

  list(): ServerView[] {
    return this.servers.all().map((s) => this.view(s));
  }

  private view(s: CloudServer): ServerView {
    return { id: s.id, name: s.name, origin: s.origin, builtIn: s.builtIn, signedIn: this.net.tokens.get(s.origin) !== null };
  }

  private server(body: Body): CloudServer {
    const s = this.servers.get(str(body.server) ?? '');
    if (!s) throw new CloudError('That server is not in the list any more.');
    return s;
  }

  /** One API call on `body.server`, its answer checked against `schema` (null: no body expected, 204). */
  private async call(body: Body, method: CloudMethod, path: string, schema: z.ZodType | null, payload?: unknown, ok: number | number[] = 200, maxBytes?: number): Promise<unknown> {
    const s = this.server(body);
    if (schema === null) {
      await this.cloudFetch(s.origin, path, z.unknown(), { method, ...(payload !== undefined ? { body: payload } : {}), auth: true, accept: [204], maxBytes: LIMITS.small });
      return true;
    }
    const r = await this.cloudFetch(s.origin, path, schema, { method, ...(payload !== undefined ? { body: payload } : {}), auth: true, accept: Array.isArray(ok) ? ok : [ok], ...(maxBytes ? { maxBytes } : {}) });
    return r.data;
  }

  /** A share link (`https://server/s/<file>#<secret>`) or an invitation (`https://server/invite/<id>`), also wrapped
      as `openpixel://cloud?url=<that>`. Only the shape is read; `server` is the id of the server in the list with
      that origin, or null (the page then offers to add it, as with an address typed by hand). */
  parseLink(input: string): { kind: 'share'; origin: string; server: string | null; doc: string; secret: string } | { kind: 'invite'; origin: string; server: string | null; invitation: string } {
    const raw = input.trim();
    if (raw.length > 4096) throw new CloudError('That link is too long.');
    let url: URL;
    try {
      url = new URL(raw);
      if (url.protocol === 'openpixel:') url = new URL(url.searchParams.get('url') ?? '');
    } catch {
      throw new CloudError('That is not an OpenPixel link.');
    }
    const origin = serverOrigin(url.origin);
    const server = this.servers.byOrigin(origin)?.id ?? null;
    const share = /^\/s\/([0-9a-f-]{36})\/?$/i.exec(url.pathname);
    if (share) {
      const doc = contract.DocumentParams.shape.docId.safeParse(share[1]);
      const secret = contract.LinkSecret.safeParse(url.hash.slice(1));
      if (!doc.success || !secret.success) throw new CloudError('That share link is incomplete: copy the whole link, with the part after #.');
      return { kind: 'share', origin, server, doc: doc.data, secret: secret.data };
    }
    const invite = /^\/invite\/([0-9a-f-]{36})\/?$/i.exec(url.pathname);
    if (invite && contract.InvitationParams.shape.invitationId.safeParse(invite[1]).success) return { kind: 'invite', origin, server, invitation: invite[1]!.toLowerCase() };
    throw new CloudError('That is not an OpenPixel link.');
  }

  /** A call on one document: `{server, doc}` from the page; answers the document as the server has it now. */
  private async docCall(body: Body, method: CloudMethod, suffix: string, payload: unknown, ok = 200): Promise<contract.CloudDocument> {
    const s = this.server(body);
    const r = await this.cloudFetch(s.origin, `/api/documents/${docId(body.doc)}${suffix}`, contract.CloudDocument, { method, body: payload, auth: true, accept: [ok] });
    return r.data;
  }

  // MARK: - files (for host/documents: Save to Cloud, open, saving back)

  /** The largest file a server takes (from its discovery, asked once per run). */
  private maxFile = new Map<string, number>();
  private async checkSize(s: CloudServer, bytes: Uint8Array): Promise<void> {
    if (!this.maxFile.has(s.origin)) this.maxFile.set(s.origin, (await this.discover(s.origin)).limits.maxFileMb * 1024 * 1024);
    const max = this.maxFile.get(s.origin)!;
    if (bytes.byteLength > max) throw new CloudError(`This file is larger than ${s.name} takes (${Math.floor(max / 1048576)} MB).`);
  }

  /** Uploads a new file into a space. */
  async uploadNew(serverId: string, space: unknown, name: string, bytes: Uint8Array): Promise<{ server: CloudServer; doc: contract.CloudDocument }> {
    const s = this.server({ server: serverId });
    await this.checkSize(s, bytes);
    // A name the server takes: no slashes or control characters, at most 200 characters.
    const clean = contract.DocumentName.safeParse(name.replace(/[/\\]/g, '-').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 200));
    const q = new URLSearchParams({ name: clean.success ? clean.data : 'Untitled' });
    const r = await this.cloudFetch(s.origin, `/api/spaces/${spaceId(space)}/documents?${q}`, contract.CloudDocument, { method: 'POST', raw: bytes, auth: true, accept: [201], timeoutMs: LIMITS.fileTimeoutMs });
    return { server: s, doc: r.data };
  }

  /** A new revision on top of `base`; `conflict` (with the document as the server has it) when someone saved first. */
  async uploadRevision(serverId: string, doc: unknown, base: number, bytes: Uint8Array): Promise<{ doc: contract.CloudDocument } | { conflict: contract.CloudDocument }> {
    const s = this.server({ server: serverId });
    await this.checkSize(s, bytes);
    const r = await this.cloudFetch(s.origin, `/api/documents/${docId(doc)}/content?base=${Math.max(1, Math.floor(base))}`, z.union([contract.CloudDocument, contract.Conflict]), {
      method: 'PUT', raw: bytes, auth: true, accept: [200, 409], timeoutMs: LIMITS.fileTimeoutMs,
    });
    if (r.status === 409) {
      const c = contract.Conflict.safeParse(r.data);
      if (!c.success) throw new CloudError(problem(409, JSON.stringify(r.data)));
      return { conflict: c.data.document };
    }
    return { doc: contract.CloudDocument.parse(r.data) };
  }

  /** A document and its newest content. */
  async download(serverId: string, doc: unknown): Promise<{ server: CloudServer; doc: contract.CloudDocument; bytes: Uint8Array }> {
    const s = this.server({ server: serverId });
    const id = docId(doc);
    const meta = (await this.cloudFetch(s.origin, `/api/documents/${id}`, contract.CloudDocument, { auth: true })).data;
    const max = (await this.discover(s.origin)).limits.maxFileMb * 1024 * 1024;
    const res = await this.request(s.origin, `/api/documents/${id}/content`, { auth: true, maxBytes: max, binary: true, timeoutMs: LIMITS.fileTimeoutMs, accept: 'application/octet-stream' });
    if (res.status !== 200 || !res.bytes) throw new CloudError(problem(res.status, res.body));
    const revision = Number(res.headers['x-openpixel-revision']);
    return { server: s, doc: Number.isInteger(revision) && revision >= 1 ? { ...meta, revision } : meta, bytes: res.bytes };
  }

  /** A ticket into a document's live room (host/collab), and the server's name. The room must be on the server's own
      address (wss for https): a ticket never goes anywhere else. */
  async ticket(serverId: string, doc: unknown): Promise<{ ticket: contract.Ticket; serverName: string }> {
    const s = this.server({ server: serverId });
    const r = await this.cloudFetch(s.origin, `/api/documents/${docId(doc)}/ticket`, contract.Ticket, { method: 'POST', body: {}, auth: true });
    const url = new URL(r.data.ticket.length > 0 ? r.data.url : '');
    const origin = new URL(s.origin);
    const want = origin.protocol === 'https:' ? 'wss:' : 'ws:';
    if (url.protocol !== want || url.host !== origin.host || url.username || url.password) throw new CloudError('The server’s answer was not what OpenPixel expected.');
    return { ticket: r.data, serverName: s.name };
  }

  // MARK: - talking to a server

  /** The request itself: origin plus a fixed path, the token only if it is that origin's own, no redirects. */
  private async request(origin: string, path: string, o: { method?: CloudMethod; body?: unknown; raw?: Uint8Array; auth?: boolean; maxBytes?: number; binary?: boolean; timeoutMs?: number; accept?: string }) {
    if (!path.startsWith('/') || path.startsWith('//')) throw new CloudError('bad path');
    const headers: Record<string, string> = { accept: o.accept ?? 'application/json' };
    if (o.body !== undefined) headers['content-type'] = 'application/json';
    if (o.raw !== undefined) headers['content-type'] = 'application/octet-stream';
    if (o.auth) {
      const token = this.net.tokens.get(origin);
      if (!token) throw new CloudError('Not signed in to this server.');
      headers.authorization = `Bearer ${token}`;
    }
    const body = o.raw ?? (o.body !== undefined ? JSON.stringify(o.body) : undefined);
    const res = await this.net.request(new URL(path, origin).href, { method: o.method ?? 'GET', headers, ...(body !== undefined ? { body } : {}) },
      { maxBytes: o.maxBytes ?? LIMITS.normal, timeoutMs: o.timeoutMs ?? LIMITS.timeoutMs, ...(o.binary ? { binary: true } : {}) });
    if (res.status >= 300 && res.status < 400) throw new CloudError('The server answered with a redirect. OpenPixel doesn’t follow those.');
    if (res.status === 401 && o.auth) this.net.tokens.remove(origin); // signed out there (or the token was revoked)
    return res;
  }

  /** The one way to reach a server's API: its answer checked against the contract. */
  async cloudFetch<T extends z.ZodType>(origin: string, path: string, schema: T, o: { method?: CloudMethod; body?: unknown; raw?: Uint8Array; auth?: boolean; maxBytes?: number; accept?: number[]; timeoutMs?: number } = {}): Promise<Answer<z.infer<T>>> {
    const { accept, ...rest } = o;
    const res = await this.request(origin, path, rest);
    const accepted = accept ?? [200, 201];
    if (!accepted.includes(res.status)) throw new CloudError(problem(res.status, res.body));
    if (res.status === 204) return { status: 204, data: undefined as z.infer<T>, headers: res.headers };
    if (!/^application\/json\b/i.test(res.headers['content-type'] ?? '')) throw new CloudError('The server’s answer was not what OpenPixel expected.');
    let json: unknown;
    try {
      json = JSON.parse(res.body);
    } catch {
      throw new CloudError('The server’s answer was not what OpenPixel expected.');
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) throw new CloudError('The server’s answer was not what OpenPixel expected.');
    return { status: res.status, data: parsed.data, headers: res.headers };
  }

  async discover(origin: string): Promise<contract.Discovery> {
    const { data } = await this.cloudFetch(origin, '/.well-known/openpixel-cloud', contract.Discovery, { maxBytes: LIMITS.small })
      .catch((e: unknown) => {
        throw new CloudError(e instanceof CloudError && /expected/.test(e.message) ? 'That address doesn’t answer like an OpenPixel Cloud server.' : (e as Error).message);
      });
    if (data.apiVersion !== API_VERSION) throw new CloudError(`This server speaks a different version of the OpenPixel Cloud API (${data.apiVersion}). Update OpenPixel or the server.`);
    return data;
  }

  // MARK: - signing in

  private keep(origin: string, token: string | undefined): void {
    if (!token || !TOKEN.test(token)) throw new CloudError('The server did not give OpenPixel a valid sign-in.');
    this.net.tokens.set(origin, token);
  }

  private async signIn(s: CloudServer, body: Body): Promise<unknown> {
    const input = contract.SignInBody.safeParse({ email: str(body.email)?.trim(), password: str(body.password) });
    if (!input.success) throw new CloudError('Type your email address and password.');
    const r = await this.cloudFetch(s.origin, '/api/auth/sign-in/email', SignInAnswer, { method: 'POST', body: input.data, maxBytes: LIMITS.small });
    if (r.data.twoFactorRedirect) {
      // A second step OpenPixel doesn't ask for in the app: signing in in the browser covers it (and social sign-in).
      return { twoFactor: true };
    }
    this.keep(s.origin, r.headers['set-auth-token']);
    return { signedIn: true, account: await this.account(s) };
  }

  private async signUp(s: CloudServer, body: Body): Promise<unknown> {
    const input = contract.SignUpBody.safeParse({ name: str(body.name), email: str(body.email)?.trim(), password: str(body.password) });
    if (!input.success) {
      const pw = str(body.password) ?? '';
      throw new CloudError(pw.length > 0 && pw.length < 10 ? 'Use a password of at least 10 characters.' : 'Fill in your name, email address and a password.');
    }
    await this.cloudFetch(s.origin, '/api/auth/sign-up/email', SignUpAnswer, { method: 'POST', body: input.data, maxBytes: LIMITS.small });
    // The server sends a link to confirm the address; signing in works once it is followed.
    return { verifyEmail: true };
  }

  /** "Forgot password?": the server emails a link to its own reset page (the same answer whether or not the account exists). */
  private async forgotPassword(s: CloudServer, body: Body): Promise<unknown> {
    const email = contract.SignInBody.shape.email.safeParse(str(body.email)?.trim());
    if (!email.success) throw new CloudError('Type your email address first.');
    await this.cloudFetch(s.origin, '/api/auth/request-password-reset', SignUpAnswer, { method: 'POST', body: { email: email.data, redirectTo: '/reset-password' }, maxBytes: LIMITS.small });
    return { sent: true };
  }

  private async deviceStart(s: CloudServer): Promise<unknown> {
    const { data } = await this.cloudFetch(s.origin, '/api/auth/device/code', contract.DeviceCode, { method: 'POST', body: { client_id: DESKTOP_CLIENT_ID }, maxBytes: LIMITS.small });
    const verify = data.verification_uri_complete ?? data.verification_uri;
    if (new URL(verify).origin !== s.origin || new URL(data.verification_uri).origin !== s.origin) {
      throw new CloudError('The server asked to sign in on another website. OpenPixel won’t open it.');
    }
    // The device code stays here: it is as good as a password until it expires. The page gets the code to read.
    this.pending.set(s.id, { deviceCode: data.device_code, expiresAt: Date.now() + data.expires_in * 1000, interval: data.interval, verify });
    return { userCode: data.user_code, verificationUri: data.verification_uri, expiresIn: data.expires_in, interval: data.interval };
  }

  private async devicePoll(s: CloudServer): Promise<unknown> {
    const p = this.pending.get(s.id);
    if (!p) return { state: 'none' };
    if (Date.now() > p.expiresAt) {
      this.pending.delete(s.id);
      return { state: 'expired' };
    }
    const r = await this.cloudFetch(s.origin, '/api/auth/device/token', DeviceAnswer, {
      method: 'POST', body: { grant_type: DEVICE_GRANT, device_code: p.deviceCode, client_id: DESKTOP_CLIENT_ID }, maxBytes: LIMITS.small, accept: [200, 400],
    });
    if ('access_token' in r.data && r.status === 200) {
      this.pending.delete(s.id);
      this.keep(s.origin, r.data.access_token);
      return { state: 'signedIn', account: await this.account(s) };
    }
    const error = 'error' in r.data ? r.data.error : 'invalid_request';
    if (error === 'authorization_pending') return { state: 'pending', interval: p.interval };
    if (error === 'slow_down') {
      p.interval = Math.min(p.interval + 5, 60);
      return { state: 'pending', interval: p.interval };
    }
    this.pending.delete(s.id);
    return { state: error === 'access_denied' ? 'denied' : 'expired' };
  }

  private async signOut(s: CloudServer): Promise<void> {
    this.pending.delete(s.id);
    if (this.net.tokens.get(s.origin) === null) return;
    // Ends the session on the server too; the token is forgotten here whatever it answers.
    await this.cloudFetch(s.origin, '/api/auth/sign-out', SignOutAnswer, { method: 'POST', body: {}, auth: true, maxBytes: LIMITS.small }).catch(() => undefined);
    this.net.tokens.remove(s.origin);
  }

  private async account(s: CloudServer): Promise<unknown> {
    const me = await this.cloudFetch(s.origin, '/api/me', contract.Me, { auth: true, maxBytes: LIMITS.small });
    const teams = await this.cloudFetch(s.origin, '/api/teams', contract.TeamList, { auth: true });
    return { id: me.data.id, name: me.data.name, email: me.data.email, twoFactor: me.data.twoFactorEnabled, teams: teams.data.teams.map((t) => ({ id: t.id, name: t.name, role: t.role })) };
  }
}

/** A space or document id from the page, checked before it becomes part of a path. */
function spaceId(v: unknown): string {
  const p = contract.SpaceId.safeParse(v);
  if (!p.success) throw new CloudError('That place is not on this server.');
  return p.data;
}
function uuid(v: unknown): string {
  const p = z.string().uuid().safeParse(v);
  if (!p.success) throw new CloudError('That is not on this server.');
  return p.data;
}
function docId(v: unknown): string {
  const p = contract.DocumentParams.shape.docId.safeParse(v);
  if (!p.success) throw new CloudError('That file is not on this server.');
  return p.data;
}

/* Better Auth's own answers. Only the fields the app reads are checked; the rest is ignored, never used. */
const SignInAnswer = z.object({ twoFactorRedirect: z.boolean().optional() });
const SignUpAnswer = z.object({}).passthrough();
const SignOutAnswer = z.object({}).passthrough();
const DeviceAnswer = z.union([contract.DeviceToken, contract.DeviceTokenError]);

/** What to tell the person about a refused request: the server's own message if it sent a short one, else the status. */
function problem(status: number, body: string): string {
  let message: string | undefined;
  try {
    const json = JSON.parse(body) as unknown;
    if (json && typeof json === 'object') {
      const m = (json as Record<string, unknown>).message ?? (json as Record<string, unknown>).error;
      if (typeof m === 'string') message = m;
    }
  } catch {
    // not JSON
  }
  if (message) message = message.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').trim().slice(0, 200);
  if (status === 429) return 'Too many tries. Wait a few minutes, then try again.';
  if (status === 507) return message ?? 'There is not enough space left on the server for this file.';
  if (message) return message;
  if (status === 401) return 'Not signed in to this server.';
  if (status >= 500) return `The server had a problem (${status}). Try again later.`;
  return `The server refused that (${status}).`;
}
