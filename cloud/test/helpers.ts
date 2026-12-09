/* A real server on a free port for each test file, with its emails caught in memory. Requests come "from" a test
   address: the server trusts one proxy hop (as behind Coolify), and each Client says its own address in
   X-Forwarded-For like the proxy would, so per-address rate limits don't spill from one test into another. */
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serve, type ServerType } from '@hono/node-server';
import { inject } from 'vitest';
import type { Server } from 'node:http';
import { createApp } from '../src/app';
import { Billing, type StripeClient } from '../src/billing';
import { Plans } from '../src/billing/plans';
import { Relay, type RelayOptions } from '../src/collab/relay';
import { loadYjs } from '../src/collab/yjs';
import { Saver } from '../src/collab/saver';
import { createAuth } from '../src/auth';
import { type Config, loadConfig } from '../src/config';
import { createDb, createPool, type Db } from '../src/db';
import { silentLogger } from '../src/log';
import { MemoryMailer } from '../src/mail';
import { createStorage, type Storage } from '../src/storage';

export const TEST_SECRET = 'test-only-secret-0123456789abcdefghijklmnop';

export interface TestServer {
  url: string;
  config: Config;
  db: Db;
  mailer: MemoryMailer;
  auth: ReturnType<typeof createAuth>;
  storage: Storage;
  relay: Relay;
  plans: Plans;
  /** Billing on a stand-in Stripe (test/fake-stripe.ts), when the test gave one. */
  billing?: Billing;
  close(): Promise<void>;
}

export async function startTestServer(env: Record<string, string> = {}, options: { timing?: RelayOptions['timing']; stripe?: StripeClient } = {}): Promise<TestServer> {
  const port = await new Promise<number>((resolve) => {
    const s = serve({ fetch: () => new Response(), port: 0 }, (info) => {
      s.close();
      resolve(info.port);
    });
  });
  const filesDir = mkdtempSync(join(tmpdir(), 'openpixel-files-'));
  const config = loadConfig({
    NODE_ENV: 'test',
    PUBLIC_URL: `http://localhost:${port}`,
    DATABASE_URL: inject('databaseUrl'),
    AUTH_SECRET: TEST_SECRET,
    TRUST_PROXY_HOPS: '1',
    STORAGE_DIR: filesDir,
    ...env,
  });
  const pool = createPool(config.databaseUrl, 5);
  const db = createDb(pool);
  const mailer = new MemoryMailer();
  const auth = createAuth({ config, db, mailer });
  const storage = createStorage(config);
  const saver = new Saver();
  await loadYjs();
  const plans = new Plans(config, db);
  const relay = new Relay({ config, db, storage, log: silentLogger, saver, plans, timing: options.timing });
  const billing = options.stripe && config.billing.enabled ? new Billing(config, db, options.stripe, plans, silentLogger) : undefined;
  const app = createApp({ config, db, auth, log: silentLogger, storage, rooms: relay, mailer, plans, billing });
  const server: ServerType = await new Promise((resolve) => {
    const s = serve({ fetch: app.fetch, port, hostname: '127.0.0.1' }, () => resolve(s));
  });
  relay.attach(server as Server);
  return {
    url: `http://localhost:${port}`,
    config,
    db,
    mailer,
    auth,
    storage,
    relay,
    plans,
    billing,
    close: () =>
      new Promise<void>((done) =>
        void relay.close().then(() => saver.close()).then(() => server.close(() =>
          void pool.end().then(() => {
            rmSync(filesDir, { recursive: true, force: true });
            done();
          }),
        )),
      ),
  };
}

let ipCounter = 0;
/** A fresh documentation-range address per client. */
export function testIp(): string {
  ipCounter += 1;
  return `198.51.${(process.pid % 200) + 1}.${(ipCounter % 250) + 1}`;
}

export const uniqueEmail = (tag = 'user') => `${tag}-${randomBytes(5).toString('hex')}@example.com`;
export const PASSWORD = 'correct horse battery';

export interface Reply {
  status: number;
  headers: Headers;
  body: any;
}

/** One person's browser or app: keeps cookies (or a bearer token) and sends them only to this server. */
export class Client {
  cookies = new Map<string, string>();
  bearer: string | null = null;
  constructor(
    readonly server: TestServer,
    readonly ip = testIp(),
    readonly origin: string | null = server.url,
  ) {}

  async request(method: string, path: string, body?: unknown, headers: Record<string, string> = {}, raw?: Uint8Array): Promise<Reply> {
    const h: Record<string, string> = { 'x-forwarded-for': this.ip, ...headers };
    if (this.cookies.size) h.cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    if (this.bearer) h.authorization = `Bearer ${this.bearer}`;
    if (this.origin && method !== 'GET' && !('origin' in headers)) h.origin = this.origin;
    if (body !== undefined) h['content-type'] = 'application/json';
    const payload = raw ?? (body === undefined ? undefined : JSON.stringify(body));
    const res = await fetch(this.server.url + path, { method, headers: h, body: payload, redirect: 'manual' });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';');
      const i = pair!.indexOf('=');
      const k = pair!.slice(0, i);
      const v = pair!.slice(i + 1);
      if (/max-age=0/i.test(c) || v === '') this.cookies.delete(k);
      else this.cookies.set(k, v);
    }
    const text = await res.text();
    let parsed: unknown = text;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      // not JSON
    }
    return { status: res.status, headers: res.headers, body: parsed };
  }
  /** Sends raw bytes (a file upload). */
  async upload(method: 'POST' | 'PUT', path: string, bytes: Uint8Array, contentType = 'application/octet-stream'): Promise<Reply> {
    return this.request(method, path, undefined, { 'content-type': contentType }, bytes);
  }
  /** Fetches bytes (a download); body is the bytes on success, the parsed error otherwise. */
  async download(path: string): Promise<{ status: number; headers: Headers; bytes: Uint8Array; body: any }> {
    const h: Record<string, string> = { 'x-forwarded-for': this.ip };
    if (this.cookies.size) h.cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    if (this.bearer) h.authorization = `Bearer ${this.bearer}`;
    const res = await fetch(this.server.url + path, { headers: h, redirect: 'manual' });
    const bytes = new Uint8Array(await res.arrayBuffer());
    let body: unknown = null;
    try {
      body = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      // bytes
    }
    return { status: res.status, headers: res.headers, bytes, body };
  }
  get = (path: string, headers?: Record<string, string>) => this.request('GET', path, undefined, headers);
  post = (path: string, body?: unknown, headers?: Record<string, string>) => this.request('POST', path, body ?? {}, headers);
}

/** Signs up, follows the emailed link, signs in: a verified person with a session. */
export async function verifiedUser(server: TestServer, name = 'Test Person'): Promise<{ client: Client; email: string; id: string }> {
  const client = new Client(server);
  const email = uniqueEmail();
  const up = await client.post('/api/auth/sign-up/email', { name, email, password: PASSWORD });
  if (up.status !== 200) throw new Error(`sign-up failed: ${up.status} ${JSON.stringify(up.body)}`);
  const mail = server.mailer.lastTo(email);
  if (!mail) throw new Error('no verification email');
  const link = new URL(mail.link);
  const v = await client.get(link.pathname + link.search);
  if (v.status >= 400) throw new Error(`verify failed: ${v.status} ${JSON.stringify(v.body)}`);
  client.cookies.clear();
  const signIn = await client.post('/api/auth/sign-in/email', { email, password: PASSWORD });
  if (signIn.status !== 200) throw new Error(`sign-in failed: ${signIn.status} ${JSON.stringify(signIn.body)}`);
  return { client, email, id: signIn.body.user.id as string };
}

export { randomUUID };
