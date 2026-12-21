import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as contract from '../src/contract';
import { discovery } from '../src/app';
import { Client, startTestServer, type TestServer } from './helpers';

let server: TestServer;
beforeAll(async () => {
  server = await startTestServer({ OPENPIXEL_VERSION: '1.2.3', SERVER_NAME: 'Test Cloud' });
});
afterAll(() => server.close());

describe('health and discovery', () => {
  it('/ready says the database is reachable and migrated', async () => {
    const r = await new Client(server).get('/ready');
    expect(r.status).toBe(200);
    expect(contract.Ready.parse(r.body)).toEqual({ ok: true });
  });

  it('/version reports the image version', async () => {
    const r = await new Client(server).get('/version');
    expect(contract.Version.parse(r.body)).toEqual({ version: '1.2.3', apiVersion: 1 });
  });

  it('discovery describes the server, with billing off when there is no Stripe key', async () => {
    const r = await new Client(server).get('/.well-known/openpixel-cloud');
    const d = contract.Discovery.parse(r.body);
    expect(d).toMatchObject({ service: 'openpixel-cloud', name: 'Test Cloud', version: '1.2.3', billing: false, signups: 'open' });
    expect(d.auth).toEqual({ emailPassword: true, deviceCode: true, twoFactor: true, social: [] });
  });

  it('discovery lists the social sign-ins that are set up, and only those', () => {
    const base = { ...server.config };
    expect(discovery({ ...base, social: { apple: { clientId: 'a', clientSecret: 'b' }, google: { clientId: 'c', clientSecret: 'd' } } }).auth.social)
      .toEqual(['google', 'apple']);
  });

  it('serves the reset-password page with the same strict CSP as the device page', async () => {
    for (const path of ['/reset-password', '/reset-password.js', '/device']) {
      const r = await fetch(`${server.url}${path}`);
      expect(r.status).toBe(200);
      expect(r.headers.get('content-security-policy')).toContain("script-src 'self'");
      expect(r.headers.get('content-security-policy')).not.toContain('unsafe-inline');
    }
  });

  it('answers with security headers and no-store on the API', async () => {
    const r = await new Client(server).get('/api/me');
    expect(r.status).toBe(401);
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    expect(r.headers.get('referrer-policy')).toBe('no-referrer');
    expect(r.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(r.headers.get('cache-control')).toBe('no-store');
  });

  it('unknown paths are 404 JSON', async () => {
    const r = await new Client(server).get('/nope');
    expect(r.status).toBe(404);
    expect(contract.ErrorBody.parse(r.body)).toEqual({ error: 'not found' });
  });

  it('serves the device page with a strict CSP', async () => {
    const r = await new Client(server).get('/device');
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toContain('text/html');
    expect(r.headers.get('content-security-policy')).toContain("script-src 'self'");
  });
});
