/* The database connection. Only repositories (src/db/repos) and the migration command use it directly. */
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema';

export type Db = NodePgDatabase<typeof schema.auth & typeof schema.app>;

export function createPool(url: string, max = 10): pg.Pool {
  return new pg.Pool({ connectionString: url, max, application_name: 'openpixel-cloud' });
}

export function createDb(pool: pg.Pool): Db {
  return drizzle(pool, { schema: { ...schema.auth, ...schema.app } });
}
