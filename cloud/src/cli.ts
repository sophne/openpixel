/* openpixel-cloud <command>
     serve          start the server (default); with DATABASE_MIGRATION_URL set it migrates first
     migrate        bring the database up to this version (needs DATABASE_MIGRATION_URL)
     create-admin   make the operator's account: --email you@example.com --name "Your Name"
                    (the password comes from OPENPIXEL_ADMIN_PASSWORD or the first line of stdin, never the
                    command line, so it can't show up in process lists or shell history)
     secrets        print a fresh AUTH_SECRET
   Every command checks the whole configuration first and refuses to run on a bad one. */
import { randomBytes } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createAuth } from './auth';
import { ConfigError, loadConfig } from './config';
import { createDb, createPool } from './db';
import { runMigrations } from './db/migrate';
import * as users from './db/repos/users';
import { createLogger } from './log';
import { createMailer } from './mail';
import { startServer } from './server';

const here = dirname(fileURLToPath(import.meta.url));
const migrationsFolder = () => process.env.OPENPIXEL_MIGRATIONS ?? resolve(here, '..', 'drizzle');

async function readPassword(): Promise<string> {
  const fromEnv = process.env.OPENPIXEL_ADMIN_PASSWORD;
  if (fromEnv) return fromEnv;
  if (process.stdin.isTTY) process.stderr.write('Password (at least 10 characters), then Enter: ');
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk as Buffer);
    if (Buffer.concat(chunks).includes(10)) break;
  }
  return Buffer.concat(chunks).toString('utf8').split(/\r?\n/)[0] ?? '';
}

async function createAdmin(args: string[]): Promise<void> {
  const { values } = parseArgs({ args, options: { email: { type: 'string' }, name: { type: 'string' }, promote: { type: 'boolean' } } });
  const email = (values.email ?? '').trim().toLowerCase();
  const name = (values.name ?? '').trim() || email.split('@')[0] || 'Admin';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('give --email with a valid address');
  const config = loadConfig();
  const log = createLogger(config.logLevel);
  const pool = createPool(config.databaseUrl, 2);
  try {
    const db = createDb(pool);
    const existing = await users.findIdByEmail(db, email);
    if (existing) {
      if (!values.promote) throw new Error(`${email} already has an account; add --promote to make it a server admin`);
      await users.makeServerAdmin(db, existing);
      log.info('made an existing account a server admin', { email });
      return;
    }
    const password = await readPassword();
    if (password.length < 10) throw new Error('the password must be at least 10 characters');
    const auth = createAuth({ config, db, mailer: createMailer(config, log) });
    const ctx = await auth.$context;
    const user = await ctx.internalAdapter.createUser({ email, name, emailVerified: true }, { method: 'admin' });
    await ctx.internalAdapter.linkAccount({ userId: user.id, providerId: 'credential', accountId: user.id, password: await ctx.password.hash(password) });
    await users.makeServerAdmin(db, user.id);
    log.info('server admin created', { email });
  } finally {
    await pool.end();
  }
}

export async function main(argv = process.argv.slice(2)): Promise<void> {
  const [command = 'serve', ...rest] = argv;
  switch (command) {
    case 'serve': {
      const config = loadConfig();
      const log = createLogger(config.logLevel);
      // With the owner login set (one-container setups like Coolify), bring the database up to date first, then
      // forget that login: the running server only ever holds the app role's.
      if (config.migrationUrl) {
        await runMigrations({ migrationUrl: config.migrationUrl, appRole: config.appRole, migrationsFolder: migrationsFolder(), log });
        delete process.env.DATABASE_MIGRATION_URL;
        config.migrationUrl = undefined;
      }
      const server = await startServer(config, log);
      const stop = () => {
        log.info('shutting down');
        void server.close().then(() => process.exit(0));
      };
      process.once('SIGTERM', stop);
      process.once('SIGINT', stop);
      return;
    }
    case 'migrate': {
      const config = loadConfig();
      const log = createLogger(config.logLevel);
      if (!config.migrationUrl) throw new Error('DATABASE_MIGRATION_URL is not set (the owner login that may change tables)');
      await runMigrations({ migrationUrl: config.migrationUrl, appRole: config.appRole, migrationsFolder: migrationsFolder(), log });
      return;
    }
    case 'create-admin':
      return createAdmin(rest);
    case 'secrets':
      process.stdout.write(`AUTH_SECRET=${randomBytes(48).toString('base64url')}\n`);
      return;
    default:
      throw new Error(`unknown command ${command}; use serve, migrate, create-admin or secrets`);
  }
}

main().catch((e: unknown) => {
  if (e instanceof ConfigError) process.stderr.write(`${e.message}\n`);
  else process.stderr.write(`openpixel-cloud: ${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
