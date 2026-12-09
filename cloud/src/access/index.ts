/* The one place that decides who may do what: can(actor, action, resource). Every route asks it before it reads or
   changes anything, and repositories (src/db/repos) take the actor too and scope their queries to what the actor can
   see, so a forgotten check finds nothing instead of someone else's data. Postgres row-level security is the third
   wall for documents (drizzle/0003_documents_security.sql).
   A denied action and a missing resource look the same to the caller (404): ids are not secrets, but knowing one
   must not tell anyone that it exists. */

export const TEAM_ROLES = ['admin', 'editor', 'viewer'] as const;
export type TeamRole = (typeof TEAM_ROLES)[number];

export type Actor =
  | { kind: 'anonymous' }
  | { kind: 'user'; userId: string; serverAdmin: boolean };

/** Where a file lives: someone's own files (they are its `owner`) or a team's (by role). */
export const SPACE_ROLES = ['owner', ...TEAM_ROLES] as const;
export type SpaceRole = (typeof SPACE_ROLES)[number];

/** What an action is about. `team` carries the actor's own role there (null: not a member), as loaded by a repo;
    `space` and `document` carry the actor's role in the space (their own files: owner) or null. */
export type Resource =
  | { kind: 'server' }
  | { kind: 'self' }
  | { kind: 'team'; teamId: string; role: TeamRole | null }
  | { kind: 'space'; role: SpaceRole | null }
  | { kind: 'document'; role: SpaceRole | null };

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
  'space.list',
  'doc.list',
  'doc.create',
  'doc.read',
  'doc.write',
  'doc.rename',
  'doc.move',
  'doc.trash',
  'doc.restore',
  'doc.purge',
  'version.list',
  'version.create',
  'room.join',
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

/** Which space roles may do each file action. Moving and duplicating need two checks: the file's own (doc.move or
    doc.read) and doc.create in the space it goes to. */
const READERS = ['owner', 'admin', 'editor', 'viewer'] as const;
const WRITERS = ['owner', 'admin', 'editor'] as const;
const DOC_RULES: Record<Extract<Action, `doc.${string}` | `version.${string}` | `room.${string}`>, { on: 'space' | 'document'; roles: readonly SpaceRole[] }> = {
  'doc.list': { on: 'space', roles: READERS },
  'doc.create': { on: 'space', roles: WRITERS },
  'doc.read': { on: 'document', roles: READERS },
  'doc.write': { on: 'document', roles: WRITERS },
  'doc.rename': { on: 'document', roles: WRITERS },
  'doc.move': { on: 'document', roles: WRITERS },
  'doc.trash': { on: 'document', roles: WRITERS },
  'doc.restore': { on: 'document', roles: WRITERS },
  // Gone for good: only the person whose files they are, or a team's admin.
  'doc.purge': { on: 'document', roles: ['owner', 'admin'] },
  'version.list': { on: 'document', roles: READERS },
  'version.create': { on: 'document', roles: WRITERS },
  // A live room: everyone who may read joins; only writers' edits are kept (the relay drops a viewer's).
  'room.join': { on: 'document', roles: READERS },
};

export function can(actor: Actor, action: Action, resource: Resource): boolean {
  switch (action) {
    case 'server.discover':
      return resource.kind === 'server';
    case 'account.read':
    case 'team.list':
    case 'team.create':
    case 'space.list':
      return actor.kind === 'user' && resource.kind === 'self';
    default: {
      if (action.startsWith('doc.') || action.startsWith('version.') || action.startsWith('room.')) {
        const rule = DOC_RULES[action as keyof typeof DOC_RULES];
        if (actor.kind !== 'user' || resource.kind !== rule.on || resource.role === null) return false;
        return rule.roles.includes(resource.role);
      }
      if (actor.kind !== 'user' || resource.kind !== 'team' || resource.role === null) return false;
      // Server admins run the server; they are not members of every team and get no access to teams' work.
      return TEAM_RULES[action as keyof typeof TEAM_RULES].includes(resource.role);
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
