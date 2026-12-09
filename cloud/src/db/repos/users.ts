/* People, as the rest of the server needs them. Never returns password hashes, tokens or 2FA secrets. */
import { eq } from 'drizzle-orm';
import type { Db } from '..';
import { user } from '../schema/auth';
import { serverAdmin } from '../schema/app';

export interface Me {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
  twoFactorEnabled: boolean;
  serverAdmin: boolean;
}

export async function isServerAdmin(db: Db, userId: string): Promise<boolean> {
  const rows = await db.select({ userId: serverAdmin.userId }).from(serverAdmin).where(eq(serverAdmin.userId, userId)).limit(1);
  return rows.length > 0;
}

/** The signed-in person's own account. */
export async function me(db: Db, userId: string): Promise<Me | null> {
  const rows = await db
    .select({ id: user.id, name: user.name, email: user.email, emailVerified: user.emailVerified, twoFactorEnabled: user.twoFactorEnabled, admin: serverAdmin.userId })
    .from(user)
    .leftJoin(serverAdmin, eq(serverAdmin.userId, user.id))
    .where(eq(user.id, userId))
    .limit(1);
  const r = rows[0];
  if (!r) return null;
  return { id: r.id, name: r.name, email: r.email, emailVerified: r.emailVerified, twoFactorEnabled: r.twoFactorEnabled === true, serverAdmin: r.admin !== null };
}

export async function findIdByEmail(db: Db, email: string): Promise<string | null> {
  const rows = await db.select({ id: user.id }).from(user).where(eq(user.email, email.toLowerCase())).limit(1);
  return rows[0]?.id ?? null;
}

export async function makeServerAdmin(db: Db, userId: string): Promise<void> {
  await db.insert(serverAdmin).values({ userId }).onConflictDoNothing();
  await db.update(user).set({ emailVerified: true, updatedAt: new Date() }).where(eq(user.id, userId));
}
