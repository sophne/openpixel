/* Files in the Cloud: documents, their revisions and named versions, and each space's storage use. Every function runs
   inside asActor(): one transaction with app.actor_id set, so Postgres row-level security (0003_documents_security.sql)
   only lets it see and change what that person may, whatever the WHERE clauses below say. Content bytes are not here:
   callers pass a `store` step that puts them into storage while the transaction (and the document's lock) is held, so
   the cleanup worker can never delete an object a save is about to point at. */
import { and, asc, desc, eq, inArray, isNotNull, isNull, lte, notExists, sql } from 'drizzle-orm';
import type { Db } from '..';
import type { DocRole, SpaceRole, TeamRole } from '../../access';
import { member, organization, user } from '../schema/auth';
import { auditEvent, document, documentGrant, revision, storageGarbage, storageUsage, version } from '../schema/app';

export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** Advisory lock namespaces (two-key form): one document's content, and the cleanup job. */
export const LOCK_DOCUMENT = 0x6f70_0001;
export const LOCK_CLEANUP = 0x6f70_0002;

/** Unnamed revisions kept per document; older ones are pruned when a new one is saved (named versions stay). */
export const KEEP_REVISIONS = 50;

/** A space as the repository addresses it. */
export type SpaceRef = { kind: 'personal'; ownerId: string } | { kind: 'team'; teamId: string };

export interface DocumentRow {
  id: string;
  teamId: string | null;
  ownerId: string | null;
  name: string;
  kind: 'sprite' | 'model' | 'canvas';
  headRevision: number;
  size: number;
  sha256: string;
  updatedAt: Date;
  deletedAt: Date | null;
  role: DocRole;
}

export class Conflict extends Error {
  constructor(readonly current: DocumentRow) {
    super('the document changed since that revision');
    this.name = 'Conflict';
  }
}
export class QuotaExceeded extends Error {
  constructor() {
    super('not enough storage left');
    this.name = 'QuotaExceeded';
  }
}
export class InTrash extends Error {
  constructor() {
    super('the document is in the trash');
    this.name = 'InTrash';
  }
}

/** Runs `fn` in one transaction as this person: row-level security sees them, and nobody else. */
export function asActor<T>(db: Db, actorId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.actor_id', ${actorId}, true)`);
    return fn(tx);
  });
}

const lockDocument = (tx: Tx, id: string) => tx.execute(sql`select pg_advisory_xact_lock(${LOCK_DOCUMENT}, hashtext(${id}))`);

const columns = {
  id: document.id,
  teamId: document.teamId,
  ownerId: document.ownerId,
  name: document.name,
  kind: document.kind,
  headRevision: document.headRevision,
  size: document.size,
  sha256: document.sha256,
  updatedAt: document.updatedAt,
  deletedAt: document.deletedAt,
  role: member.role,
  grant: documentGrant.role,
};

/** The actor's role on a document: their space's, else their grant's (guest). Rows come from queries that join the
    actor's membership and grant; row-level security has already dropped documents they may not see. */
export function docRole(actorId: string, r: { ownerId: string | null; role: string | null; grant: string | null }): DocRole | null {
  if (r.ownerId === actorId) return 'owner';
  if (r.role) return r.role as TeamRole;
  if (r.grant) return r.grant === 'editor' ? 'guest-edit' : 'guest-view';
  return null;
}

function withRole(actorId: string, r: Omit<DocumentRow, 'role' | 'kind'> & { kind: string; role: string | null; grant: string | null }): DocumentRow {
  const { grant, ...rest } = r;
  void grant;
  return { ...rest, kind: r.kind as DocumentRow['kind'], role: docRole(actorId, r) ?? 'viewer' };
}

/** Joins the actor's grant on each document (guests). */
export const grantOf = (actorId: string) => and(eq(documentGrant.documentId, document.id), eq(documentGrant.userId, actorId));

/** The actor's role in a space, or null (someone else's own files, a team they're not in, no such team). */
export async function spaceRole(tx: Tx, actorId: string, space: SpaceRef): Promise<SpaceRole | null> {
  if (space.kind === 'personal') return space.ownerId === actorId ? 'owner' : null;
  const rows = await tx
    .select({ role: member.role })
    .from(member)
    .where(and(eq(member.organizationId, space.teamId), eq(member.userId, actorId)))
    .limit(1);
  return (rows[0]?.role as TeamRole | undefined) ?? null;
}

const inSpace = (space: SpaceRef) => (space.kind === 'personal' ? eq(document.ownerId, space.ownerId) : eq(document.teamId, space.teamId));
const spaceOf = (d: { teamId: string | null; ownerId: string | null }): SpaceRef =>
  d.teamId ? { kind: 'team', teamId: d.teamId } : { kind: 'personal', ownerId: d.ownerId! };

export interface SpaceRow {
  space: SpaceRef;
  name: string;
  role: SpaceRole;
  usedBytes: number;
  /** A limit set for this space alone (by a server admin); null: its plan's. */
  limitBytes: number | null;
}

/** The actor's own files first, then each of their teams. */
export async function spacesForActor(db: Db, actorId: string): Promise<SpaceRow[]> {
  return asActor(db, actorId, async (tx) => {
    const teams = await tx
      .select({ id: organization.id, name: organization.name, role: member.role })
      .from(member)
      .innerJoin(organization, eq(organization.id, member.organizationId))
      .where(eq(member.userId, actorId))
      .orderBy(asc(organization.name), asc(organization.id));
    const usage = await tx.select().from(storageUsage);
    const use = (s: SpaceRef) => {
      const u = usage.find((r) => (s.kind === 'personal' ? r.ownerId === s.ownerId : r.teamId === s.teamId));
      return { usedBytes: u?.usedBytes ?? 0, limitBytes: u?.limitBytes ?? null };
    };
    const me: SpaceRef = { kind: 'personal', ownerId: actorId };
    return [
      { space: me, name: 'My files', role: 'owner' as const, ...use(me) },
      ...teams.map((t) => {
        const s: SpaceRef = { kind: 'team', teamId: t.id };
        return { space: s, name: t.name, role: t.role as TeamRole, ...use(s) };
      }),
    ];
  });
}

async function selectDocs(tx: Tx, actorId: string, where: ReturnType<typeof and>, limit = 5000): Promise<DocumentRow[]> {
  const rows = await tx
    .select(columns)
    .from(document)
    .leftJoin(member, and(eq(member.organizationId, document.teamId), eq(member.userId, actorId)))
    .leftJoin(documentGrant, grantOf(actorId))
    .where(where)
    .orderBy(desc(document.updatedAt), asc(document.id))
    .limit(limit);
  return rows.map((r) => withRole(actorId, r));
}

/** A space's files (or its trash). Only finished uploads (revision ≥ 1) are listed. */
export async function list(db: Db, actorId: string, space: SpaceRef, trash: boolean): Promise<DocumentRow[]> {
  return asActor(db, actorId, (tx) =>
    selectDocs(tx, actorId, and(inSpace(space), trash ? isNotNull(document.deletedAt) : isNull(document.deletedAt), sql`${document.headRevision} >= 1`)),
  );
}

async function getIn(tx: Tx, actorId: string, id: string, lock = false): Promise<DocumentRow | null> {
  if (lock) {
    await lockDocument(tx, id);
    await tx.execute(sql`select 1 from ${document} where ${document.id} = ${id} for update`);
  }
  const rows = await selectDocs(tx, actorId, and(eq(document.id, id), sql`${document.headRevision} >= 1`), 1);
  return rows[0] ?? null;
}

/** One document the actor can see, with their role; null for anything else. */
export function get(db: Db, actorId: string, id: string): Promise<DocumentRow | null> {
  return asActor(db, actorId, (tx) => getIn(tx, actorId, id));
}

/** Where a revision's bytes are (null: no such revision, or a document the actor can't see). */
export function revisionKey(db: Db, actorId: string, id: string, number: number | 'head'): Promise<{ key: string; sha256: string; number: number } | null> {
  return asActor(db, actorId, async (tx) => {
    const doc = await getIn(tx, actorId, id);
    if (!doc) return null;
    const n = number === 'head' ? doc.headRevision : number;
    const rows = await tx
      .select({ key: revision.storageKey, sha256: revision.sha256, number: revision.number })
      .from(revision)
      .where(and(eq(revision.documentId, id), eq(revision.number, n)))
      .limit(1);
    return rows[0] ?? null;
  });
}

async function ensureUsageRow(tx: Tx, space: SpaceRef): Promise<void> {
  if (space.kind === 'personal') await tx.insert(storageUsage).values({ ownerId: space.ownerId }).onConflictDoNothing({ target: storageUsage.ownerId });
  else await tx.insert(storageUsage).values({ teamId: space.teamId }).onConflictDoNothing({ target: storageUsage.teamId });
}

const usageOf = (space: SpaceRef) => (space.kind === 'personal' ? eq(storageUsage.ownerId, space.ownerId) : eq(storageUsage.teamId, space.teamId));

/** Takes `bytes` from the space's allowance, or throws QuotaExceeded: one conditional UPDATE, so uploads running at
    the same time can't pass the limit together. */
async function reserve(tx: Tx, space: SpaceRef, bytes: number, defaultLimit: number): Promise<void> {
  await ensureUsageRow(tx, space);
  const done = await tx
    .update(storageUsage)
    .set({ usedBytes: sql`${storageUsage.usedBytes} + ${bytes}` })
    .where(and(usageOf(space), sql`${storageUsage.usedBytes} + ${bytes} <= coalesce(${storageUsage.limitBytes}, ${defaultLimit})`))
    .returning({ used: storageUsage.usedBytes });
  if (done.length === 0) throw new QuotaExceeded();
}

async function release(tx: Tx, space: SpaceRef, bytes: number): Promise<void> {
  if (bytes <= 0) return;
  await tx
    .update(storageUsage)
    .set({ usedBytes: sql`greatest(${storageUsage.usedBytes} - ${bytes}, 0)` })
    .where(usageOf(space));
}

async function audit(tx: Tx, actorId: string, doc: { id: string; teamId: string | null }, action: string, detail?: Record<string, string | number | boolean | null>): Promise<void> {
  await tx.insert(auditEvent).values({ actorId, teamId: doc.teamId, documentId: doc.id, action, detail: detail ?? null });
}

/** Queues a stored object for deletion (the cleanup worker removes it once no revision refers to it). */
export async function queueGarbage(db: Db | Tx, key: string, documentId: string): Promise<void> {
  await db.insert(storageGarbage).values({ key, documentId }).onConflictDoNothing();
}

/** Drops unnamed revisions beyond the newest KEEP_REVISIONS; their space gets the bytes back and objects no longer
    used are queued for deletion. */
async function prune(tx: Tx, doc: { id: string; teamId: string | null; ownerId: string | null }, head: number): Promise<void> {
  const cutoff = head - KEEP_REVISIONS;
  if (cutoff < 1) return;
  const gone = await tx
    .delete(revision)
    .where(
      and(
        eq(revision.documentId, doc.id),
        lte(revision.number, cutoff),
        notExists(tx.select({ one: sql`1` }).from(version).where(eq(version.revisionId, revision.id))),
      ),
    )
    .returning({ key: revision.storageKey, size: revision.size });
  if (gone.length === 0) return;
  await release(tx, spaceOf(doc), gone.reduce((n, r) => n + r.size, 0));
  const keys = [...new Set(gone.map((r) => r.key))];
  const still = await tx.select({ key: revision.storageKey }).from(revision).where(and(eq(revision.documentId, doc.id), inArray(revision.storageKey, keys)));
  for (const key of keys) if (!still.some((s) => s.key === key)) await queueGarbage(tx, key, doc.id);
}

export interface Content {
  key: string;
  sha256: string;
  size: number;
  /** Puts the bytes into storage (called inside the transaction, after the checks; skipped when the key is in use). */
  store(): Promise<void>;
}

async function addRevision(tx: Tx, actorId: string, doc: { id: string; teamId: string | null; ownerId: string | null }, number: number, content: Content, kind?: string): Promise<void> {
  const known = await tx.select({ one: sql`1` }).from(revision).where(and(eq(revision.documentId, doc.id), eq(revision.storageKey, content.key))).limit(1);
  if (known.length === 0) await content.store();
  await tx.insert(revision).values({ documentId: doc.id, number, storageKey: content.key, size: content.size, sha256: content.sha256, createdBy: actorId });
  await tx
    .update(document)
    .set({ headRevision: number, size: content.size, sha256: content.sha256, updatedAt: new Date(), ...(kind ? { kind } : {}) })
    .where(eq(document.id, doc.id));
  await prune(tx, doc, number);
}

/** A new document with its first revision. `id` is made by the caller (it is part of the storage key). */
export function create(
  db: Db,
  actorId: string,
  input: { id: string; space: SpaceRef; name: string; kind: string; content: Content; defaultLimit: number; action?: string },
): Promise<DocumentRow> {
  return asActor(db, actorId, async (tx) => {
    await lockDocument(tx, input.id);
    const s = input.space;
    const row = { id: input.id, teamId: s.kind === 'team' ? s.teamId : null, ownerId: s.kind === 'personal' ? s.ownerId : null };
    await tx.insert(document).values({ ...row, name: input.name, kind: input.kind, createdBy: actorId });
    await reserve(tx, s, input.content.size, input.defaultLimit);
    await addRevision(tx, actorId, row, 1, input.content);
    await audit(tx, actorId, row, input.action ?? 'doc.created', { size: input.content.size });
    const made = await getIn(tx, actorId, input.id);
    if (!made) throw new Error('document not created');
    return made;
  });
}

/** A new revision on top of `base`. Throws Conflict (with the document as it is) when `base` isn't the head. */
export function write(
  db: Db,
  actorId: string,
  input: { id: string; base: number; kind: string; content: Content; defaultLimit: number; action?: string; detail?: Record<string, number> },
): Promise<DocumentRow | null> {
  return asActor(db, actorId, async (tx) => {
    const doc = await getIn(tx, actorId, input.id, true);
    if (!doc) return null;
    if (doc.deletedAt) throw new InTrash();
    if (doc.headRevision !== input.base) throw new Conflict(doc);
    await reserve(tx, spaceOf(doc), input.content.size, input.defaultLimit);
    await addRevision(tx, actorId, doc, doc.headRevision + 1, input.content, input.kind);
    await audit(tx, actorId, doc, input.action ?? 'doc.written', { revision: doc.headRevision + 1, size: input.content.size, ...input.detail });
    return getIn(tx, actorId, input.id);
  });
}

/** Makes an earlier revision the newest one again (a new revision with its content; nothing is lost). */
export function restoreRevision(db: Db, actorId: string, input: { id: string; base: number; number: number; defaultLimit: number }): Promise<DocumentRow | null> {
  return asActor(db, actorId, async (tx) => {
    const doc = await getIn(tx, actorId, input.id, true);
    if (!doc) return null;
    const rows = await tx.select().from(revision).where(and(eq(revision.documentId, doc.id), eq(revision.number, input.number))).limit(1);
    const old = rows[0];
    if (!old) return null;
    if (doc.deletedAt) throw new InTrash();
    if (doc.headRevision !== input.base) throw new Conflict(doc);
    await reserve(tx, spaceOf(doc), old.size, input.defaultLimit);
    const content: Content = { key: old.storageKey, sha256: old.sha256, size: old.size, store: async () => undefined };
    await addRevision(tx, actorId, doc, doc.headRevision + 1, content);
    await audit(tx, actorId, doc, 'doc.revision_restored', { from: input.number, revision: doc.headRevision + 1 });
    return getIn(tx, actorId, input.id);
  });
}

/** Renames, trashes or restores from the trash. Null when the actor can't see the document. */
export function update(db: Db, actorId: string, id: string, change: { name: string } | { trash: boolean }): Promise<DocumentRow | null> {
  return asActor(db, actorId, async (tx) => {
    const doc = await getIn(tx, actorId, id, true);
    if (!doc) return null;
    if ('name' in change) {
      await tx.update(document).set({ name: change.name, updatedAt: new Date() }).where(eq(document.id, id));
      await audit(tx, actorId, doc, 'doc.renamed');
    } else {
      await tx
        .update(document)
        .set(change.trash ? { deletedAt: new Date(), deletedBy: actorId, roomEpoch: sql`${document.roomEpoch} + 1` } : { deletedAt: null, deletedBy: null })
        .where(eq(document.id, id));
      await audit(tx, actorId, doc, change.trash ? 'doc.trashed' : 'doc.untrashed');
    }
    return getIn(tx, actorId, id);
  });
}

/** Moves a document to another space: its bytes count there from now on (QuotaExceeded if they don't fit). */
export function move(db: Db, actorId: string, id: string, to: SpaceRef, defaultLimit: number): Promise<DocumentRow | null> {
  return asActor(db, actorId, async (tx) => {
    const doc = await getIn(tx, actorId, id, true);
    if (!doc) return null;
    const from = spaceOf(doc);
    if (JSON.stringify(from) === JSON.stringify(to)) return doc;
    const [total] = await tx.select({ bytes: sql<string>`coalesce(sum(${revision.size}), 0)` }).from(revision).where(eq(revision.documentId, id));
    const bytes = Number(total?.bytes ?? 0);
    await reserve(tx, to, bytes, defaultLimit);
    await release(tx, from, bytes);
    await tx
      .update(document)
      .set({ teamId: to.kind === 'team' ? to.teamId : null, ownerId: to.kind === 'personal' ? to.ownerId : null, updatedAt: new Date(), roomEpoch: sql`${document.roomEpoch} + 1` })
      .where(eq(document.id, id));
    await audit(tx, actorId, doc, 'doc.moved_out');
    const moved = await getIn(tx, actorId, id);
    if (moved) await audit(tx, actorId, moved, 'doc.moved_in');
    return moved;
  });
}

/** Deletes a document in the trash for good: its revisions go, its space gets the bytes back, its objects are queued
    for deletion. Null when the actor can't see it; InTrash's opposite (not in the trash) answers false. */
export function purge(db: Db, actorId: string, id: string): Promise<boolean | null> {
  return asActor(db, actorId, async (tx) => {
    const doc = await getIn(tx, actorId, id, true);
    if (!doc) return null;
    if (!doc.deletedAt) return false;
    const revs = await tx.select({ key: revision.storageKey, size: revision.size }).from(revision).where(eq(revision.documentId, id));
    for (const key of new Set(revs.map((r) => r.key))) await queueGarbage(tx, key, id);
    await release(tx, spaceOf(doc), revs.reduce((n, r) => n + r.size, 0));
    const gone = await tx.delete(document).where(eq(document.id, id)).returning({ id: document.id });
    if (gone.length === 0) return null; // row-level security: only the owner or a team admin deletes
    await audit(tx, actorId, doc, 'doc.purged');
    return true;
  });
}

/** A document's revisions, newest first, with their authors and version names. */
export function revisions(db: Db, actorId: string, id: string): Promise<{ number: number; size: number; sha256: string; createdAt: Date; author: string | null; version: string | null }[] | null> {
  return asActor(db, actorId, async (tx) => {
    const doc = await getIn(tx, actorId, id);
    if (!doc) return null;
    return tx
      .select({ number: revision.number, size: revision.size, sha256: revision.sha256, createdAt: revision.createdAt, author: user.name, version: version.name })
      .from(revision)
      .leftJoin(user, eq(user.id, revision.createdBy))
      .leftJoin(version, eq(version.revisionId, revision.id))
      .where(eq(revision.documentId, id))
      .orderBy(desc(revision.number))
      .limit(1000);
  });
}

/** Names a revision (it is then kept for good). Renaming a named one replaces its name. Null: no such revision. */
export function nameVersion(db: Db, actorId: string, id: string, number: number, name: string): Promise<true | null> {
  return asActor(db, actorId, async (tx) => {
    const doc = await getIn(tx, actorId, id, true);
    if (!doc) return null;
    const rows = await tx.select({ id: revision.id }).from(revision).where(and(eq(revision.documentId, id), eq(revision.number, number))).limit(1);
    const rev = rows[0];
    if (!rev) return null;
    await tx
      .insert(version)
      .values({ documentId: id, revisionId: rev.id, name, createdBy: actorId })
      .onConflictDoUpdate({ target: version.revisionId, set: { name } });
    await audit(tx, actorId, doc, 'version.named', { revision: number });
    return true;
  });
}

// MARK: - Cleanup (src/jobs/cleanup.ts only)

/** Runs `fn` only if no other server instance is running the cleanup right now (the lock lives as long as `fn`). */
export async function withCleanupLock(db: Db, fn: () => Promise<void>): Promise<boolean> {
  return db.transaction(async (tx) => {
    const r = await tx.execute<{ got: boolean }>(sql`select pg_try_advisory_xact_lock(${LOCK_CLEANUP}, 0) as got`);
    if (!r.rows[0]?.got) return false;
    await fn();
    return true;
  });
}

/** Deletes documents trashed more than `days` ago (at most `max`); returns how many. */
export async function purgeExpiredTrash(db: Db, days: number, max: number): Promise<number> {
  const r = await db.execute(sql`select app_purge_expired_trash(${days}, ${max}) as id`);
  return r.rows.length;
}

/** Queued objects, oldest first. */
export async function garbage(db: Db, max: number): Promise<{ key: string; documentId: string }[]> {
  return db.select({ key: storageGarbage.key, documentId: storageGarbage.documentId }).from(storageGarbage).orderBy(asc(storageGarbage.at)).limit(max);
}

/** Under the document's lock: if no revision uses `key`, runs `remove` (the storage delete) and forgets the key; if
    one does (the same content was saved again), just forgets it. */
export async function collect(db: Db, item: { key: string; documentId: string }, remove: () => Promise<void>): Promise<'deleted' | 'kept'> {
  return db.transaction(async (tx) => {
    await lockDocument(tx, item.documentId);
    const r = await tx.execute<{ used: boolean }>(sql`select app_storage_key_in_use(${item.key}) as used`);
    const used = Boolean(r.rows[0]?.used);
    if (!used) await remove();
    await tx.delete(storageGarbage).where(eq(storageGarbage.key, item.key));
    return used ? 'kept' : 'deleted';
  });
}
