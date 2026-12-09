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

/** Someone's role on one file: their role in its space, or a guest's (they opened its share link while signed in,
    and hold a grant: guest-edit or guest-view). Guests open, read and (guest-edit) edit the file; they never manage
    it (rename, move, trash, share). */
export const DOC_ROLES = [...SPACE_ROLES, 'guest-edit', 'guest-view'] as const;
export type DocRole = (typeof DOC_ROLES)[number];

/** What an action is about. `team` carries the actor's own role there (null: not a member), as loaded by a repo;
    `space` and `document` carry the actor's role in the space (their own files: owner) or null. */
export type Resource =
  | { kind: 'server' }
  | { kind: 'self' }
  | { kind: 'team'; teamId: string; role: TeamRole | null }
  | { kind: 'space'; role: SpaceRole | null }
  | { kind: 'document'; role: DocRole | null }
  /** A share link someone holds (signed in or not): `open` when its secret is right and the server lets guests in. */
  | { kind: 'link'; open: boolean };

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
  'team.leave',
  'invitation.respond',
  'space.list',
  'shared.list',
  'link.open',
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
  'doc.share',
  'doc.leave',
  'link.view',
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
  // Any member may leave (the database refuses when they are the last admin).
  'team.leave': ['admin', 'editor', 'viewer'],
};

/** Which space roles may do each file action. Moving and duplicating need two checks: the file's own (doc.move or
    doc.read) and doc.create in the space it goes to. */
const READERS = ['owner', 'admin', 'editor', 'viewer', 'guest-edit', 'guest-view'] as const;
const WRITERS = ['owner', 'admin', 'editor', 'guest-edit'] as const;
const MANAGERS = ['owner', 'admin', 'editor'] as const;
const DOC_RULES: Record<Extract<Action, `doc.${string}` | `version.${string}` | `room.${string}`>, { on: 'space' | 'document'; roles: readonly DocRole[] }> = {
  'doc.list': { on: 'space', roles: ['owner', 'admin', 'editor', 'viewer'] },
  'doc.create': { on: 'space', roles: MANAGERS },
  'doc.read': { on: 'document', roles: READERS },
  'doc.write': { on: 'document', roles: WRITERS },
  'doc.rename': { on: 'document', roles: MANAGERS },
  'doc.move': { on: 'document', roles: MANAGERS },
  'doc.trash': { on: 'document', roles: MANAGERS },
  'doc.restore': { on: 'document', roles: MANAGERS },
  // Gone for good: only the person whose files they are, or a team's admin.
  'doc.purge': { on: 'document', roles: ['owner', 'admin'] },
  'version.list': { on: 'document', roles: READERS },
  'version.create': { on: 'document', roles: WRITERS },
  // A live room: everyone who may read joins; only writers' edits are kept (the relay drops a viewer's).
  'room.join': { on: 'document', roles: READERS },
  // The share link and the guests: whoever runs the file's space.
  'doc.share': { on: 'document', roles: MANAGERS },
  // A guest takes the file off their "Shared with you" (their grant goes).
  'doc.leave': { on: 'document', roles: ['guest-edit', 'guest-view'] },
};

export function can(actor: Actor, action: Action, resource: Resource): boolean {
  switch (action) {
    case 'server.discover':
      return resource.kind === 'server';
    // Anyone holding a valid link may look at the file's saved version (GUEST_LINKS=anyone; the route checks that).
    case 'link.view':
      return resource.kind === 'link' && resource.open;
    case 'account.read':
    case 'team.list':
    case 'team.create':
    case 'space.list':
    case 'shared.list':
    case 'link.open':
    case 'invitation.respond':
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

/** What a live room lets someone with this role do: edit (writers, guest editors) or only watch. */
export function roomPermission(role: DocRole): 'edit' | 'view' {
  return (WRITERS as readonly DocRole[]).includes(role) ? 'edit' : 'view';
}
