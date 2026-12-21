/* One fresh database per test run, set up the way production is: the owner role runs the migrations, the server
   logs in as the app role (data only). TEST_DATABASE_URL is a superuser login to any Postgres 17, e.g. the CI
   service container or `docker run -p 55432:5432 -e POSTGRES_PASSWORD=postgres postgres:17-alpine`. */
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import type { TestProject } from 'vitest/node';
import { runMigrations } from '../src/db/migrate';
import { silentLogger } from '../src/log';

const OWNER = 'openpixel_test_owner';
const APP = 'openpixel_test_app';
const PASSWORD = 'test-only-password';

export default async function setup(project: TestProject) {
  const admin = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@localhost:55432/postgres';
  const name = `openpixel_test_${randomBytes(4).toString('hex')}`;
  const client = new pg.Client({ connectionString: admin });
  await client.connect();
  for (const [role, extra] of [[OWNER, ''], [APP, '']] as const) {
    const exists = await client.query('select 1 from pg_roles where rolname = $1', [role]);
    if (exists.rowCount === 0) await client.query(`create role ${role} login password '${PASSWORD}' ${extra}`);
  }
  await client.query(`create database ${name} owner ${OWNER}`);
  await client.end();

  const url = (role: string) => {
    const u = new URL(admin);
    u.username = role;
    u.password = PASSWORD;
    u.pathname = `/${name}`;
    return u.toString();
  };
  // A fresh database still lets PUBLIC create in `public` until the migration revokes it; the owner owns the schema.
  const owner = new pg.Client({ connectionString: (() => { const u = new URL(admin); u.pathname = `/${name}`; return u.toString(); })() });
  await owner.connect();
  await owner.query(`alter schema public owner to ${OWNER}`);
  await owner.end();

  await runMigrations({
    migrationUrl: url(OWNER),
    appRole: APP,
    migrationsFolder: fileURLToPath(new URL('../drizzle', import.meta.url)),
    log: silentLogger,
  });
  project.provide('databaseUrl', url(APP));
  project.provide('ownerUrl', url(OWNER));
  project.provide('adminUrl', admin);
  project.provide('appRole', APP);

  return async () => {
    const c = new pg.Client({ connectionString: admin });
    await c.connect();
    await c.query(`drop database if exists ${name} with (force)`);
    await c.end();
  };
}

declare module 'vitest' {
  export interface ProvidedContext {
    databaseUrl: string;
    ownerUrl: string;
    adminUrl: string;
    appRole: string;
  }
}
