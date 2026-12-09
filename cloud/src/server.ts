/* `openpixel-cloud serve` (the image's default command): checks the settings, connects, serves. */
import { serve } from '@hono/node-server';
import { createApp } from './app';
import { createAuth } from './auth';
import type { Config } from './config';
import { createDb, createPool } from './db';
import type { Logger } from './log';
import { startCleanup } from './jobs/cleanup';
import { createMailer } from './mail';
import { createStorage } from './storage';

export async function startServer(config: Config, log: Logger): Promise<{ close(): Promise<void>; port: number }> {
  const pool = createPool(config.databaseUrl);
  pool.on('error', (e) => log.error('database connection error', { error: e }));
  const db = createDb(pool);
  const auth = createAuth({ config, db, mailer: createMailer(config, log) });
  const storage = createStorage(config);
  if (!(await storage.ready())) log.warn('file storage does not answer yet', { storage: config.storage.kind });
  const app = createApp({ config, db, auth, log, storage });
  const stopCleanup = startCleanup({ db, storage, log, trashDays: config.limits.trashDays });
  return new Promise((resolve) => {
    const server = serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (info) => {
      log.info('OpenPixel Cloud is listening', { port: info.port, publicUrl: config.publicUrl, version: config.version, billing: config.billing.enabled, signups: config.signups });
      resolve({
        port: info.port,
        close: () =>
          new Promise<void>((done) => {
            stopCleanup();
            server.close(() => {
              void pool.end().then(() => done());
            });
          }),
      });
    });
  });
}
