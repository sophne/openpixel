/* OpenPixel's own tables (Better Auth's are in ./auth.ts). Documents, revisions and versions have row-level security
   (drizzle/0003_documents_security.sql): the app only sees rows of spaces the request's actor belongs to. */
import { sql } from 'drizzle-orm';
import { bigint, check, index, integer, jsonb, pgTable, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { organization, user } from './auth';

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

const when = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

/** A file in the Cloud. It lives in exactly one space: someone's own files (`owner_id`) or a team's (`team_id`). Its
    content is the head revision's; `deleted_at` set means it is in the trash. */
export const document = pgTable(
  'document',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    teamId: uuid('team_id').references(() => organization.id, { onDelete: 'cascade' }),
    ownerId: uuid('owner_id').references(() => user.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    kind: text('kind').notNull(),
    headRevision: integer('head_revision').notNull().default(0),
    size: bigint('size', { mode: 'number' }).notNull().default(0),
    sha256: text('sha256').notNull().default(''),
    createdBy: uuid('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: when('created_at').notNull().defaultNow(),
    updatedAt: when('updated_at').notNull().defaultNow(),
    deletedAt: when('deleted_at'),
    deletedBy: uuid('deleted_by').references(() => user.id, { onDelete: 'set null' }),
  },
  (t) => [
    check('document_one_space', sql`(${t.teamId} is null) <> (${t.ownerId} is null)`),
    check('document_name_length', sql`char_length(${t.name}) between 1 and 200`),
    check('document_kind', sql`${t.kind} in ('sprite', 'model', 'canvas')`),
    check('document_head', sql`${t.headRevision} >= 0 and ${t.size} >= 0`),
    index('document_team_idx').on(t.teamId),
    index('document_owner_idx').on(t.ownerId),
    index('document_deleted_idx').on(t.deletedAt),
  ],
);

/** Every saved state of a document. `number` counts up from 1; the bytes are in storage under `storage_key`. */
export const revision = pgTable(
  'revision',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    documentId: uuid('document_id')
      .notNull()
      .references(() => document.id, { onDelete: 'cascade' }),
    number: integer('number').notNull(),
    storageKey: text('storage_key').notNull(),
    size: bigint('size', { mode: 'number' }).notNull(),
    sha256: text('sha256').notNull(),
    createdBy: uuid('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: when('created_at').notNull().defaultNow(),
  },
  (t) => [
    unique('revision_document_number_unique').on(t.documentId, t.number),
    check('revision_number', sql`${t.number} >= 1 and ${t.size} >= 0`),
    check('revision_sha256', sql`${t.sha256} ~ '^[0-9a-f]{64}$'`),
    index('revision_key_idx').on(t.storageKey),
  ],
);

/** A revision someone named ("Before the colour pass"). Named revisions are never pruned. */
export const version = pgTable(
  'version',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    documentId: uuid('document_id')
      .notNull()
      .references(() => document.id, { onDelete: 'cascade' }),
    revisionId: uuid('revision_id')
      .notNull()
      .references(() => revision.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    createdBy: uuid('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: when('created_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('version_revision_unique').on(t.revisionId), check('version_name_length', sql`char_length(${t.name}) between 1 and 100`)],
);

/** Bytes kept per space, against its limit (null: the server's PLAN_STORAGE_MB). Uploads add to `used_bytes` with one
    conditional UPDATE inside their transaction, so parallel uploads can't go past the limit together. */
export const storageUsage = pgTable(
  'storage_usage',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    teamId: uuid('team_id').references(() => organization.id, { onDelete: 'cascade' }),
    ownerId: uuid('owner_id').references(() => user.id, { onDelete: 'cascade' }),
    usedBytes: bigint('used_bytes', { mode: 'number' }).notNull().default(0),
    limitBytes: bigint('limit_bytes', { mode: 'number' }),
  },
  (t) => [
    check('storage_usage_one_space', sql`(${t.teamId} is null) <> (${t.ownerId} is null)`),
    check('storage_usage_used', sql`${t.usedBytes} >= 0`),
    uniqueIndex('storage_usage_team_unique').on(t.teamId),
    uniqueIndex('storage_usage_owner_unique').on(t.ownerId),
  ],
);

/** What happened to files and teams, and who did it. The app role may only add rows (migrate revokes UPDATE/DELETE),
    so the log can't be rewritten by the server it records. Ids are plain values: entries outlive what they name. */
export const auditEvent = pgTable(
  'audit_event',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    at: when('at').notNull().defaultNow(),
    actorId: uuid('actor_id'),
    teamId: uuid('team_id'),
    documentId: uuid('document_id'),
    action: text('action').notNull(),
    detail: jsonb('detail').$type<Record<string, string | number | boolean | null>>(),
  },
  (t) => [index('audit_event_document_idx').on(t.documentId), index('audit_event_team_idx').on(t.teamId)],
);

/** Stored objects nobody needs any more (pruned revisions, purged documents, uploads whose save failed). The cleanup
    worker deletes each from storage once no revision refers to it, under the document's lock (see jobs/cleanup.ts). */
export const storageGarbage = pgTable(
  'storage_garbage',
  {
    key: text('key').primaryKey(),
    documentId: uuid('document_id').notNull(),
    at: when('at').notNull().defaultNow(),
  },
  (t) => [index('storage_garbage_at_idx').on(t.at)],
);
