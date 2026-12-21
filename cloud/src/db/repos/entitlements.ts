/* Plans in the database (billing on): each team's Stripe customer and subscription as last fetched from Stripe
   (`entitlement`), and the Stripe events already handled (`stripe_event`). Neither table has row-level security:
   only the server reads them, never on a person's behalf. */
import { and, count, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import type { Db } from '..';
import { member } from '../schema/auth';
import { entitlement, stripeEvent } from '../schema/app';
import type { Tx } from './documents';

/** Stripe statuses that keep a plan's collaboration on. past_due: Stripe is still retrying the payment. */
export const ACTIVE_STATUSES = ['active', 'trialing', 'past_due'] as const;
/** Team roles that take a seat. */
export const SEAT_ROLES = ['admin', 'editor'] as const;

const LOCK_SEATS = 0x6f70_0003;

export type Entitlement = typeof entitlement.$inferSelect;

export async function get(db: Db | Tx, teamId: string): Promise<Entitlement | null> {
  const rows = await db.select().from(entitlement).where(eq(entitlement.teamId, teamId)).limit(1);
  return rows[0] ?? null;
}

/** Records the team's new Stripe customer unless it has one; returns the one it has now. */
export async function keepCustomer(db: Db, teamId: string, customerId: string, livemode: boolean): Promise<string> {
  await db.insert(entitlement).values({ teamId, stripeCustomerId: customerId, livemode }).onConflictDoNothing({ target: entitlement.teamId });
  return (await get(db, teamId))!.stripeCustomerId;
}

/** The entitlement of a Stripe customer, locked for the rest of the transaction. */
export async function lockByCustomer(tx: Tx, customerId: string): Promise<Entitlement | null> {
  const rows = await tx.select().from(entitlement).where(eq(entitlement.stripeCustomerId, customerId)).for('update').limit(1);
  return rows[0] ?? null;
}

export async function setSubscription(
  tx: Tx,
  teamId: string,
  next: { stripeSubscriptionId: string; status: string; seats: number; currentPeriodEnd: Date | null; cancelAtPeriodEnd: boolean },
): Promise<void> {
  await tx
    .update(entitlement)
    .set({ ...next, updatedAt: new Date() })
    .where(eq(entitlement.teamId, teamId));
}

/** Stores a Stripe event's id; false when it was stored already (a replay or a duplicate). A second transaction
    storing the same id waits for the first, then gets false. */
export async function recordEvent(db: Db | Tx, id: string, type: string): Promise<boolean> {
  const fresh = await db.insert(stripeEvent).values({ id, type }).onConflictDoNothing().returning({ id: stripeEvent.id });
  return fresh.length > 0;
}

/** Subscriptions to check with Stripe, and customers that went to checkout but have none yet. */
export async function subscriptionIds(db: Db): Promise<string[]> {
  const rows = await db.select({ id: entitlement.stripeSubscriptionId }).from(entitlement).where(isNotNull(entitlement.stripeSubscriptionId));
  return rows.map((r) => r.id!);
}
export async function customersWithoutSubscription(db: Db): Promise<string[]> {
  const rows = await db.select({ id: entitlement.stripeCustomerId }).from(entitlement).where(isNull(entitlement.stripeSubscriptionId));
  return rows.map((r) => r.id);
}

/** Editors and admins in the team now. */
export async function seatsUsed(db: Db | Tx, teamId: string): Promise<number> {
  const [r] = await db
    .select({ n: count() })
    .from(member)
    .where(and(eq(member.organizationId, teamId), inArray(member.role, [...SEAT_ROLES])));
  return r?.n ?? 0;
}

/** The person holds a seat in a team whose plan is active. */
export async function holdsPaidSeat(db: Db, userId: string): Promise<boolean> {
  const rows = await db
    .select({ one: sql`1` })
    .from(member)
    .innerJoin(entitlement, eq(entitlement.teamId, member.organizationId))
    .where(and(eq(member.userId, userId), inArray(member.role, [...SEAT_ROLES]), inArray(entitlement.status, [...ACTIVE_STATUSES])))
    .limit(1);
  return rows.length > 0;
}

/** Waits for any other seat change in the team, until the transaction ends. */
export async function lockSeats(tx: Tx, teamId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(${LOCK_SEATS}, hashtext(${teamId}))`);
}
