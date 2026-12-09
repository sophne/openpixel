/* The one place that decides who may do what: can(actor, action, resource). Every route asks it before it reads or
   changes anything, and repositories (src/db/repos) take the actor too and scope their queries to what the actor can
   see, so a forgotten check finds nothing instead of someone else's data. Postgres row-level security is the third
   wall for documents (phase 2).
   A denied action and a missing resource look the same to the caller (404): ids are not secrets, but knowing one
   must not tell anyone that it exists. */

export const TEAM_ROLES = ['admin', 'editor', 'viewer'] as const;
export type TeamRole = (typeof TEAM_ROLES)[number];

export type Actor =
  | { kind: 'anonymous' }
  | { kind: 'user'; userId: string; serverAdmin: boolean };

/** What an action is about. `team` carries the actor's own role there (null: not a member), as loaded by a repo. */
export type Resource =
  | { kind: 'server' }
  | { kind: 'self' }
  | { kind: 'team'; teamId: string; role: TeamRole | null };

/** Every action the API knows. A new route adds its action here and a row per actor in the matrix test. */
export const ACTIONS = [
  'server.discover',
  'account.read',
  'team.create',
  'team.list',
  'team.read',
  'team.update',
  'team.delete',
  'member.list',
  'member.invite',
  'member.remove',
  'member.setRole',
] as const;
export type Action = (typeof ACTIONS)[number];

/** Which team roles may do each team action. */
const TEAM_RULES: Record<Extract<Action, `team.${string}` | `member.${string}`>, readonly TeamRole[]> = {
  'team.create': [], // not team-scoped: any signed-in person may create a team (checked below)
  'team.list': [],
  'team.read': ['admin', 'editor', 'viewer'],
  'team.update': ['admin'],
  'team.delete': ['admin'],
  'member.list': ['admin', 'editor', 'viewer'],
  'member.invite': ['admin'],
  'member.remove': ['admin'],
  'member.setRole': ['admin'],
};

export function can(actor: Actor, action: Action, resource: Resource): boolean {
  switch (action) {
    case 'server.discover':
      return resource.kind === 'server';
    case 'account.read':
    case 'team.list':
    case 'team.create':
      return actor.kind === 'user' && resource.kind === 'self';
    default: {
      if (actor.kind !== 'user' || resource.kind !== 'team' || resource.role === null) return false;
      // Server admins run the server; they are not members of every team and get no access to teams' work.
      return TEAM_RULES[action].includes(resource.role);
    }
  }
}

export class NotFound extends Error {
  constructor() {
    super('not found');
    this.name = 'NotFound';
  }
}

/** Throws NotFound (answered as 404, like a missing resource) unless the actor may. */
export function assertCan(actor: Actor, action: Action, resource: Resource): void {
  if (!can(actor, action, resource)) throw new NotFound();
}
