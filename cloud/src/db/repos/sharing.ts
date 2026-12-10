/* Sharing a file: its share link and its guests (people outside its space who opened the link while signed in).
   Everything runs as the actor under row-level security (0007_sharing_security.sql): only someone who runs the file's
   space sees or changes its link and grants, a guest sees their own grant, and a grant can only be made by the
   person it is for, with the file's link in hand. The link's secret is never stored: only its SHA-256.
   Narrowing access (a new secret, no link, a guest removed or lowered) counts the file's room epoch up, so live
   sockets are checked again and tickets from before stop working. */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { and, asc, desc, eq, isNull, sql } from 'drizzle-orm';
import type { Db } from '..';
import type { DocRole } from '../../access';
import { user } from '../schema/auth';
import { document, documentGrant, shareLink } from '../schema/app';
import { asActor, type DocumentRow, docRole, grantOf } from './documents';
import { member } from '../schema/auth';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
export type GrantRole = 'editor' | 'viewer';

/** A fresh link secret: 32 random bytes, base64url (43 characters). */
export const newSecret = (): string => randomBytes(32).toString('base64url');
export const hashSecret = (secret: string): string => createHash('sha256').update(secret, 'utf8').digest('hex');

export interface LinkRow {
  role: GrantRole;
  createdAt: Date;
}
export interface GuestRow {
  userId: string;
  name: string;
  role: GrantRole;
  since: Date;
}

const bumpEpoch = (tx: Tx, docId: string) => tx.update(document).set({ roomEpoch: sql`${document.roomEpoch} + 1` }).where(eq(document.id, docId));

/** The file's link (without its secret) and guests. Null when the actor can't see the link (they don't run the
    file's space): callers have checked doc.share first, so this only happens if access changed meanwhile. */
export function sharing(db: Db, actorId: string, docId: string): Promise<{ link: LinkRow | null; guests: GuestRow[] }> {
  return asActor(db, actorId, async (tx) => {
    const links = await tx.select({ role: shareLink.role, createdAt: shareLink.createdAt }).from(shareLink).where(eq(shareLink.documentId, docId)).limit(1);
    const guests = await tx
      .select({ userId: documentGrant.userId, name: user.name, role: documentGrant.role, since: documentGrant.createdAt })
      .from(documentGrant)
      .innerJoin(user, eq(user.id, documentGrant.userId))
      .where(eq(documentGrant.documentId, docId))
      .orderBy(asc(user.name), asc(documentGrant.userId))
      .limit(1000);
    const link = links[0];
    return {
      link: link ? { role: link.role as GrantRole, createdAt: link.createdAt } : null,
      guests: guests.map((g) => ({ ...g, role: g.role as GrantRole })),
    };
  });
}

/** Turns the link on with this role, or changes its role. A new link's secret is returned (once); changing the role
    keeps the secret. Lowering it to viewer lowers every guest editor too. */
export function setLink(db: Db, actorId: string, docId: string, role: GrantRole): Promise<{ link: LinkRow; secret: string | null } | null> {
  return asActor(db, actorId, async (tx) => {
    const existing = await tx.select({ role: shareLink.role }).from(shareLink).where(eq(shareLink.documentId, docId)).limit(1);
    if (existing[0]) {
      const [row] = await tx.update(shareLink).set({ role }).where(eq(shareLink.documentId, docId)).returning({ role: shareLink.role, createdAt: shareLink.createdAt });
      if (role === 'viewer' && existing[0].role === 'editor') {
        await tx.update(documentGrant).set({ role: 'viewer' }).where(and(eq(documentGrant.documentId, docId), eq(documentGrant.role, 'editor')));
        await bumpEpoch(tx, docId);
      }
      return row ? { link: { role: row.role as GrantRole, createdAt: row.createdAt }, secret: null } : null;
    }
    const secret = newSecret();
    // team_id / owner_id are filled from the document by the share_link_space trigger.
    const [row] = await tx
      .insert(shareLink)
      .values({ documentId: docId, secretHash: hashSecret(secret), role, createdBy: actorId, ownerId: actorId })
      .returning({ role: shareLink.role, createdAt: shareLink.createdAt });
    return row ? { link: { role: row.role as GrantRole, createdAt: row.createdAt }, secret } : null;
  });
}

/** A new secret for the link (the old one stops working) and no guests: everyone who came in by the old link is out.
    Null when there is no link. */
export function resetLink(db: Db, actorId: string, docId: string): Promise<{ link: LinkRow; secret: string } | null> {
  return asActor(db, actorId, async (tx) => {
    const secret = newSecret();
    const [row] = await tx
      .update(shareLink)
      .set({ secretHash: hashSecret(secret), createdAt: new Date(), createdBy: actorId })
      .where(eq(shareLink.documentId, docId))
      .returning({ role: shareLink.role, createdAt: shareLink.createdAt });
    if (!row) return null;
    await tx.delete(documentGrant).where(eq(documentGrant.documentId, docId));
    await bumpEpoch(tx, docId);
    return { link: { role: row.role as GrantRole, createdAt: row.createdAt }, secret };
  });
}

/** No link and no guests any more. False when there was no link. */
export function removeLink(db: Db, actorId: string, docId: string): Promise<boolean> {
  return asActor(db, actorId, async (tx) => {
    const r = await tx.delete(shareLink).where(eq(shareLink.documentId, docId)).returning({ id: shareLink.id });
    await tx.delete(documentGrant).where(eq(documentGrant.documentId, docId));
    await bumpEpoch(tx, docId);
    return r.length > 0;
  });
}

/** A guest's role; false when they are not a guest of the file. */
export function setGuestRole(db: Db, actorId: string, docId: string, userId: string, role: GrantRole): Promise<boolean> {
  return asActor(db, actorId, async (tx) => {
    const r = await tx
      .update(documentGrant)
      .set({ role })
      .where(and(eq(documentGrant.documentId, docId), eq(documentGrant.userId, userId)))
      .returning({ id: documentGrant.userId });
    if (r.length) await bumpEpoch(tx, docId);
    return r.length > 0;
  });
}

/** Takes a guest's access away (by whoever runs the space, or by the guest themselves). */
export function removeGuest(db: Db, actorId: string, docId: string, userId: string): Promise<boolean> {
  return asActor(db, actorId, async (tx) => {
    const r = await tx
      .delete(documentGrant)
      .where(and(eq(documentGrant.documentId, docId), eq(documentGrant.userId, userId)))
      .returning({ id: documentGrant.userId });
    // The guest can no longer see the document to count its epoch up; the relay checks their socket again anyway.
    if (r.length && userId !== actorId) await bumpEpoch(tx, docId);
    return r.length > 0;
  });
}

/** The link of this document, if `secret` is its secret (compared in constant time). */
export async function findLink(db: Db, docId: string, secret: string): Promise<{ id: string; role: GrantRole; teamId: string | null; ownerId: string | null } | null> {
  const rows = await db.execute<{ id: string; role: string; secret_hash: string; team_id: string | null; owner_id: string | null }>(
    sql`select id, role, secret_hash, team_id, owner_id from app_find_link(${docId})`,
  );
  const link = rows.rows[0];
  if (!link) return null;
  const want = Buffer.from(link.secret_hash, 'hex');
  const got = Buffer.from(hashSecret(secret), 'hex');
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  return { id: link.id, role: link.role as GrantRole, teamId: link.team_id, ownerId: link.owner_id };
}

/** Opens a file by its link while signed in: someone who can see it already (its space) just gets it; anyone else
    becomes its guest with the link's role (an existing guest keeps theirs, which may have been lowered). Null when
    the document is gone or in the trash. */
export function openLink(db: Db, actorId: string, docId: string, link: { id: string; role: GrantRole }): Promise<{ doc: DocumentRow; joined: boolean } | null> {
  return asActor(db, actorId, async (tx) => {
    await tx.execute(sql`select set_config('app.link_id', ${link.id}, true)`);
    const rows = await tx
      .select({ id: document.id, ownerId: document.ownerId, teamId: document.teamId, deletedAt: document.deletedAt, head: document.headRevision, role: member.role })
      .from(document)
      .leftJoin(member, and(eq(member.organizationId, document.teamId), eq(member.userId, actorId)))
      .where(eq(document.id, docId))
      .limit(1);
    const d = rows[0];
    if (!d || d.deletedAt || d.head < 1) return null;
    let joined = false;
    if (d.ownerId !== actorId && !d.role) {
      // team_id / owner_id are filled from the document by the document_grant_space trigger.
      const r = await tx
        .insert(documentGrant)
        .values({ documentId: docId, userId: actorId, role: link.role, ownerId: actorId })
        .onConflictDoNothing()
        .returning({ id: documentGrant.userId });
      joined = r.length > 0;
    }
    // From here on the person's own access counts, not the link's.
    await tx.execute(sql`select set_config('app.link_id', '', true)`);
    const [doc] = await docsFor(tx, actorId, eq(document.id, docId), 1);
    return doc ? { doc, joined } : null;
  });
}

async function docsFor(tx: Tx, actorId: string, where: ReturnType<typeof eq>, limit: number): Promise<DocumentRow[]> {
  const rows = await tx
    .select({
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
    })
    .from(document)
    .leftJoin(member, and(eq(member.organizationId, document.teamId), eq(member.userId, actorId)))
    .leftJoin(documentGrant, grantOf(actorId))
    .where(where)
    .orderBy(desc(document.updatedAt), asc(document.id))
    .limit(limit);
  return rows.flatMap((r) => {
    const role = docRole(actorId, r);
    if (!role) return [];
    const { grant, ...rest } = r;
    void grant;
    return [{ ...rest, kind: r.kind as DocumentRow['kind'], role: role as DocRole }];
  });
}

/** Files shared with the actor (they are a guest), newest first; not the trash. */
export function sharedWithMe(db: Db, actorId: string): Promise<DocumentRow[]> {
  return asActor(db, actorId, async (tx) => {
    const rows = await docsFor(tx, actorId, and(isNull(document.deletedAt), sql`${document.headRevision} >= 1`, sql`exists (select 1 from ${documentGrant} g where g.document_id = ${document.id} and g.user_id = ${actorId})`)!, 5000);
    return rows.filter((d) => d.role === 'guest-edit' || d.role === 'guest-view');
  });
}

/** A signed-out visitor's view of a file through its link (GUEST_LINKS=anyone): the document and its head revision's
    storage key, read with only the link's id set (no actor). Null when gone or in the trash. */
export function viewByLink(db: Db, linkId: string, docId: string): Promise<{ doc: Omit<DocumentRow, 'role'>; key: string; sha256: string; number: number } | null> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.link_id', ${linkId}, true)`);
    const rows = await tx.execute<{ id: string; team_id: string | null; owner_id: string | null; name: string; kind: string; head_revision: number; size: string | number; sha256: string; updated_at: Date; storage_key: string }>(sql`
      select d.id, d.team_id, d.owner_id, d.name, d.kind, d.head_revision, d.size, d.sha256, d.updated_at, r.storage_key
      from document d join revision r on r.document_id = d.id and r.number = d.head_revision
      where d.id = ${docId} and d.deleted_at is null and d.head_revision >= 1 limit 1`);
    const r = rows.rows[0];
    if (!r) return null;
    return {
      doc: {
        id: r.id,
        teamId: r.team_id,
        ownerId: r.owner_id,
        name: r.name,
        kind: r.kind as DocumentRow['kind'],
        headRevision: r.head_revision,
        size: Number(r.size),
        sha256: r.sha256,
        updatedAt: new Date(r.updated_at),
        deletedAt: null,
      },
      key: r.storage_key,
      sha256: r.sha256,
      number: r.head_revision,
    };
  });
}
