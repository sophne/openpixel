/* OpenPixel's own tables (Better Auth's are in ./auth.ts). Documents, revisions and versions have row-level security
   (drizzle/0003_documents_security.sql): the app only sees rows of spaces the request's actor belongs to. */
import { sql } from 'drizzle-orm';
import { bigint, boolean, check, customType, index, integer, jsonb, pgTable, primaryKey, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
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
    /** Counts up whenever access to the document may have narrowed (moved, trashed): room tickets from an older
        epoch stop working, and the relay closes their sockets. */
    roomEpoch: integer('room_epoch').notNull().default(0),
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

const bytea = customType<{ data: Uint8Array; driverData: Buffer }>({
  dataType: () => 'bytea',
  toDriver: (v) => Buffer.from(v.buffer, v.byteOffset, v.byteLength),
  fromDriver: (v) => new Uint8Array(v.buffer, v.byteOffset, v.byteLength),
});

/** A document's live room, kept as encoded Yjs updates (never a live document): `state` is everything up to
    room_update `upto` merged into one update. `generation` names this run of the room: it changes when the room
    starts again from a newer revision, so copies joined to the old one know to join fresh. `revision` is what the
    room's content was last saved as (or started from); updates after `saved_upto` are not in a revision yet. */
export const roomState = pgTable(
  'room_state',
  {
    documentId: uuid('document_id')
      .primaryKey()
      .references(() => document.id, { onDelete: 'cascade' }),
    generation: uuid('generation').notNull(),
    state: bytea('state').notNull(),
    upto: bigint('upto', { mode: 'number' }).notNull().default(0),
    revision: integer('revision').notNull(),
    savedUpto: bigint('saved_upto', { mode: 'number' }).notNull().default(0),
    updatedAt: when('updated_at').notNull().defaultNow(),
  },
  (t) => [check('room_state_revision', sql`${t.revision} >= 1 and ${t.upto} >= 0 and ${t.savedUpto} >= 0`)],
);

/** Updates to a room since its state was last compacted, in the order the relay took them. */
export const roomUpdate = pgTable(
  'room_update',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    documentId: uuid('document_id')
      .notNull()
      .references(() => document.id, { onDelete: 'cascade' }),
    generation: uuid('generation').notNull(),
    data: bytea('data').notNull(),
    authorId: uuid('author_id').references(() => user.id, { onDelete: 'set null' }),
    at: when('at').notNull().defaultNow(),
  },
  (t) => [index('room_update_document_idx').on(t.documentId, t.id)],
);

/** Which person each Yjs client id in a room belongs to: an id is claimed by the first person whose update uses it,
    and nobody else may write as it (their updates would corrupt that person's stream). */
export const roomClient = pgTable(
  'room_client',
  {
    documentId: uuid('document_id')
      .notNull()
      .references(() => document.id, { onDelete: 'cascade' }),
    generation: uuid('generation').notNull(),
    clientId: bigint('client_id', { mode: 'number' }).notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.documentId, t.generation, t.clientId] })],
);

/** Someone outside a file's space who may open it: given when they open its share link while signed in. `team_id` /
    `owner_id` copy the document's space, so row-level security can tell who manages the grant without reading
    `document` (whose own policy reads this table). A grant's role is the link's when given, and may be lowered. */
export const documentGrant = pgTable(
  'document_grant',
  {
    documentId: uuid('document_id')
      .notNull()
      .references(() => document.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    teamId: uuid('team_id').references(() => organization.id, { onDelete: 'cascade' }),
    ownerId: uuid('owner_id').references(() => user.id, { onDelete: 'cascade' }),
    role: text('role').notNull(),
    createdAt: when('created_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.documentId, t.userId] }),
    check('document_grant_role', sql`${t.role} in ('editor', 'viewer')`),
    check('document_grant_one_space', sql`(${t.teamId} is null) <> (${t.ownerId} is null)`),
    index('document_grant_user_idx').on(t.userId),
  ],
);

/** A document's share link (at most one). Only the SHA-256 of its secret is kept: the secret itself is shown once,
    when the link is made or reset. `team_id` / `owner_id` copy the document's space, as on document_grant. */
export const shareLink = pgTable(
  'share_link',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    documentId: uuid('document_id')
      .notNull()
      .references(() => document.id, { onDelete: 'cascade' }),
    teamId: uuid('team_id').references(() => organization.id, { onDelete: 'cascade' }),
    ownerId: uuid('owner_id').references(() => user.id, { onDelete: 'cascade' }),
    secretHash: text('secret_hash').notNull(),
    role: text('role').notNull(),
    createdBy: uuid('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: when('created_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('share_link_document_unique').on(t.documentId),
    uniqueIndex('share_link_secret_unique').on(t.secretHash),
    check('share_link_role', sql`${t.role} in ('editor', 'viewer')`),
    check('share_link_secret_hash', sql`${t.secretHash} ~ '^[0-9a-f]{64}$'`),
    check('share_link_one_space', sql`(${t.teamId} is null) <> (${t.ownerId} is null)`),
  ],
);

/** A team's plan (billing on): its Stripe customer, and its subscription as Stripe last said it was. Only the webhook
    and the reconciliation job write `status`, `seats` and the period, always from a subscription fetched from Stripe,
    never from a request. The customer is made by the server for this team, so a subscription is tied to a team by
    its customer, never by metadata someone could set. Read and written only by src/billing (no row-level security:
    nothing here is a person's work, and routes check the team role first). */
export const entitlement = pgTable(
  'entitlement',
  {
    teamId: uuid('team_id')
      .primaryKey()
      .references(() => organization.id, { onDelete: 'cascade' }),
    stripeCustomerId: text('stripe_customer_id').notNull(),
    stripeSubscriptionId: text('stripe_subscription_id'),
    /** Stripe's subscription status (active, trialing, past_due, canceled, …); null before the first subscription. */
    status: text('status'),
    /** Paid seats: the subscription's quantity. */
    seats: integer('seats').notNull().default(0),
    currentPeriodEnd: when('current_period_end'),
    cancelAtPeriodEnd: boolean('cancel_at_period_end').notNull().default(false),
    livemode: boolean('livemode').notNull(),
    updatedAt: when('updated_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('entitlement_customer_unique').on(t.stripeCustomerId),
    uniqueIndex('entitlement_subscription_unique').on(t.stripeSubscriptionId),
    check('entitlement_customer', sql`${t.stripeCustomerId} ~ '^cus_[A-Za-z0-9]+$'`),
    check('entitlement_subscription', sql`${t.stripeSubscriptionId} is null or ${t.stripeSubscriptionId} ~ '^sub_[A-Za-z0-9]+$'`),
    check('entitlement_seats', sql`${t.seats} between 0 and 100000`),
    check('entitlement_status', sql`${t.status} is null or char_length(${t.status}) between 1 and 40`),
  ],
);

/** Stripe events already handled: a replayed or duplicated event finds its id here and changes nothing. */
export const stripeEvent = pgTable(
  'stripe_event',
  {
    id: text('id').primaryKey(),
    type: text('type').notNull(),
    receivedAt: when('received_at').notNull().defaultNow(),
  },
  (t) => [check('stripe_event_id', sql`${t.id} ~ '^evt_[A-Za-z0-9]+$'`), index('stripe_event_received_idx').on(t.receivedAt)],
);
