/* `openpixel-cloud serve` (the image's default command): checks the settings, connects, serves. */
import { serve } from '@hono/node-server';
import type { Server } from 'node:http';
import { createApp } from './app';
import { Relay } from './collab/relay';
import { loadYjs } from './collab/yjs';
import { Saver } from './collab/saver';
import { createAuth } from './auth';
import type { Config } from './config';
import { createDb, createPool } from './db';
import type { Logger } from './log';
import { startCleanup } from './jobs/cleanup';
import { Plans } from './billing/plans';
import { Billing, createStripe } from './billing';
import { startReconcile } from './jobs/reconcile';
import { createMailer } from './mail';
import { createStorage } from './storage';

export async function startServer(config: Config, log: Logger): Promise<{ close(): Promise<void>; port: number }> {
  const pool = createPool(config.databaseUrl);
  pool.on('error', (e) => log.error('database connection error', { error: e }));
  const db = createDb(pool);
  const mailer = createMailer(config, log);
  const auth = createAuth({ config, db, mailer });
  const storage = createStorage(config);
  if (!(await storage.ready())) log.warn('file storage does not answer yet', { storage: config.storage.kind });
  const saver = new Saver();
  await loadYjs();
  const plans = new Plans(config, db);
  const relay = new Relay({ config, db, storage, log, saver, plans });
  const billing = config.billing.enabled ? new Billing(config, db, createStripe(config), plans, log) : null;
  const app = createApp({ config, db, auth, log, storage, rooms: relay, mailer, plans, billing });
  const stopCleanup = startCleanup({ db, storage, log, trashDays: config.limits.trashDays });
  const stopReconcile = billing ? startReconcile({ db, billing, log, ended: () => relay.recheckAll() }) : () => {};
  return new Promise((resolve) => {
    const server = serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (info) => {
      relay.attach(server as Server);
      log.info('OpenPixel Cloud is listening', { port: info.port, publicUrl: config.publicUrl, version: config.version, billing: config.billing.enabled, signups: config.signups });
      resolve({
        port: info.port,
        close: () =>
          new Promise<void>((done) => {
            stopCleanup();
            stopReconcile();
            // Rooms save what they hold first, while the database is still there.
            void relay.close().then(async () => {
              await saver.close();
              server.close(() => {
                void pool.end().then(() => done());
              });
            });
          }),
      });
    });
  });
}
