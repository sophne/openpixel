/* `openpixel-cloud migrate`: brings the database up to this version, as the owner login (DATABASE_MIGRATION_URL),
   then gives the app role (DATABASE_APP_ROLE, the login in DATABASE_URL) data access to every table and nothing more:
   no CREATE, ALTER or DROP, no access to the migrations' own bookkeeping. One run at a time (advisory lock), so two
   containers starting together can't apply a migration twice. */
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import type { Logger } from '../log';

const LOCK_KEY = 0x6f70_6978; // "opix"

export interface MigrateOptions {
  migrationUrl: string;
  appRole: string;
  migrationsFolder: string;
  log: Logger;
}

const ident = (role: string) => {
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(role)) throw new Error('DATABASE_APP_ROLE must be a lowercase Postgres role name');
  return `"${role}"`;
};

export async function runMigrations({ migrationUrl, appRole, migrationsFolder, log }: MigrateOptions): Promise<void> {
  const client = new pg.Client({ connectionString: migrationUrl, application_name: 'openpixel-cloud migrate' });
  await client.connect();
  try {
    const role = ident(appRole);
    const who = await client.query<{ me: string; app_exists: boolean; app_super: boolean | null }>(
      `select current_user as me,
              exists(select 1 from pg_roles where rolname = $1) as app_exists,
              (select rolsuper or rolcreaterole or rolcreatedb from pg_roles where rolname = $1) as app_super`,
      [appRole],
    );
    const info = who.rows[0];
    if (!info) throw new Error('could not read the current role');
    if (info.me === appRole) throw new Error('DATABASE_MIGRATION_URL must log in as the owner role, not as DATABASE_APP_ROLE');
    if (!info.app_exists) throw new Error(`the app role ${appRole} does not exist; create it first (see cloud/README.md)`);
    if (info.app_super) throw new Error(`the app role ${appRole} may create roles or databases or is a superuser; it must only log in`);

    await client.query('select pg_advisory_lock($1)', [LOCK_KEY]);
    try {
      await migrate(drizzle(client), { migrationsFolder, migrationsSchema: 'drizzle' });
      // Data access only. Repeated on every run so tables added by new migrations are covered too.
      await client.query(`grant usage on schema public to ${role}`);
      await client.query(`grant select, insert, update, delete on all tables in schema public to ${role}`);
      await client.query(`grant usage, select on all sequences in schema public to ${role}`);
      await client.query(`grant execute on all functions in schema public to ${role}`);
      // The audit log is append-only for the server.
      await client.query(`revoke update, delete, truncate on audit_event from ${role}`);
      await client.query(`revoke all on schema drizzle from ${role}`);
      await client.query(`revoke all on all tables in schema drizzle from ${role}`);
    } finally {
      await client.query('select pg_advisory_unlock($1)', [LOCK_KEY]);
    }
    log.info('database is up to date', { appRole });
  } finally {
    await client.end();
  }
}
