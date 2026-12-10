/* What a space's plan allows: collaboration (invitations, share links, live rooms), how many bytes, how many seats.
   One place answers it for every route and for the relay, from the entitlement table and the settings:
   - billing off (self-hosting): every space collaborates; files get PLAN_STORAGE_MB; a team may have PLAN_MAX_EDITORS
     editors and admins (no limit when empty). Someone running their own server has paid for it in hosting and upkeep.
   - billing on: a team collaborates while its subscription is active (or trialing, or past due while Stripe retries),
     with as many editors and admins as it pays seats for, and SEAT_STORAGE_MB per seat. Everyone's own files get
     FREE_STORAGE_MB; they may be shared and opened live while their owner holds an editor's or admin's seat in such a
     team. Viewers and guests never take a seat.
   Without a plan nothing is deleted: access/index.ts makes the files read-only instead. */
import type { Config } from '../config';
import type { Db } from '../db';
import type { SpaceRef, Tx } from '../db/repos/documents';
import * as entitlements from '../db/repos/entitlements';
import { ACTIVE_STATUSES, SEAT_ROLES } from '../db/repos/entitlements';

export { ACTIVE_STATUSES, SEAT_ROLES };
export const seatsUsed = entitlements.seatsUsed;
export const isActive = (status: string | null | undefined): boolean => (ACTIVE_STATUSES as readonly string[]).includes(status ?? '');

export const takesSeat = (role: string | null | undefined): boolean => (SEAT_ROLES as readonly string[]).includes(role ?? '');

export interface SpacePlan {
  /** Invitations, share links and live rooms; without it a team's files and guests' edits are read-only. */
  collab: boolean;
  limitBytes: number;
}

export interface TeamPlan extends SpacePlan {
  /** Editors and admins the team may have; null: no limit. */
  seats: number | null;
  /** Billing on: Stripe's status of the team's subscription (null: none yet). Billing off: null. */
  status: string | null;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  /** Billing on: the team has a Stripe customer (it went to checkout at least once). */
  customer: boolean;
}

export class Plans {
  constructor(
    private readonly config: Config,
    private readonly db: Db,
  ) {}

  get billing(): boolean {
    return this.config.billing.enabled;
  }

  get minSeats(): number {
    return this.config.plans.minSeats;
  }

  async team(teamId: string, tx: Db | Tx = this.db): Promise<TeamPlan> {
    if (!this.config.billing.enabled) {
      return { collab: true, limitBytes: this.config.limits.spaceBytes, seats: this.config.plans.maxEditors, status: null, currentPeriodEnd: null, cancelAtPeriodEnd: false, customer: false };
    }
    const e = await entitlements.get(tx, teamId);
    const active = isActive(e?.status);
    const seats = active ? (e?.seats ?? 0) : 0;
    return {
      collab: active,
      limitBytes: active ? Math.max(seats * this.config.plans.seatBytes, this.config.plans.freeBytes) : this.config.plans.freeBytes,
      seats,
      status: e?.status ?? null,
      currentPeriodEnd: e?.currentPeriodEnd ?? null,
      cancelAtPeriodEnd: e?.cancelAtPeriodEnd ?? false,
      customer: Boolean(e),
    };
  }

  /** Someone's own files: shared and live while they hold a seat in a team with an active plan. */
  async personal(userId: string): Promise<SpacePlan> {
    if (!this.config.billing.enabled) return { collab: true, limitBytes: this.config.limits.spaceBytes };
    return { collab: await entitlements.holdsPaidSeat(this.db, userId), limitBytes: this.config.plans.freeBytes };
  }

  space(space: SpaceRef): Promise<SpacePlan> {
    return space.kind === 'team' ? this.team(space.teamId) : this.personal(space.ownerId);
  }

  /** The plan of the space a document lives in. */
  ofDocument(doc: { teamId: string | null; ownerId: string | null }): Promise<SpacePlan> {
    return doc.teamId ? this.team(doc.teamId) : this.personal(doc.ownerId!);
  }

  /** Inside a transaction that is about to give someone a seat: waits for any other seat change in the team, then
      says whether one is free. Two people taking the last seat at once: one gets it, the other is told no. */
  async seatFree(tx: Tx, teamId: string): Promise<boolean> {
    await entitlements.lockSeats(tx, teamId);
    const { seats } = await this.team(teamId, tx);
    if (seats === null) return true;
    return (await seatsUsed(tx, teamId)) < seats;
  }
}
