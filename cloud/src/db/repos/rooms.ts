/* Live rooms in the database (src/collab/room.ts keeps them in memory): each room's compacted state, the updates since,
   and which person each Yjs client id belongs to. Everything runs as a person (asActor), so row-level security
   (0005_rooms_security.sql) applies: readers may load and start a room, only writers add updates in their own name. */
import { and, asc, eq, gt, inArray, lte, ne, or, sql } from 'drizzle-orm';
import type { Db } from '..';
import type { DocRole } from '../../access';
import { member } from '../schema/auth';
import { document, documentGrant, roomClient, roomState, roomUpdate } from '../schema/app';
import { asActor, docRole, grantOf } from './documents';

export interface RoomAccess {
  id: string;
  teamId: string | null;
  ownerId: string | null;
  epoch: number;
  head: number;
  kind: string;
  deleted: boolean;
  role: DocRole;
}

/** The document as a room needs it, if this person can see it (null otherwise). */
export function access(db: Db, actorId: string, docId: string): Promise<RoomAccess | null> {
  return asActor(db, actorId, async (tx) => {
    const rows = await tx
      .select({
        id: document.id,
        teamId: document.teamId,
        ownerId: document.ownerId,
        epoch: document.roomEpoch,
        head: document.headRevision,
        kind: document.kind,
        deletedAt: document.deletedAt,
        role: member.role,
        grant: documentGrant.role,
      })
      .from(document)
      .leftJoin(member, and(eq(member.organizationId, document.teamId), eq(member.userId, actorId)))
      .leftJoin(documentGrant, grantOf(actorId))
      .where(eq(document.id, docId))
      .limit(1);
    const r = rows[0];
    if (!r) return null;
    const role = docRole(actorId, r);
    if (!role) return null;
    return { id: r.id, teamId: r.teamId, ownerId: r.ownerId, epoch: r.epoch, head: r.head, kind: r.kind, deleted: r.deletedAt !== null, role };
  });
}

export interface StoredRoom {
  generation: string;
  state: Uint8Array;
  upto: number;
  revision: number;
  savedUpto: number;
  updates: { id: number; data: Uint8Array; authorId: string | null }[];
  clients: { clientId: number; userId: string }[];
}

/** The room as stored: its state and the updates after it (of the same generation), or null when it has none. */
export function load(db: Db, actorId: string, docId: string): Promise<StoredRoom | null> {
  return asActor(db, actorId, async (tx) => {
    const [s] = await tx.select().from(roomState).where(eq(roomState.documentId, docId)).limit(1);
    if (!s) return null;
    const updates = await tx
      .select({ id: roomUpdate.id, data: roomUpdate.data, authorId: roomUpdate.authorId })
      .from(roomUpdate)
      .where(and(eq(roomUpdate.documentId, docId), eq(roomUpdate.generation, s.generation), gt(roomUpdate.id, s.upto)))
      .orderBy(asc(roomUpdate.id));
    const clients = await tx
      .select({ clientId: roomClient.clientId, userId: roomClient.userId })
      .from(roomClient)
      .where(and(eq(roomClient.documentId, docId), eq(roomClient.generation, s.generation)));
    return { generation: s.generation, state: s.state, upto: s.upto, revision: s.revision, savedUpto: s.savedUpto, updates, clients };
  });
}

/** Starts the room (or starts it again) from a revision. With `replace` false nothing changes when a room is already
    stored (someone else started it first); either way the stored room is returned. */
export function start(db: Db, actorId: string, docId: string, input: { generation: string; state: Uint8Array; revision: number; replace: string | null }): Promise<StoredRoom> {
  return asActor(db, actorId, async (tx) => {
    const now = new Date();
    if (input.replace) {
      // Only the generation this server loaded is replaced: if another start won the race, that one stays.
      await tx
        .update(roomState)
        .set({ generation: input.generation, state: input.state, upto: 0, revision: input.revision, savedUpto: 0, updatedAt: now })
        .where(and(eq(roomState.documentId, docId), eq(roomState.generation, input.replace)));
    } else {
      await tx
        .insert(roomState)
        .values({ documentId: docId, generation: input.generation, state: input.state, revision: input.revision, upto: 0, savedUpto: 0 })
        .onConflictDoNothing();
    }
    const [s] = await tx.select().from(roomState).where(eq(roomState.documentId, docId)).limit(1);
    if (!s) throw new Error('room not stored');
    const updates = await tx
      .select({ id: roomUpdate.id, data: roomUpdate.data, authorId: roomUpdate.authorId })
      .from(roomUpdate)
      .where(and(eq(roomUpdate.documentId, docId), eq(roomUpdate.generation, s.generation), gt(roomUpdate.id, s.upto)))
      .orderBy(asc(roomUpdate.id));
    const clients = await tx
      .select({ clientId: roomClient.clientId, userId: roomClient.userId })
      .from(roomClient)
      .where(and(eq(roomClient.documentId, docId), eq(roomClient.generation, s.generation)));
    return { generation: s.generation, state: s.state, upto: s.upto, revision: s.revision, savedUpto: s.savedUpto, updates, clients };
  });
}

/** Claims Yjs client ids for a person. Answers the ids someone else had already claimed (empty: all fine). */
export function claim(db: Db, userId: string, docId: string, generation: string, ids: number[]): Promise<number[]> {
  return asActor(db, userId, async (tx) => {
    await tx
      .insert(roomClient)
      .values(ids.map((clientId) => ({ documentId: docId, generation, clientId, userId })))
      .onConflictDoNothing();
    const owners = await tx
      .select({ clientId: roomClient.clientId, userId: roomClient.userId })
      .from(roomClient)
      .where(and(eq(roomClient.documentId, docId), eq(roomClient.generation, generation), inArray(roomClient.clientId, ids)));
    return owners.filter((o) => o.userId !== userId).map((o) => o.clientId);
  });
}

/** Adds updates made by one person, in order; answers their ids. */
export function append(db: Db, authorId: string, docId: string, generation: string, updates: Uint8Array[]): Promise<number[]> {
  return asActor(db, authorId, async (tx) => {
    const rows = await tx
      .insert(roomUpdate)
      .values(updates.map((data) => ({ documentId: docId, generation, data, authorId })))
      .returning({ id: roomUpdate.id });
    return rows.map((r) => r.id).sort((a, b) => a - b);
  });
}

/** Folds the updates up to `upto` into `state` (and drops any left from earlier generations). Needs a writer. */
export function compact(db: Db, actorId: string, docId: string, generation: string, upto: number, state: Uint8Array): Promise<boolean> {
  return asActor(db, actorId, async (tx) => {
    const done = await tx
      .update(roomState)
      .set({ state, upto, updatedAt: new Date() })
      .where(and(eq(roomState.documentId, docId), eq(roomState.generation, generation), lte(roomState.upto, upto)))
      .returning({ id: roomState.documentId });
    if (done.length === 0) return false;
    await tx.delete(roomUpdate).where(and(eq(roomUpdate.documentId, docId), or(lte(roomUpdate.id, upto), ne(roomUpdate.generation, generation))));
    await tx.delete(roomClient).where(and(eq(roomClient.documentId, docId), ne(roomClient.generation, generation)));
    return true;
  });
}

/** The room's content up to update `upto` was saved as `revision`. */
export function saved(db: Db, actorId: string, docId: string, generation: string, revision: number, upto: number): Promise<void> {
  return asActor(db, actorId, async (tx) => {
    await tx
      .update(roomState)
      .set({ revision, savedUpto: sql`greatest(${roomState.savedUpto}, ${upto})`, updatedAt: new Date() })
      .where(and(eq(roomState.documentId, docId), eq(roomState.generation, generation)));
  });
}
