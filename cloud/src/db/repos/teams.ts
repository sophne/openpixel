/* Teams (Better Auth's organizations) and their members. Every function takes the actor's user id and only ever
   returns teams that person belongs to: another team's id finds nothing. */
import { randomBytes } from 'node:crypto';
import { and, asc, count, eq, sql } from 'drizzle-orm';
import type { Db } from '..';
import type { TeamRole } from '../../access';
import { member, organization, user } from '../schema/auth';
import { asActor } from './documents';
import { type Plans, takesSeat } from '../../billing/plans';
import { document } from '../schema/app';

export interface TeamRow {
  id: string;
  name: string;
  slug: string;
  role: TeamRole;
}

export async function listForActor(db: Db, actorId: string): Promise<TeamRow[]> {
  const rows = await db
    .select({ id: organization.id, name: organization.name, slug: organization.slug, role: member.role })
    .from(member)
    .innerJoin(organization, eq(organization.id, member.organizationId))
    .where(eq(member.userId, actorId))
    .orderBy(asc(organization.name), asc(organization.id));
  return rows.map((r) => ({ ...r, role: r.role as TeamRole }));
}

/** The team, with the actor's role in it; null when it doesn't exist or the actor isn't a member. */
export async function getForActor(db: Db, actorId: string, teamId: string): Promise<TeamRow | null> {
  const rows = await db
    .select({ id: organization.id, name: organization.name, slug: organization.slug, role: member.role })
    .from(member)
    .innerJoin(organization, eq(organization.id, member.organizationId))
    .where(and(eq(member.userId, actorId), eq(member.organizationId, teamId)))
    .limit(1);
  const r = rows[0];
  return r ? { ...r, role: r.role as TeamRole } : null;
}

/** The actor's role in a team, or null (not a member, or no such team). */
export async function roleOf(db: Db, actorId: string, teamId: string): Promise<TeamRole | null> {
  return (await getForActor(db, actorId, teamId))?.role ?? null;
}

function slugify(name: string): string {
  const base = name
    .normalize('NFKD')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, '-')
    .slice(0, 40) || 'team';
  return `${base}-${randomBytes(4).toString('hex')}`;
}

/** A new team with the actor as its admin, in one transaction. */
export async function create(db: Db, actorId: string, name: string): Promise<TeamRow> {
  return db.transaction(async (tx) => {
    const now = new Date();
    const [team] = await tx.insert(organization).values({ name, slug: slugify(name), createdAt: now }).returning({ id: organization.id, name: organization.name, slug: organization.slug });
    if (!team) throw new Error('team not created');
    await tx.insert(member).values({ organizationId: team.id, userId: actorId, role: 'admin', createdAt: now });
    return { ...team, role: 'admin' as const };
  });
}

export interface MemberRow {
  userId: string;
  name: string;
  role: TeamRole;
}

/** Members of a team the actor belongs to ([] otherwise). Names and roles only: no emails. */
export async function membersForActor(db: Db, actorId: string, teamId: string): Promise<MemberRow[]> {
  if ((await roleOf(db, actorId, teamId)) === null) return [];
  const rows = await db
    .select({ userId: member.userId, name: user.name, role: member.role })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(eq(member.organizationId, teamId))
    .orderBy(asc(user.name), asc(member.userId));
  return rows.map((r) => ({ ...r, role: r.role as TeamRole }));
}

/** The change would leave the team without an admin (the database's member_team_keeps_admin trigger said no). */
export class LastAdmin extends Error {
  constructor() {
    super('a team must keep an admin');
    this.name = 'LastAdmin';
  }
}

/** Whether an error (or one it wraps) is the database refusing to leave a team without an admin. */
function isLastAdmin(e: unknown): boolean {
  for (let x: unknown = e, depth = 0; x && depth < 6; x = (x as { cause?: unknown }).cause, depth++) {
    const err = x as { code?: string; constraint?: string };
    if (err.code === '23514' && err.constraint === 'team_keeps_admin') return true;
  }
  return false;
}

async function keepingAnAdmin<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    if (isLastAdmin(e)) throw new LastAdmin();
    throw e;
  }
}

/** Gives a member another role; false when they aren't in the team, 'no-seat' when it would take a seat the plan
    doesn't have (a viewer made editor or admin). Throws LastAdmin for the team's last admin. */
export function setRole(db: Db, plans: Plans, teamId: string, userId: string, role: TeamRole): Promise<boolean | 'no-seat'> {
  return keepingAnAdmin(() =>
    db.transaction(async (tx) => {
      const now = await tx.select({ role: member.role }).from(member).where(and(eq(member.organizationId, teamId), eq(member.userId, userId))).for('update').limit(1);
      if (!now[0]) return false;
      if (!takesSeat(now[0].role) && takesSeat(role) && !(await plans.seatFree(tx, teamId))) return 'no-seat';
      const r = await tx.update(member).set({ role }).where(and(eq(member.organizationId, teamId), eq(member.userId, userId))).returning({ id: member.id });
      return r.length > 0;
    }),
  );
}

/** Takes someone out of a team (removed by an admin, or leaving); false when they weren't in it. Throws LastAdmin. */
export function removeMember(db: Db, teamId: string, userId: string): Promise<boolean> {
  return keepingAnAdmin(() =>
    db.transaction(async (tx) => {
      const r = await tx.delete(member).where(and(eq(member.organizationId, teamId), eq(member.userId, userId))).returning({ id: member.id });
      return r.length > 0;
    }),
  );
}

export async function rename(db: Db, actorId: string, teamId: string, name: string): Promise<TeamRow | null> {
  await db.update(organization).set({ name }).where(eq(organization.id, teamId));
  return getForActor(db, actorId, teamId);
}

/** Deletes a team that has no files left (trash included): 'has-files' otherwise. Its members and invitations go
    with it. The actor is one of its admins (asked as them, so row-level security counts every file of the team). */
export async function remove(db: Db, actorId: string, teamId: string): Promise<'deleted' | 'has-files'> {
  return asActor(db, actorId, async (tx) => {
    const [n] = await tx.select({ n: count() }).from(document).where(eq(document.teamId, teamId));
    if ((n?.n ?? 0) > 0) return 'has-files';
    await tx.delete(organization).where(eq(organization.id, teamId));
    return 'deleted';
  });
}

/** Whether someone with this address is in the team already. */
export async function hasMemberWithEmail(db: Db, teamId: string, email: string): Promise<boolean> {
  const rows = await db
    .select({ id: member.id })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(and(eq(member.organizationId, teamId), eq(sql`lower(${user.email})`, email.toLowerCase())))
    .limit(1);
  return rows.length > 0;
}
