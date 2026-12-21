/* One entry in the audit log, written as the person who did it (row-level security only takes entries in their own
   name; the app role can add entries but never change or delete them). */
import type { Db } from '..';
import { auditEvent } from '../schema/app';
import { asActor } from './documents';

export function record(
  db: Db,
  actorId: string,
  entry: { action: string; teamId?: string | null; documentId?: string | null; detail?: Record<string, string | number | boolean | null> },
): Promise<void> {
  return asActor(db, actorId, async (tx) => {
    await tx.insert(auditEvent).values({ actorId, teamId: entry.teamId ?? null, documentId: entry.documentId ?? null, action: entry.action, detail: entry.detail ?? null });
  });
}
