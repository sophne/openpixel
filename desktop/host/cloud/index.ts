/* Settings → Cloud, the app's half: the servers, signing in and out, and the one way the app talks to a server,
   `cloudFetch(serverId, path)`. It runs in the main process; the page only sends `{kind:'cloud', action}` and names
   servers by id. Every answer is checked against the server's own contract (cloud/src/contract) and capped in
   size, redirects are refused (one could carry the token elsewhere), and a token is only ever sent to the exact
   origin it came from. */
import { z } from 'zod';
import * as contract from '../../../cloud/src/contract';
import type { CloudServices, Platform } from '../platform';
import { OFFICIAL, ServerList, serverOrigin, type CloudServer } from './servers';

/** The API version this app speaks (cloud/src/version.ts API_VERSION). */
export const API_VERSION = 1;
export const DESKTOP_CLIENT_ID = 'openpixel-desktop';
const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';
const LIMITS = { small: 16 * 1024, normal: 256 * 1024, timeoutMs: 15_000 };
/** Better Auth's signed bearer token: the session token, a dot, its HMAC in base64. */
const TOKEN = /^[A-Za-z0-9_-]{16,256}\.[A-Za-z0-9+/_-]{16,128}={0,2}$/;

export class CloudError extends Error {}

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
    this.servers = new ServerList(platform.fs, platform.paths, newId);
  }

  /** `{kind:'cloud', action, …}` from the page. */
  async handle(action: string, body: Body): Promise<unknown> {
    switch (action) {
      case 'servers':
        return { servers: this.list(), tokensKept: this.net.tokens.persistent };
      case 'inspect': {
        // What the page shows before the person agrees to add a server: its name and its address in punycode.
        const origin = serverOrigin(str(body.url) ?? '');
        const d = await this.discover(origin);
        return { origin, name: d.name, version: d.version, signups: d.signups, auth: d.auth, known: !!this.servers.byOrigin(origin) };
      }
      case 'add': {
        const origin = serverOrigin(str(body.url) ?? '');
        if (body.confirmed !== true && origin !== OFFICIAL.origin) throw new CloudError('Adding a server needs the person to confirm it.');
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

  // MARK: - talking to a server

  /** The one way to reach a server: its origin plus a fixed path, the token only if it is that origin's own. */
  async cloudFetch<T extends z.ZodType>(origin: string, path: string, schema: T, o: { method?: 'GET' | 'POST'; body?: unknown; auth?: boolean; maxBytes?: number; accept?: number[] } = {}): Promise<Answer<z.infer<T>>> {
    if (!path.startsWith('/') || path.startsWith('//')) throw new CloudError('bad path');
    const headers: Record<string, string> = { accept: 'application/json' };
    if (o.body !== undefined) headers['content-type'] = 'application/json';
    if (o.auth) {
      const token = this.net.tokens.get(origin);
      if (!token) throw new CloudError('Not signed in to this server.');
      headers.authorization = `Bearer ${token}`;
    }
    const res = await this.net.request(new URL(path, origin).href, { method: o.method ?? 'GET', headers, ...(o.body !== undefined ? { body: JSON.stringify(o.body) } : {}) },
      { maxBytes: o.maxBytes ?? LIMITS.normal, timeoutMs: LIMITS.timeoutMs });
    if (res.status >= 300 && res.status < 400) throw new CloudError('The server answered with a redirect. OpenPixel doesn’t follow those.');
    const accepted = o.accept ?? [200, 201];
    if (!accepted.includes(res.status)) {
      if (res.status === 401 && o.auth) this.net.tokens.remove(origin); // signed out there (or the token was revoked)
      throw new CloudError(problem(res.status, res.body));
    }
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
    return { name: me.data.name, email: me.data.email, twoFactor: me.data.twoFactorEnabled, teams: teams.data.teams.map((t) => ({ id: t.id, name: t.name, role: t.role })) };
  }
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
  if (message) return message;
  if (status === 401) return 'Not signed in to this server.';
  if (status >= 500) return `The server had a problem (${status}). Try again later.`;
  return `The server refused that (${status}).`;
}
