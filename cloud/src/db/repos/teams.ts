/* Teams (Better Auth's organizations) and their members. Every function takes the actor's user id and only ever
   returns teams that person belongs to: another team's id finds nothing. */
import { randomBytes } from 'node:crypto';
import { and, asc, eq } from 'drizzle-orm';
import type { Db } from '..';
import type { TeamRole } from '../../access';
import { member, organization, user } from '../schema/auth';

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
