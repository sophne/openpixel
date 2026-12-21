/* Team invitations (Better Auth's `invitation` table; its own endpoints are switched off). An invitation is bound to
   one address: only a signed-in person whose verified email is that address may accept it, once, within 7 days. */
import { and, desc, eq, gt, sql } from 'drizzle-orm';
import type { Db } from '..';
import type { TeamRole } from '../../access';
import { invitation, member, organization, user } from '../schema/auth';
import { type Plans, takesSeat } from '../../billing/plans';

export const INVITATION_DAYS = 7;

/** A pending, unexpired invitation exists for this address (invite-only sign-up). */
export async function hasPendingFor(db: Db, email: string): Promise<boolean> {
  const rows = await db
    .select({ id: invitation.id })
    .from(invitation)
    .where(and(eq(sql`lower(${invitation.email})`, email.toLowerCase()), eq(invitation.status, 'pending'), gt(invitation.expiresAt, new Date())))
    .limit(1);
  return rows.length > 0;
}

export interface InvitationRow {
  id: string;
  teamId: string;
  teamName: string;
  email: string;
  role: TeamRole;
  inviter: string;
  expiresAt: Date;
}

const fields = {
  id: invitation.id,
  teamId: invitation.organizationId,
  teamName: organization.name,
  email: invitation.email,
  role: invitation.role,
  inviter: user.name,
  expiresAt: invitation.expiresAt,
};
const shape = (r: { role: string | null } & Omit<InvitationRow, 'role'>): InvitationRow => ({ ...r, role: (r.role ?? 'viewer') as TeamRole });
const pending = () => and(eq(invitation.status, 'pending'), gt(invitation.expiresAt, new Date()));

/** A new invitation; an earlier pending one to the same address for the same team is replaced. */
export async function create(db: Db, input: { teamId: string; email: string; role: TeamRole; inviterId: string }): Promise<InvitationRow> {
  const id = await db.transaction(async (tx) => {
    await tx
      .update(invitation)
      .set({ status: 'canceled' })
      .where(and(eq(invitation.organizationId, input.teamId), eq(sql`lower(${invitation.email})`, input.email.toLowerCase()), eq(invitation.status, 'pending')));
    const [row] = await tx
      .insert(invitation)
      .values({
        organizationId: input.teamId,
        email: input.email.toLowerCase(),
        role: input.role,
        status: 'pending',
        inviterId: input.inviterId,
        expiresAt: new Date(Date.now() + INVITATION_DAYS * 86400_000),
      })
      .returning({ id: invitation.id });
    return row!.id;
  });
  return (await get(db, id))!;
}

/** One invitation (any status) with its team's and inviter's names. */
export async function get(db: Db, id: string): Promise<(InvitationRow & { status: string }) | null> {
  const rows = await db
    .select({ ...fields, status: invitation.status })
    .from(invitation)
    .innerJoin(organization, eq(organization.id, invitation.organizationId))
    .innerJoin(user, eq(user.id, invitation.inviterId))
    .where(eq(invitation.id, id))
    .limit(1);
  const r = rows[0];
  return r ? { ...shape(r), status: r.status } : null;
}

/** A team's pending invitations, newest first. */
export async function listForTeam(db: Db, teamId: string): Promise<InvitationRow[]> {
  const rows = await db
    .select(fields)
    .from(invitation)
    .innerJoin(organization, eq(organization.id, invitation.organizationId))
    .innerJoin(user, eq(user.id, invitation.inviterId))
    .where(and(eq(invitation.organizationId, teamId), pending()))
    .orderBy(desc(invitation.createdAt))
    .limit(1000);
  return rows.map(shape);
}

/** Pending invitations sent to this address. */
export async function listForEmail(db: Db, email: string): Promise<InvitationRow[]> {
  const rows = await db
    .select(fields)
    .from(invitation)
    .innerJoin(organization, eq(organization.id, invitation.organizationId))
    .innerJoin(user, eq(user.id, invitation.inviterId))
    .where(and(eq(sql`lower(${invitation.email})`, email.toLowerCase()), pending()))
    .orderBy(desc(invitation.createdAt))
    .limit(1000);
  return rows.map(shape);
}

/** Withdraws a team's pending invitation; false when there is none with that id. */
export async function cancel(db: Db, teamId: string, id: string): Promise<boolean> {
  const r = await db
    .update(invitation)
    .set({ status: 'canceled' })
    .where(and(eq(invitation.id, id), eq(invitation.organizationId, teamId), eq(invitation.status, 'pending')))
    .returning({ id: invitation.id });
  return r.length > 0;
}

export type Answer = { ok: true; teamId: string } | { ok: false; reason: 'not-found' | 'unverified' | 'no-plan' | 'no-seat' };

/** Accepts (joins the team with the invitation's role) or declines an invitation to this person. Anything that
    isn't a pending, unexpired invitation to their own address is 'not-found'; accepting also needs that address
    to be verified. Single use: the row is locked, then marked. Someone already in the team keeps their role.
    Joining also needs the team's plan (billing on) and, as an editor or admin, a free seat: otherwise the
    invitation stays pending ('no-plan', 'no-seat') for when the team has them. */
export async function respond(db: Db, plans: Plans, id: string, person: { id: string; email: string; emailVerified: boolean }, accept: boolean): Promise<Answer> {
  return db.transaction(async (tx) => {
    const rows = await tx
      .select({ team: invitation.organizationId, email: invitation.email, role: invitation.role, status: invitation.status, expiresAt: invitation.expiresAt })
      .from(invitation)
      .where(eq(invitation.id, id))
      .for('update')
      .limit(1);
    const inv = rows[0];
    if (!inv || inv.status !== 'pending' || inv.expiresAt <= new Date() || inv.email.toLowerCase() !== person.email.toLowerCase()) {
      return { ok: false, reason: 'not-found' } as const;
    }
    if (accept && !person.emailVerified) return { ok: false, reason: 'unverified' } as const;
    if (accept && !(await plans.team(inv.team, tx)).collab) return { ok: false, reason: 'no-plan' } as const;
    if (accept && takesSeat(inv.role ?? 'viewer') && !(await plans.seatFree(tx, inv.team))) return { ok: false, reason: 'no-seat' } as const;
    await tx.update(invitation).set({ status: accept ? 'accepted' : 'rejected' }).where(eq(invitation.id, id));
    if (accept) {
      await tx
        .insert(member)
        .values({ organizationId: inv.team, userId: person.id, role: inv.role ?? 'viewer', createdAt: new Date() })
        .onConflictDoNothing({ target: [member.organizationId, member.userId] });
    }
    return { ok: true, teamId: inv.team } as const;
  });
}
