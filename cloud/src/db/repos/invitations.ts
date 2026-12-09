import { and, eq, gt, sql } from 'drizzle-orm';
import type { Db } from '..';
import { invitation } from '../schema/auth';

/** A pending, unexpired invitation exists for this address (invite-only sign-up). */
export async function hasPendingFor(db: Db, email: string): Promise<boolean> {
  const rows = await db
    .select({ id: invitation.id })
    .from(invitation)
    .where(and(eq(sql`lower(${invitation.email})`, email.toLowerCase()), eq(invitation.status, 'pending'), gt(invitation.expiresAt, new Date())))
    .limit(1);
  return rows.length > 0;
}
