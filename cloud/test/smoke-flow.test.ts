import { afterAll, beforeAll, expect, it } from 'vitest';
import { startTestServer, verifiedUser, type TestServer } from './helpers';

let server: TestServer;
beforeAll(async () => {
  server = await startTestServer();
});
afterAll(() => server.close());

it('sign up, verify, sign in, read me', async () => {
  const { client, email } = await verifiedUser(server);
  const me = await client.get('/api/me');
  expect(me.status).toBe(200);
  expect(me.body.email).toBe(email);
});
