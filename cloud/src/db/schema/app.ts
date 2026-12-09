/* OpenPixel's own tables (Better Auth's are in ./auth.ts). Phase 2 adds documents, revisions, storage and the audit
   log here; they get row-level security (drizzle/0001_security.sql has the functions their policies call). */
import { bigint, integer, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { user } from './auth';

/** Per-account attempt counters (sign-in per email address), next to Better Auth's per-address ones. The key is a
    SHA-256 of what is limited, never the address itself. */
export const requestLimit = pgTable('request_limit', {
  key: text('key').primaryKey(),
  count: integer('count').notNull(),
  windowStart: bigint('window_start', { mode: 'number' }).notNull(),
});

/** The people who run this server. Only `openpixel-cloud create-admin` adds one: no sign-up ever becomes an admin. */
export const serverAdmin = pgTable('server_admin', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => user.id, { onDelete: 'cascade' }),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
});
