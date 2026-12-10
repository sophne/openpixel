/* Accounts: the checks docs/cloud/PLAN.md lists under Verification → auth, plus the desktop's bearer and device-code
   sign-in. Every test runs against a real server and Postgres. */
import { request as httpRequest } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { organizationPaths } from '../src/auth';
import * as contract from '../src/contract';
import { DESKTOP_CLIENT_ID } from '../src/version';
import { Client, PASSWORD, startTestServer, testIp, uniqueEmail, verifiedUser, type TestServer } from './helpers';

let server: TestServer;
beforeAll(async () => {
  server = await startTestServer();
});
afterAll(() => server.close());

/** The parts of an answer that could tell a known address from an unknown one. */
const shape = (r: { status: number; body: any }) => ({ status: r.status, keys: r.body && typeof r.body === 'object' ? Object.keys(r.body).sort() : r.body });

describe('no account enumeration', () => {
  it('sign-up answers the same for a new and an existing address', async () => {
    const { email } = await verifiedUser(server);
    const fresh = await new Client(server).post('/api/auth/sign-up/email', { name: 'A', email: uniqueEmail(), password: PASSWORD });
    const again = await new Client(server).post('/api/auth/sign-up/email', { name: 'A', email, password: PASSWORD });
    expect(shape(again)).toEqual(shape(fresh));
    expect(again.body.user?.email).toBe(email);
    expect(fresh.body.token ?? null).toBeNull();
    expect(again.body.token ?? null).toBeNull();
  });

  it('password reset answers the same for a known and an unknown address', async () => {
    const { email } = await verifiedUser(server);
    const known = await new Client(server).post('/api/auth/request-password-reset', { email });
    const unknown = await new Client(server).post('/api/auth/request-password-reset', { email: uniqueEmail() });
    expect(known.status).toBe(200);
    expect(shape(unknown)).toEqual(shape(known));
    expect(unknown.body).toEqual(known.body);
  });

  it('sign-in answers the same for an unknown address and a wrong password', async () => {
    const { email } = await verifiedUser(server);
    const wrong = await new Client(server).post('/api/auth/sign-in/email', { email, password: 'not the password!' });
    const unknown = await new Client(server).post('/api/auth/sign-in/email', { email: uniqueEmail(), password: 'not the password!' });
    expect(wrong.status).toBe(401);
    expect(shape(unknown)).toEqual(shape(wrong));
    expect(unknown.body).toEqual(wrong.body);
  });
});

describe('verification and passwords', () => {
  it('an unverified account cannot sign in', async () => {
    const c = new Client(server);
    const email = uniqueEmail();
    await c.post('/api/auth/sign-up/email', { name: 'U', email, password: PASSWORD });
    const r = await c.post('/api/auth/sign-in/email', { email, password: PASSWORD });
    expect(r.status).toBe(403);
    expect(c.cookies.size).toBe(0);
  });

  it('passwords shorter than 10 characters are refused', async () => {
    const r = await new Client(server).post('/api/auth/sign-up/email', { name: 'U', email: uniqueEmail(), password: 'short123' });
    expect(r.status).toBe(400);
  });

  it('answers never contain password hashes, tokens of other kinds or 2FA secrets', async () => {
    const { client } = await verifiedUser(server);
    const s = await client.get('/api/auth/get-session');
    const text = JSON.stringify(s.body);
    for (const word of ['password', 'secret', 'backupCodes', 'accessToken', 'refreshToken']) expect(text).not.toContain(word);
  });
});

describe('rate limits', () => {
  it('the 6th sign-in in a minute is refused, even with a forged X-Forwarded-For', async () => {
    const { email } = await verifiedUser(server);
    const ip = testIp();
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) {
      // The client writes a different made-up address each time; the proxy (one trusted hop) appends the real one.
      const c = new Client(server, `203.0.113.${i + 1}, ${ip}`);
      statuses.push((await c.post('/api/auth/sign-in/email', { email: uniqueEmail(), password: 'wrong password' })).status);
    }
    expect(statuses.slice(0, 5)).toEqual([401, 401, 401, 401, 401]);
    expect(statuses[5]).toBe(429);
    void email;
  });

  it('with no trusted proxy, X-Forwarded-For is ignored altogether', async () => {
    const direct = await startTestServer({ TRUST_PROXY_HOPS: '0' });
    try {
      const statuses: number[] = [];
      for (let i = 0; i < 6; i++) {
        const c = new Client(direct, `192.0.2.${i + 10}`);
        statuses.push((await c.post('/api/auth/sign-in/email', { email: uniqueEmail(), password: 'wrong password' })).status);
      }
      expect(statuses[5]).toBe(429);
    } finally {
      await direct.close();
    }
  });

  it('one account is limited across many addresses', async () => {
    const { email } = await verifiedUser(server);
    const statuses: number[] = [];
    // 10 attempts per 15 minutes per address; verifiedUser's own sign-in was the first.
    for (let i = 0; i < 10; i++) statuses.push((await new Client(server).post('/api/auth/sign-in/email', { email, password: 'wrong password' })).status);
    expect(statuses.slice(0, 9)).toEqual(Array(9).fill(401));
    expect(statuses[9]).toBe(429);
    // The right password doesn't get past the limit either.
    expect((await new Client(server).post('/api/auth/sign-in/email', { email, password: PASSWORD })).status).toBe(429);
  });
});

describe('cookies, CSRF and bearer tokens', () => {
  it('a cookie-carrying change from a foreign origin is refused', async () => {
    const { client } = await verifiedUser(server);
    const r = await client.post('/api/teams', { name: 'Evil' }, { origin: 'https://evil.example' });
    expect(r.status).toBe(403);
    const signOut = await client.post('/api/auth/sign-out', {}, { origin: 'https://evil.example' });
    expect(signOut.status).toBe(403);
    expect((await client.get('/api/me')).status).toBe(200);
  });

  it('a cookie-carrying change without Origin needs Sec-Fetch-Site: same-origin', async () => {
    const { client } = await verifiedUser(server);
    const plain = new Client(server, client.ip, null);
    plain.cookies = client.cookies;
    expect((await plain.post('/api/teams', { name: 'X' }, { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    expect((await plain.post('/api/teams', { name: 'X' })).status).toBe(403);
    expect((await plain.post('/api/teams', { name: 'X' }, { 'sec-fetch-site': 'same-origin' })).status).toBe(201);
  });

  it('session cookies are HttpOnly and SameSite=Lax, and host-only', async () => {
    const c = new Client(server);
    const { email } = await verifiedUser(server);
    const res = await fetch(`${server.url}/api/auth/sign-in/email`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: server.url, 'x-forwarded-for': c.ip },
      body: JSON.stringify({ email, password: PASSWORD }),
    });
    const cookie = res.headers.getSetCookie().find((s) => s.includes('openpixel.session_token='));
    expect(cookie).toBeDefined();
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(cookie).not.toMatch(/Domain=/i);
  });

  it('the app signs in with a bearer token; unsigned tokens and cookie+bearer together are refused', async () => {
    const { email } = await verifiedUser(server);
    const app = new Client(server, testIp(), null);
    const r = await app.post('/api/auth/sign-in/email', { email, password: PASSWORD });
    expect(r.status).toBe(200);
    const token = r.headers.get('set-auth-token');
    expect(token).toMatch(/\./);
    app.cookies.clear();
    app.bearer = token;
    const me = await app.get('/api/me');
    expect(me.status).toBe(200);
    expect(contract.Me.parse(me.body).email).toBe(email);

    app.bearer = token!.split('.')[0]!;
    expect((await app.get('/api/me')).status).toBe(401);

    app.bearer = token;
    const both = new Client(server, app.ip, null);
    both.bearer = token;
    both.cookies.set('openpixel.session_token', 'anything');
    expect((await both.get('/api/me')).status).toBe(400);
  });
});

describe('links in emails', () => {
  it('a forged Host or X-Forwarded-Host never changes the reset link', async () => {
    const { email } = await verifiedUser(server);
    const port = new URL(server.url).port;
    const body = JSON.stringify({ email });
    const status = await new Promise<number>((resolve, reject) => {
      const req = httpRequest(
        {
          host: '127.0.0.1',
          port,
          path: '/api/auth/request-password-reset',
          method: 'POST',
          headers: {
            host: 'evil.example',
            'x-forwarded-host': 'evil.example',
            'x-forwarded-proto': 'https',
            'x-forwarded-for': testIp(),
            'content-type': 'application/json',
            'content-length': Buffer.byteLength(body),
          },
        },
        (res) => {
          res.resume();
          res.on('end', () => resolve(res.statusCode ?? 0));
        },
      );
      req.on('error', reject);
      req.end(body);
    });
    expect(status).toBe(200);
    const mail = server.mailer.lastTo(email);
    expect(mail).toBeDefined();
    expect(mail!.link.startsWith(`${server.url}/`)).toBe(true);
    expect(mail!.text).not.toContain('evil.example');
  });

  it('a reset may not redirect to another origin', async () => {
    const { email } = await verifiedUser(server);
    const before = server.mailer.sent.length;
    for (const redirectTo of ['https://evil.example/steal', '//evil.example/steal', 'http://localhost.evil.example/']) {
      const r = await new Client(server).post('/api/auth/request-password-reset', { email, redirectTo });
      expect(r.status).toBe(400);
    }
    expect(server.mailer.sent.length).toBe(before);
    const ok = await new Client(server).post('/api/auth/request-password-reset', { email, redirectTo: '/reset-done' });
    expect(ok.status).toBe(200);
    const link = new URL(server.mailer.lastTo(email)!.link);
    expect(link.origin).toBe(server.url);
    // The link itself can't be rewritten to send the token elsewhere.
    link.searchParams.set('callbackURL', 'https://evil.example/');
    const follow = await new Client(server).get(link.pathname + link.search);
    expect(follow.status).toBe(400);
  });

  it('the emailed link leads to this server’s reset page with the token, and the page’s request works', async () => {
    const { email } = await verifiedUser(server);
    const ask = await new Client(server, testIp(), null).post('/api/auth/request-password-reset', { email, redirectTo: '/reset-password' });
    expect(ask.status).toBe(200);
    const link = new URL(server.mailer.lastTo(email)!.link);
    const follow = await fetch(link, { redirect: 'manual' });
    expect(follow.status).toBe(302);
    const to = new URL(follow.headers.get('location')!, server.url);
    expect(to.origin + to.pathname).toBe(`${server.url}/reset-password`);
    const token = to.searchParams.get('token')!;
    const reset = await new Client(server).post('/api/auth/reset-password', { token, newPassword: 'another new password' });
    expect(reset.status).toBe(200);
  });

  it('resetting the password signs out every session', async () => {
    const { client, email } = await verifiedUser(server);
    const other = await new Client(server).post('/api/auth/sign-in/email', { email, password: PASSWORD });
    expect(other.status).toBe(200);
    await new Client(server).post('/api/auth/request-password-reset', { email });
    const token = new URL(server.mailer.lastTo(email)!.link).pathname.split('/').pop()!;
    const reset = await new Client(server).post('/api/auth/reset-password', { token, newPassword: 'a brand new password' });
    expect(reset.status).toBe(200);
    expect((await client.get('/api/me')).status).toBe(401);
    expect((await new Client(server).post('/api/auth/sign-in/email', { email, password: 'a brand new password' })).status).toBe(200);
  });
});

describe('teams change only through our routes', () => {
  it('every Better Auth organization endpoint is switched off', async () => {
    const paths = organizationPaths(server.config);
    expect(paths.length).toBeGreaterThan(10);
    expect(paths).toEqual(expect.arrayContaining(['/organization/create', '/organization/invite-member', '/organization/accept-invitation', '/organization/remove-member', '/organization/update-member-role', '/organization/leave', '/organization/delete']));
    const { client } = await verifiedUser(server);
    for (const p of paths) {
      const r = await client.post(`/api/auth${p}`, {});
      expect([404], `${p} answered ${r.status}`).toContain(r.status);
      const g = await client.get(`/api/auth${p}`);
      expect([404], `${p} answered ${g.status}`).toContain(g.status);
    }
  });
});

describe('device-code sign-in (the desktop app)', () => {
  async function startDevice() {
    const app = new Client(server, testIp(), null);
    const r = await app.post('/api/auth/device/code', { client_id: DESKTOP_CLIENT_ID });
    expect(r.status).toBe(200);
    return { app, code: contract.DeviceCode.parse(r.body) };
  }

  it('a code approved in a fresh browser session signs the app in', async () => {
    const { app, code } = await startDevice();
    expect(code.verification_uri).toBe(`${server.url}/device`);
    const pending = await app.post('/api/auth/device/token', { grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: code.device_code, client_id: DESKTOP_CLIENT_ID });
    expect(pending.status).toBe(400);
    expect(contract.DeviceTokenError.parse(pending.body).error).toBe('authorization_pending');

    const { client: browser, email } = await verifiedUser(server);
    // The approval page first looks the code up while signed in (that claims it for this browser session).
    expect((await browser.get(`/api/auth/device?user_code=${code.user_code}`)).status).toBe(200);
    const ok = await browser.post('/api/auth/device/approve', { userCode: code.user_code });
    expect(ok.status).toBe(200);

    // The app waits `interval` seconds between polls; here the last poll is moved back instead of sleeping.
    const { deviceCode } = await import('../src/db/schema/auth');
    const { eq } = await import('drizzle-orm');
    await server.db.update(deviceCode).set({ lastPolledAt: new Date(Date.now() - 60_000) }).where(eq(deviceCode.userCode, code.user_code));
    const done = await app.post('/api/auth/device/token', { grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: code.device_code, client_id: DESKTOP_CLIENT_ID });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    const token = contract.DeviceToken.parse(done.body).access_token;
    expect(token).toMatch(/\./);
    app.bearer = token;
    const me = await app.get('/api/me');
    expect(me.status).toBe(200);
    expect(me.body.email).toBe(email);
  });

  it('an unknown client id is refused', async () => {
    const r = await new Client(server, testIp(), null).post('/api/auth/device/code', { client_id: 'someone-else' });
    expect(r.status).toBe(400);
  });

  it('approving needs a session signed in within the last 10 minutes', async () => {
    const { code } = await startDevice();
    const { client: browser, id } = await verifiedUser(server);
    const { session } = await import('../src/db/schema/auth');
    const { eq } = await import('drizzle-orm');
    await browser.get(`/api/auth/device?user_code=${code.user_code}`);
    await server.db.update(session).set({ createdAt: new Date(Date.now() - 11 * 60 * 1000) }).where(eq(session.userId, id));
    const r = await browser.post('/api/auth/device/approve', { userCode: code.user_code });
    expect(r.status).toBe(403);
  });

  it('approving needs a sign-in at all', async () => {
    const { code } = await startDevice();
    const r = await new Client(server).post('/api/auth/device/approve', { userCode: code.user_code });
    expect(r.status).toBe(401);
  });
});

describe('who may sign up', () => {
  it('closed: nobody', async () => {
    const closed = await startTestServer({ SIGNUPS: 'closed' });
    try {
      const r = await new Client(closed).post('/api/auth/sign-up/email', { name: 'N', email: uniqueEmail(), password: PASSWORD });
      expect(r.status).toBeGreaterThanOrEqual(400);
      expect(closed.mailer.sent).toHaveLength(0);
    } finally {
      await closed.close();
    }
  });

  it('invite: only an address with a pending invitation', async () => {
    const invite = await startTestServer({ SIGNUPS: 'invite' });
    try {
      const r = await new Client(invite).post('/api/auth/sign-up/email', { name: 'N', email: uniqueEmail(), password: PASSWORD });
      expect(r.status).toBe(403);
    } finally {
      await invite.close();
    }
  });
});

describe('programs and browsers signing in', () => {
  const signIn = (headers: Record<string, string>, email: string) => fetch(`${server.url}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': testIp(), ...headers },
    body: JSON.stringify({ email, password: PASSWORD }),
  });

  it('a program (no cookie, no Origin) signs in, though its fetch sends Sec-Fetch-Mode', async () => {
    const { email } = await verifiedUser(server);
    const r = await signIn({ 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' }, email);
    expect(r.status).toBe(200);
    expect(r.headers.get('set-auth-token')).toMatch(/\./);
  });

  it('a cross-site form that signs someone in to another account is refused (login CSRF)', async () => {
    const { email } = await verifiedUser(server);
    const r = await signIn({ origin: 'https://evil.example', 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' }, email);
    expect(r.status).toBe(403);
    const fetched = await signIn({ origin: 'https://evil.example', 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'cors' }, email);
    expect(fetched.status).toBe(403);
    const hidden = await signIn({ 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'cors' }, email);
    expect(hidden.status).toBe(403);
  });

  it('a sign-in from this server’s own page works', async () => {
    const { email } = await verifiedUser(server);
    const r = await signIn({ origin: server.url, 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors' }, email);
    expect(r.status).toBe(200);
  });
});
