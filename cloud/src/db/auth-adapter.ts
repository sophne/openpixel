/* Better Auth's way into the database: its own tables only (src/db/schema/auth.ts). */
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import type { Db } from '.';
import { authSchema } from './schema';

export const authDatabase = (db: Db) => drizzleAdapter(db, { provider: 'pg', schema: authSchema });
