// Settings → Cloud (host/cloud): which addresses can be servers, that every answer is checked and capped, that a
// redirect is never followed and a token never reaches another origin, and how tokens are kept (host/node/cloud-node).
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { CloudHost } from '../cloud/index';
import { CloudSync, sha256Hex } from '../cloud/sync';
import { OFFICIAL, serverOrigin } from '../cloud/servers';
import { cloudRequest, tokenStore, type SecretBox } from '../node/cloud-node';
import type { CloudResponse, CloudServices, TokenStore } from '../platform';
import { memoryPlatform } from './fakes';

const DISCOVERY = {
  service: 'openpixel-cloud', name: 'Team Server', version: '1.0.0', apiVersion: 1, minAppVersion: '1.0.0',
  auth: { emailPassword: true, deviceCode: true, twoFactor: true, social: [] }, signups: 'open', billing: false, limits: { maxFileMb: 50 },
};
const TOKEN = 'abcdefghijklmnopqrstuvwxyz012345.QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo=';
const ME = { id: '6f1c1d52-4c39-4b1b-9b1a-0c7c8d1f2e3a', name: 'Ada', email: 'ada@example.com', emailVerified: true, twoFactorEnabled: false, serverAdmin: false };

function memoryTokens(): TokenStore & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return { map, persistent: false, get: (o) => map.get(o) ?? null, set: (o, t) => { map.set(o, t); }, remove: (o) => { map.delete(o); } };
}

interface Seen { url: string; method: string; headers: Record<string, string>; body?: string; bytes?: Uint8Array }
/** A network that answers from a table of "METHOD url" → response, and remembers every request. */
function fakeNet(routes: Record<string, Partial<CloudResponse> & { json?: unknown } | ((body: string | Uint8Array | undefined) => Partial<CloudResponse> & { json?: unknown })>) {
  const seen: Seen[] = [];
  const tokens = memoryTokens();
  const net: CloudServices = {
    tokens,
    request: async (url, init) => {
      seen.push({ url, method: init.method, headers: init.headers, ...(typeof init.body === 'string' ? { body: init.body } : {}), ...(init.body instanceof Uint8Array ? { bytes: init.body } : {}) });
      const route = routes[`${init.method} ${url}`];
      const r = typeof route === 'function' ? route(init.body) : route;
      if (!r) return { status: 404, headers: { 'content-type': 'application/json' }, body: '{"error":"not found"}' };
      if (r.bytes) return { status: r.status ?? 200, headers: { 'content-type': 'application/octet-stream', ...r.headers }, body: '', bytes: r.bytes };
      return { status: r.status ?? 200, headers: { 'content-type': 'application/json', ...r.headers }, body: r.body ?? JSON.stringify(r.json ?? {}) };
    },
  };
  return { net, seen, tokens };
}

function cloudHost(net: CloudServices) {
  const p = memoryPlatform();
  let n = 0;
  return { host: new CloudHost(p, net, () => `server-${++n}`), platform: p };
}

test('a server address is https, an origin only, with no user name; plain http only on this computer', () => {
  assert.equal(serverOrigin('cloud.example.com'), 'https://cloud.example.com');
  assert.equal(serverOrigin(' https://Cloud.Example.com/ '), 'https://cloud.example.com');
  assert.equal(serverOrigin('https://cloud.example.com:8443'), 'https://cloud.example.com:8443');
  assert.equal(serverOrigin('http://localhost:8080'), 'http://localhost:8080');
  assert.equal(serverOrigin('http://127.0.0.1:8080'), 'http://127.0.0.1:8080');
  assert.equal(serverOrigin('https://bücher.example'), 'https://xn--bcher-kva.example', 'look-alike letters show as punycode');
  assert.throws(() => serverOrigin('http://cloud.example.com'), /HTTPS/);
  assert.throws(() => serverOrigin('https://user:pass@cloud.example.com'), /user name or password/);
  assert.throws(() => serverOrigin('https://user@cloud.example.com'), /user name or password/);
  assert.throws(() => serverOrigin('https://cloud.example.com/api'), /without a path/);
  assert.throws(() => serverOrigin('https://cloud.example.com/?x=1'), /without a path/);
  assert.throws(() => serverOrigin('file:///etc/passwd'), /https/);
  assert.throws(() => serverOrigin('javascript://alert(1)'), /https/);
  assert.throws(() => serverOrigin(''), /address/);
});

test('adding a server needs confirmation and a server that answers like one; the list survives a restart', async () => {
  const origin = 'https://cloud.example.com';
  const { net } = fakeNet({ [`GET ${origin}/.well-known/openpixel-cloud`]: { json: DISCOVERY } });
  const { host, platform } = cloudHost(net);
  const look = await host.handle('inspect', { url: 'cloud.example.com' }) as { name: string; origin: string; known: boolean };
  assert.deepEqual([look.name, look.origin, look.known], ['Team Server', origin, false]);
  await assert.rejects(host.handle('add', { url: origin }), /confirm/);
  const added = await host.handle('add', { url: origin, confirmed: true }) as { id: string; signedIn: boolean };
  assert.equal(added.signedIn, false);
  const again = new CloudHost(platform, net);
  assert.deepEqual(again.list().map((s) => s.origin), [OFFICIAL.origin, origin]);
  await assert.rejects(host.handle('remove', { server: OFFICIAL.id }), /built in/);
  assert.equal(await host.handle('remove', { server: added.id }), true);
  assert.deepEqual(new CloudHost(platform, net).list().map((s) => s.origin), [OFFICIAL.origin]);
});

test('discovery that is not OpenPixel Cloud, another API version, or a redirect is refused', async () => {
  const bad = 'https://bad.example.com';
  const other = 'https://other.example.com';
  const moved = 'https://moved.example.com';
  const { net } = fakeNet({
    [`GET ${bad}/.well-known/openpixel-cloud`]: { json: { ...DISCOVERY, service: 'something-else' } },
    [`GET ${other}/.well-known/openpixel-cloud`]: { json: { ...DISCOVERY, apiVersion: 2 } },
    [`GET ${moved}/.well-known/openpixel-cloud`]: { status: 302, headers: { location: 'https://evil.example/' } },
  });
  const { host } = cloudHost(net);
  await assert.rejects(host.handle('inspect', { url: bad }), /doesn’t answer like an OpenPixel Cloud server/);
  await assert.rejects(host.handle('inspect', { url: other }), /different version/);
  await assert.rejects(host.handle('inspect', { url: moved }), /redirect/);
  await assert.rejects(host.handle('inspect', { url: 'http://plain.example.com' }), /HTTPS/);
});

test('signing in keeps the token for that origin only; it is never sent to another server', async () => {
  const a = OFFICIAL.origin;
  const b = 'https://cloud.example.com';
  const { net, seen, tokens } = fakeNet({
    [`GET ${b}/.well-known/openpixel-cloud`]: { json: DISCOVERY },
    [`POST ${a}/api/auth/sign-in/email`]: { json: { redirect: false, token: 'x', user: {} }, headers: { 'set-auth-token': TOKEN } },
    [`GET ${a}/api/me`]: { json: ME },
    [`GET ${a}/api/teams`]: { json: { teams: [] } },
    [`GET ${b}/api/me`]: { status: 401, json: { error: 'not signed in' } },
  });
  const { host } = cloudHost(net);
  const second = await host.handle('add', { url: b, confirmed: true }) as { id: string };
  const r = await host.handle('signIn', { server: OFFICIAL.id, email: 'ada@example.com', password: 'correct horse battery' }) as { account: { email: string } };
  assert.equal(r.account.email, 'ada@example.com');
  assert.equal(tokens.map.get(a), TOKEN);
  assert.equal(tokens.map.has(b), false);
  await assert.rejects(host.handle('account', { server: second.id }), /Not signed in/);
  for (const s of seen) {
    if (!s.url.startsWith(`${a}/`)) assert.equal(s.headers.authorization, undefined, `no token sent to ${s.url}`);
  }
  assert.equal(seen.find((s) => s.url === `${a}/api/me`)?.headers.authorization, `Bearer ${TOKEN}`);
  assert.ok(!seen.some((s) => 'cookie' in s.headers), 'no cookies, ever');
});

test('a token that does not look like one, or a second step, does not sign in', async () => {
  const a = OFFICIAL.origin;
  const { net, tokens } = fakeNet({
    [`POST ${a}/api/auth/sign-in/email`]: { json: {}, headers: { 'set-auth-token': 'not a token' } },
  });
  const { host } = cloudHost(net);
  await assert.rejects(host.handle('signIn', { server: OFFICIAL.id, email: 'ada@example.com', password: 'pw' }), /valid sign-in/);
  assert.equal(tokens.map.size, 0);
  const two = fakeNet({ [`POST ${a}/api/auth/sign-in/email`]: { json: { twoFactorRedirect: true } } });
  assert.deepEqual(await cloudHost(two.net).host.handle('signIn', { server: OFFICIAL.id, email: 'ada@example.com', password: 'pw' }), { twoFactor: true });
  await assert.rejects(cloudHost(two.net).host.handle('signIn', { server: OFFICIAL.id, email: 'not an email', password: 'pw' }), /email address/);
});

test('forgot password asks the server to email a link to its own reset page', async () => {
  const a = OFFICIAL.origin;
  const { net, seen } = fakeNet({ [`POST ${a}/api/auth/request-password-reset`]: { json: { status: true } } });
  const { host } = cloudHost(net);
  await assert.rejects(host.handle('forgotPassword', { server: OFFICIAL.id, email: '' }), /email address first/);
  assert.deepEqual(await host.handle('forgotPassword', { server: OFFICIAL.id, email: ' ada@example.com ' }), { sent: true });
  assert.deepEqual(JSON.parse(seen[0]?.body ?? '{}'), { email: 'ada@example.com', redirectTo: '/reset-password' });
});

test('device sign-in keeps the device code in the app and opens only the server’s own page', async () => {
  const a = OFFICIAL.origin;
  const code = { device_code: 'd'.repeat(40), user_code: 'ABCD-EFGH', verification_uri: `${a}/device`, verification_uri_complete: `${a}/device?user_code=ABCD-EFGH`, expires_in: 600, interval: 5 };
  const routes: Record<string, Partial<CloudResponse> & { json?: unknown }> = {
    [`POST ${a}/api/auth/device/code`]: { json: code },
    [`POST ${a}/api/auth/device/token`]: { status: 400, json: { error: 'authorization_pending', error_description: 'wait' } },
    [`GET ${a}/api/me`]: { json: ME },
    [`GET ${a}/api/teams`]: { json: { teams: [] } },
  };
  const { net, tokens } = fakeNet(routes);
  const { host, platform } = cloudHost(net);
  const started = await host.handle('deviceStart', { server: OFFICIAL.id }) as Record<string, unknown>;
  assert.equal(started.userCode, 'ABCD-EFGH');
  assert.ok(!JSON.stringify(started).includes(code.device_code), 'the page never sees the device code');
  assert.deepEqual(await host.handle('devicePoll', { server: OFFICIAL.id }), { state: 'pending', interval: 5 });
  assert.equal(await host.handle('openVerification', { server: OFFICIAL.id }), true);
  routes[`POST ${a}/api/auth/device/token`] = { json: { access_token: TOKEN, token_type: 'Bearer', expires_in: 3600, scope: '' } };
  const done = await host.handle('devicePoll', { server: OFFICIAL.id }) as { state: string };
  assert.equal(done.state, 'signedIn');
  assert.equal(tokens.map.get(a), TOKEN);
  void platform;

  const elsewhere = fakeNet({ [`POST ${a}/api/auth/device/code`]: { json: { ...code, verification_uri: 'https://evil.example/device', verification_uri_complete: undefined } } });
  await assert.rejects(cloudHost(elsewhere.net).host.handle('deviceStart', { server: OFFICIAL.id }), /another website/);
});

test('an answer with extra fields, or a 401 on a signed-in request, is handled safely', async () => {
  const a = OFFICIAL.origin;
  const { net, tokens } = fakeNet({
    [`GET ${a}/api/me`]: { json: { ...ME, role: 'admin' } },
  });
  tokens.map.set(a, TOKEN);
  const { host } = cloudHost(net);
  await assert.rejects(host.handle('account', { server: OFFICIAL.id }), /not what OpenPixel expected/);
  const gone = fakeNet({ [`GET ${a}/api/me`]: { status: 401, json: { error: 'unauthorized' } } });
  gone.tokens.map.set(a, TOKEN);
  await assert.rejects(cloudHost(gone.net).host.handle('account', { server: OFFICIAL.id }));
  assert.equal(gone.tokens.map.has(a), false, 'a refused token is forgotten');
});

// MARK: - the real network half (host/node/cloud-node.ts)

async function serve(handler: http.RequestListener): Promise<{ url: string; close(): Promise<void> }> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }) };
}

test('a redirect to another origin is never followed, so the Authorization header never gets there', async () => {
  const reached: http.IncomingHttpHeaders[] = [];
  const elsewhere = await serve((req, res) => { reached.push(req.headers); res.end('{}'); });
  const server = await serve((_req, res) => { res.writeHead(307, { location: `${elsewhere.url}/api/me` }); res.end(); });
  try {
    const r = await cloudRequest(`${server.url}/api/me`, { method: 'GET', headers: { authorization: `Bearer ${TOKEN}` } }, { maxBytes: 1024, timeoutMs: 5000 });
    assert.equal(r.status, 307);
    // And through CloudHost: a redirect is an error, whatever it points to.
    const tokens = memoryTokens();
    const { host } = cloudHost({ request: cloudRequest, tokens });
    const added = server.url;
    await assert.rejects(host.handle('inspect', { url: added }), /redirect/);
    assert.equal(reached.length, 0, 'the other server never got a request');
  } finally {
    await server.close();
    await elsewhere.close();
  }
});

test('an oversized answer is cut off, whether or not it says how long it is', async () => {
  const big = JSON.stringify({ ...DISCOVERY, name: 'x'.repeat(40_000) });
  const declared = await serve((_req, res) => { res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(big) }); res.end(big); });
  const chunked = await serve((_req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.write(big.slice(0, 20_000)); res.end(big.slice(20_000)); });
  try {
    for (const s of [declared, chunked]) {
      await assert.rejects(cloudRequest(`${s.url}/.well-known/openpixel-cloud`, { method: 'GET', headers: {} }, { maxBytes: 16 * 1024, timeoutMs: 5000 }), /more than expected/);
    }
    const { host } = cloudHost({ request: cloudRequest, tokens: memoryTokens() });
    await assert.rejects(host.handle('inspect', { url: declared.url }), /more than expected/);
  } finally {
    await declared.close();
    await chunked.close();
  }
});

test('tokens are kept encrypted when the system can, and only in memory when it can’t', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'op-cloud-'));
  try {
    const file = path.join(dir, 'cloud-tokens.json');
    const box: SecretBox = {
      available: () => true,
      encrypt: (t) => new TextEncoder().encode([...t].reverse().join('')),
      decrypt: (d) => [...new TextDecoder().decode(d)].reverse().join(''),
    };
    const kept = tokenStore(file, box);
    assert.equal(kept.persistent, true);
    kept.set(OFFICIAL.origin, TOKEN);
    assert.ok(!fs.readFileSync(file, 'utf8').includes(TOKEN), 'not on disk as it is');
    assert.equal((fs.statSync(file).mode & 0o777).toString(8), process.platform === 'win32' ? (fs.statSync(file).mode & 0o777).toString(8) : '600');
    assert.equal(tokenStore(file, box).get(OFFICIAL.origin), TOKEN, 'read back after a restart');
    assert.equal(tokenStore(file, box).get('https://other.example'), null);
    kept.remove(OFFICIAL.origin);
    assert.equal(tokenStore(file, box).get(OFFICIAL.origin), null);

    const plain = path.join(dir, 'memory.json');
    const memory = tokenStore(plain, { ...box, available: () => false });
    assert.equal(memory.persistent, false);
    memory.set(OFFICIAL.origin, TOKEN);
    assert.equal(memory.get(OFFICIAL.origin), TOKEN);
    assert.equal(fs.existsSync(plain), false, 'nothing written without the system’s protection');
    assert.equal(tokenStore(plain, undefined).get(OFFICIAL.origin), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// MARK: - files

const DOC_ID = '0b5d6a1e-1c2d-4e3f-8a9b-0c1d2e3f4a5b';
const doc = (o: Record<string, unknown> = {}) => ({
  id: DOC_ID, space: 'me', name: 'Hero', kind: 'sprite', revision: 1, size: 3, sha256: 'a'.repeat(64),
  updatedAt: '2026-12-01T10:00:00.000Z', deletedAt: null, role: 'owner', ...o,
});
const signedInFiles = (routes: Parameters<typeof fakeNet>[0]) => {
  const o = 'https://files.example';
  const f = fakeNet({ [`GET ${o}/.well-known/openpixel-cloud`]: { json: { ...DISCOVERY, limits: { maxFileMb: 1 } } }, ...routes });
  const c = cloudHost(f.net);
  return { ...f, ...c, o };
};

test('files: uploads go as bytes to a path made from checked ids, within the server’s size limit', async () => {
  const o = 'https://files.example';
  const t = signedInFiles({
    [`POST ${o}/api/spaces/me/documents?name=Hero+-+v2`]: { status: 201, json: doc({ name: 'Hero - v2' }) },
    [`PUT ${o}/api/documents/${DOC_ID}/content?base=1`]: { status: 409, json: { error: 'conflict', document: doc({ revision: 2 }) } },
  });
  const s = await t.host.handle('add', { url: o, confirmed: true }) as { id: string };
  t.tokens.set(o, TOKEN);
  // A slash would be refused by the server: it becomes a dash (and a name only ever goes in the query).
  const up = await t.host.uploadNew(s.id, 'me', 'Hero / v2', new Uint8Array([1, 2, 3]));
  assert.equal(up.doc.id, DOC_ID);
  const post = t.seen.find((r) => r.method === 'POST')!;
  assert.equal(post.headers['content-type'], 'application/octet-stream');
  assert.equal(post.headers.authorization, `Bearer ${TOKEN}`);
  assert.deepEqual([...post.bytes!], [1, 2, 3]);
  const r = await t.host.uploadRevision(s.id, DOC_ID, 1, new Uint8Array([4]));
  assert.ok('conflict' in r && r.conflict.revision === 2);
  await assert.rejects(t.host.uploadNew(s.id, 'me', 'Big', new Uint8Array(1024 * 1024 + 1)), /larger than/);
  for (const bad of ['../teams', 'me/../../x', '']) await assert.rejects(t.host.handle('documents', { server: s.id, space: bad }), /not on this server/);
  for (const bad of ['../x', `${DOC_ID}/../../me`]) await assert.rejects(t.host.handle('trash', { server: s.id, doc: bad }), /not on this server/);
  assert.ok(t.seen.every((x) => x.url.startsWith(`${o}/`)));
});

test('files: a file opened from the Cloud is saved back on top of its revision; a conflict keeps both', async () => {
  const o = 'https://files.example';
  const COPY = '1c6e7b2f-2d3e-4f40-9b0c-1d2e3f4a5b6c';
  let puts = 0;
  const t = signedInFiles({
    [`GET ${o}/api/documents/${DOC_ID}`]: { json: doc() },
    [`GET ${o}/api/documents/${DOC_ID}/content`]: { bytes: new Uint8Array([1, 1, 1]), headers: { 'x-openpixel-revision': '1' } },
    [`PUT ${o}/api/documents/${DOC_ID}/content?base=1`]: () => (++puts === 1 ? { json: doc({ revision: 2 }) } : { status: 500, json: { error: 'no' } }),
    [`PUT ${o}/api/documents/${DOC_ID}/content?base=2`]: { status: 409, json: { error: 'conflict', document: doc({ revision: 3 }) } },
    [`POST ${o}/api/spaces/me/documents?name=Hero+%28conflicted+copy%29`]: { status: 201, json: doc({ id: COPY, name: 'Hero (conflicted copy)' }) },
  });
  const s = await t.host.handle('add', { url: o, confirmed: true }) as { id: string };
  t.tokens.set(o, TOKEN);
  const notes: string[] = [];
  const sync = new CloudSync(t.platform, '/lib/Cloud', async () => t.host, (n) => notes.push(n));
  const file = await sync.open(s.id, DOC_ID);
  assert.equal(file, `/lib/Cloud/${s.id}/${DOC_ID}/Hero.openpixel`, 'named like the document');
  assert.deepEqual([...t.platform.fs.read(file)], [1, 1, 1]);
  await assert.rejects(sync.open(s.id, '../../etc'), /not on this server/);

  // Saved without changes: nothing goes up.
  sync.saved(file);
  await sync.flush();
  assert.equal(t.seen.filter((r) => r.method === 'PUT').length, 0);
  // Changed: revision 2 on top of 1.
  t.platform.fs.write(file, new Uint8Array([2, 2]));
  sync.saved(file);
  await sync.flush();
  assert.equal(sync.linkFor(file)?.revision, 2);
  assert.equal(sync.linkFor(file)?.sha256, await sha256Hex(new Uint8Array([2, 2])));
  // Someone else saved revision 3: this change goes up as a copy, and the file follows the copy.
  t.platform.fs.write(file, new Uint8Array([3]));
  sync.saved(file);
  await sync.flush();
  assert.equal(sync.linkFor(file)?.doc, COPY);
  assert.match(notes.at(-1)!, /saved as “Hero \(conflicted copy\)”/);
  // Opening it again while it has changes not sent yet keeps them (no download over them).
  t.platform.fs.write(file, new Uint8Array([9]));
  const downloads = t.seen.filter((r) => r.method === 'GET' && r.url.endsWith('/content')).length;
  assert.equal(await sync.open(s.id, COPY), file);
  assert.deepEqual([...t.platform.fs.read(file)], [9]);
  assert.equal(t.seen.filter((r) => r.method === 'GET' && r.url.endsWith('/content')).length, downloads);
  sync.dispose();
});

test('share and invitation links: parsed by shape only, the secret kept whole; openLink posts it to that server', async () => {
  const origin = 'https://cloud.example.com';
  const doc = '3d9f6a2e-1b4c-4d8e-9f00-112233445566';
  const secret = 'A'.repeat(20) + '_-' + 'b'.repeat(21);
  const opened = { id: doc, space: 'shared', name: 'Hero', kind: 'sprite', revision: 1, size: 10, sha256: 'a'.repeat(64), updatedAt: '2026-12-09T10:00:00.000Z', deletedAt: null, role: 'guest-edit' };
  const { net, seen, tokens } = fakeNet({
    [`GET ${origin}/.well-known/openpixel-cloud`]: { json: DISCOVERY },
    [`POST ${origin}/api/links/open`]: { json: opened },
  });
  const { host } = cloudHost(net);
  const share = `${origin}/s/${doc}#${secret}`;
  assert.deepEqual(await host.handle('parseLink', { url: share }), { kind: 'share', origin, server: null, doc, secret });
  // The same link from the system, as openpixel://cloud?url=…
  const wrapped = `openpixel://cloud?url=${encodeURIComponent(share)}`;
  assert.deepEqual(await host.handle('parseLink', { url: wrapped }), { kind: 'share', origin, server: null, doc, secret });
  const inv = '9a8b7c6d-1234-4abc-8def-0123456789ab';
  assert.deepEqual(await host.handle('parseLink', { url: `${origin}/invite/${inv}` }), { kind: 'invite', origin, server: null, invitation: inv });
  for (const bad of [`${origin}/s/${doc}`, `${origin}/s/${doc}#short`, `${origin}/s/not-a-uuid#${secret}`, `http://cloud.example.com/s/${doc}#${secret}`, `${origin}/elsewhere`, 'openpixel://cloud?url=javascript:alert(1)', 'nonsense']) {
    await assert.rejects(host.handle('parseLink', { url: bad }), Error, bad);
  }
  // Not in the list yet: nothing is sent anywhere.
  await assert.rejects(host.handle('openLink', { url: share }), /server in your list/);
  assert.equal(seen.length, 0);
  const s = await host.handle('add', { url: origin, confirmed: true }) as { id: string };
  tokens.set(origin, TOKEN);
  assert.deepEqual(await host.handle('parseLink', { url: share }), { kind: 'share', origin, server: s.id, doc, secret });
  assert.equal(((await host.handle('openLink', { url: share })) as { role: string }).role, 'guest-edit');
  const sent = seen.find((r) => r.url === `${origin}/api/links/open`)!;
  assert.deepEqual(JSON.parse(sent.body!), { doc, secret });
  assert.equal(sent.headers.authorization, `Bearer ${TOKEN}`);
});

test('the web editor: its own server is the built-in one, and no other can be added', async () => {
  const origin = 'https://pixels.example.org';
  const other = 'https://cloud.example.com';
  const { net } = fakeNet({ [`GET ${other}/.well-known/openpixel-cloud`]: { json: DISCOVERY } });
  net.builtIn = { id: 'openpixel', name: 'Pixels', origin, builtIn: true };
  net.onlyBuiltIn = true;
  const { host } = cloudHost(net);
  const r = await host.handle('servers', {}) as { servers: { origin: string; builtIn: boolean }[]; onlyBuiltIn: boolean };
  assert.deepEqual(r.servers.map((s) => [s.origin, s.builtIn]), [[origin, true]]);
  assert.equal(r.onlyBuiltIn, true);
  await assert.rejects(host.handle('add', { url: other, confirmed: true }), /this server only/);
});

test('a team’s plan: the app opens only Stripe’s own pages for paying, whatever the server answers', async () => {
  const origin = 'https://cloud.example.com';
  const team = '3d9f6a2e-1b4c-4d8e-9f00-112233445566';
  let checkout = 'https://checkout.stripe.com/c/pay/cs_test_123';
  const { net, seen, tokens } = fakeNet({
    [`GET ${origin}/.well-known/openpixel-cloud`]: { json: { ...DISCOVERY, billing: true } },
    [`GET ${origin}/api/teams/${team}/plan`]: { json: { status: null, active: false, seats: 0, seatsUsed: 2, minSeats: 5, limitBytes: 314572800, currentPeriodEnd: null, cancelAtPeriodEnd: false } },
    [`POST ${origin}/api/teams/${team}/plan/checkout`]: () => ({ json: { url: checkout } }),
    [`PUT ${origin}/api/teams/${team}/plan/seats`]: { json: { status: 'active', active: true, seats: 7, seatsUsed: 2, minSeats: 5, limitBytes: 1, currentPeriodEnd: '2027-01-09T00:00:00.000Z', cancelAtPeriodEnd: false } },
  });
  const { host, platform } = cloudHost(net);
  const s = await host.handle('add', { url: origin, confirmed: true }) as { id: string };
  tokens.set(origin, TOKEN);
  assert.equal(((await host.handle('plan', { server: s.id, team })) as { minSeats: number }).minSeats, 5);
  assert.equal(await host.handle('planCheckout', { server: s.id, team }), true);
  const opened = () => (platform.ui as unknown as { log: string[] }).log.filter((l) => l.startsWith('openExternal '));
  assert.deepEqual(opened(), ['openExternal https://checkout.stripe.com/c/pay/cs_test_123']);
  for (const bad of ['https://evil.example/pay', 'https://checkout.stripe.com.evil.example/x', 'http://checkout.stripe.com/x']) {
    checkout = bad;
    await assert.rejects(host.handle('planCheckout', { server: s.id, team }), /isn’t Stripe’s/, bad);
  }
  assert.equal(opened().length, 1);
  await host.handle('planSeats', { server: s.id, team, seats: 7 });
  assert.deepEqual(JSON.parse(seen.find((r) => r.method === 'PUT')!.body!), { seats: 7 });
});
