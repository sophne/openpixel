/* Billing with Stripe, loaded only when STRIPE_SECRET_KEY is set (app.ts mounts its routes only then). A team buys
   one subscription: the configured price (per seat, tiered by volume in Stripe), quantity = seats, at least
   `minSeats`, and never fewer than the editors and admins it has. Rules (docs/cloud/PLAN.md, "Billing"):
   - Nothing about a plan comes from a request: checkout uses the configured price and a quantity counted here; seat
     changes go through this server to Stripe; the plan itself is only ever written from a subscription fetched from
     Stripe (by the webhook, after a seat change, or by the nightly reconciliation), never from an event's body.
   - A subscription belongs to the team whose customer it is: the server makes one customer per team and keeps the
     pair. Metadata naming another team is ignored, as is a subscription of an unknown customer.
   - Webhooks: the raw body's signature is checked (5 minutes' tolerance); an event of the other mode (live/test) is
     ignored; each event id is stored in the same transaction as its change, so a replay or a duplicate changes
     nothing, and a failed fetch leaves it unstored for Stripe to send again. Order doesn't matter: every event makes
     the plan what Stripe says now. */
import Stripe from 'stripe';
import type { Config } from '../config';
import type { Db } from '../db';
import * as entitlements from '../db/repos/entitlements';
import type { Logger } from '../log';
import { isActive, type Plans, seatsUsed } from './plans';

export type StripeClient = Stripe;

/** A Stripe client for the configured key. Tests pass `options` to reach a stand-in Stripe. */
export function createStripe(config: Config, options: Partial<Stripe.StripeConfig> = {}): Stripe {
  if (!config.billing.enabled) throw new Error('billing is off');
  return new Stripe(config.billing.secretKey, { maxNetworkRetries: 2, timeout: 20_000, telemetry: false, appInfo: { name: 'OpenPixel Cloud' }, ...options });
}

/** Subscription events, and the checkout that starts one: each makes the team's plan what Stripe says now. */
const SUBSCRIPTION_EVENTS = new Set([
  'checkout.session.completed',
  'customer.subscription.created',
  'customer.subscription.updated',
  'customer.subscription.deleted',
  'customer.subscription.paused',
  'customer.subscription.resumed',
]);

export class BillingError extends Error {
  constructor(
    readonly status: 400 | 402 | 409,
    message: string,
  ) {
    super(message);
    this.name = 'BillingError';
  }
}

export interface WebhookResult {
  status: 'applied' | 'duplicate' | 'ignored';
  /** The team whose plan changed, and whether it still collaborates. */
  team?: { id: string; collab: boolean; wasCollab: boolean };
}

export class Billing {
  private readonly priceId: string;
  private readonly live: boolean;
  private readonly webhookSecret: string;

  constructor(
    private readonly config: Config,
    private readonly db: Db,
    private readonly stripe: Stripe,
    private readonly plans: Plans,
    private readonly log: Logger,
  ) {
    if (!config.billing.enabled) throw new Error('billing is off');
    this.priceId = config.billing.priceId;
    this.live = config.billing.live;
    this.webhookSecret = config.billing.webhookSecret;
  }

  /** The team's Stripe customer, made the first time it is needed (an idempotency key keeps two at once to one). */
  private async customer(teamId: string, teamName: string): Promise<string> {
    const have = await entitlements.get(this.db, teamId);
    if (have) return have.stripeCustomerId;
    const made = await this.stripe.customers.create({ name: teamName.slice(0, 200), metadata: { team_id: teamId } }, { idempotencyKey: `openpixel-team-customer-${teamId}` });
    return entitlements.keepCustomer(this.db, teamId, made.id, made.livemode);
  }

  /** A Stripe Checkout page for the team's plan: seats = max(minSeats, editors and admins now). */
  async checkout(teamId: string, teamName: string): Promise<string> {
    const plan = await this.plans.team(teamId);
    if (plan.collab) throw new BillingError(409, 'The team has a plan already: change seats or payment in Manage billing.');
    const customer = await this.customer(teamId, teamName);
    const quantity = Math.max(this.plans.minSeats, await seatsUsed(this.db, teamId));
    const session = await this.stripe.checkout.sessions.create({
      mode: 'subscription',
      customer,
      client_reference_id: teamId,
      line_items: [{ price: this.priceId, quantity }],
      automatic_tax: { enabled: true },
      customer_update: { address: 'auto', name: 'auto' },
      tax_id_collection: { enabled: true },
      subscription_data: { metadata: { team_id: teamId } },
      success_url: `${this.config.publicUrl}/?billing=done`,
      cancel_url: `${this.config.publicUrl}/?billing=cancelled`,
    });
    if (!session.url) throw new Error('Stripe made a checkout session without a URL');
    return session.url;
  }

  /** Stripe's billing portal for the team's customer (payment method, invoices, cancelling). */
  async portal(teamId: string): Promise<string> {
    const have = await entitlements.get(this.db, teamId);
    if (!have) throw new BillingError(409, 'The team has no plan yet: choose one first.');
    const session = await this.stripe.billingPortal.sessions.create({ customer: have.stripeCustomerId, return_url: `${this.config.publicUrl}/` });
    return session.url;
  }

  /** Changes the plan's seats (prorated by Stripe): never below minSeats or the editors and admins the team has. */
  async setSeats(teamId: string, seats: number): Promise<void> {
    const e = await entitlements.get(this.db, teamId);
    if (!e?.stripeSubscriptionId || !isActive(e.status)) throw new BillingError(402, 'The team has no active plan: choose one first.');
    const least = Math.max(this.plans.minSeats, await seatsUsed(this.db, teamId));
    if (seats < least) throw new BillingError(409, `The plan needs at least ${least} seats: one for each editor and admin, and ${this.plans.minSeats} at the least.`);
    const sub = await this.stripe.subscriptions.retrieve(e.stripeSubscriptionId);
    const item = sub.items.data.find((i) => i.price.id === this.priceId);
    if (!item) throw new Error(`subscription ${sub.id} has no item with the configured price`);
    if (item.quantity !== seats) await this.stripe.subscriptionItems.update(item.id, { quantity: seats, proration_behavior: 'create_prorations' });
    await this.applySubscription(null, await this.stripe.subscriptions.retrieve(e.stripeSubscriptionId));
  }

  /** A webhook request: the raw body and its Stripe-Signature header. Throws BillingError(400) when it isn't Stripe's. */
  async webhook(raw: string, signature: string | undefined): Promise<WebhookResult> {
    if (!signature) throw new BillingError(400, 'missing Stripe-Signature');
    let event: Stripe.Event;
    try {
      event = this.stripe.webhooks.constructEvent(raw, signature, this.webhookSecret, 300);
    } catch {
      throw new BillingError(400, 'bad signature');
    }
    if (event.livemode !== this.live) {
      this.log.warn('stripe event from the other mode ignored', { id: event.id, livemode: event.livemode });
      return { status: 'ignored' };
    }
    const subscriptionId = SUBSCRIPTION_EVENTS.has(event.type) ? subscriptionOf(event) : null;
    if (!subscriptionId) {
      return { status: (await entitlements.recordEvent(this.db, event.id, event.type)) ? 'ignored' : 'duplicate' };
    }
    // Fetched before anything is stored: if Stripe can't be reached, the event stays new and Stripe sends it again.
    const sub = await this.stripe.subscriptions.retrieve(subscriptionId);
    return this.applySubscription(event, sub);
  }

  /** Makes the team's plan what this subscription (just fetched from Stripe) says, recording the event with it. */
  private async applySubscription(event: Stripe.Event | null, sub: Stripe.Subscription): Promise<WebhookResult> {
    return this.db.transaction(async (tx) => {
      if (event) {
        if (!(await entitlements.recordEvent(tx, event.id, event.type))) return { status: 'duplicate' } as const;
      }
      if (sub.livemode !== this.live) return { status: 'ignored' } as const;
      const customer = typeof sub.customer === 'string' ? sub.customer : sub.customer.id;
      const e = await entitlements.lockByCustomer(tx, customer);
      if (!e) {
        this.log.warn('stripe subscription of an unknown customer ignored', { subscription: sub.id });
        return { status: 'ignored' } as const;
      }
      const named = sub.metadata?.team_id;
      if (named && named !== e.teamId) {
        this.log.warn('stripe subscription naming another team ignored', { subscription: sub.id });
        return { status: 'ignored' } as const;
      }
      // One plan per team: a second subscription only takes over once the first has ended.
      if (e.stripeSubscriptionId && e.stripeSubscriptionId !== sub.id && isActive(e.status)) {
        this.log.warn('second subscription for a team with an active plan ignored', { subscription: sub.id });
        return { status: 'ignored' } as const;
      }
      const item = sub.items.data.find((i) => i.price.id === this.priceId);
      const next = {
        stripeSubscriptionId: sub.id,
        status: sub.status,
        seats: item?.quantity ?? 0,
        currentPeriodEnd: item ? new Date(item.current_period_end * 1000) : null,
        cancelAtPeriodEnd: sub.cancel_at_period_end,
      };
      await entitlements.setSubscription(tx, e.teamId, next);
      const wasCollab = isActive(e.status);
      const collab = isActive(next.status);
      if (wasCollab !== collab || e.seats !== next.seats || e.status !== next.status) {
        this.log.info('team plan changed', { team: e.teamId, status: next.status, seats: next.seats, was: { status: e.status, seats: e.seats } });
      }
      return { status: 'applied', team: { id: e.teamId, collab, wasCollab } } as const;
    });
  }

  /** The nightly check: every team's plan made what Stripe says now. Returns the teams whose collaboration ended. */
  async reconcile(): Promise<{ checked: number; ended: string[] }> {
    const ended: string[] = [];
    let checked = 0;
    for (const id of await entitlements.subscriptionIds(this.db)) {
      try {
        const r = await this.applySubscription(null, await this.stripe.subscriptions.retrieve(id));
        checked += 1;
        if (r.team && r.team.wasCollab && !r.team.collab) ended.push(r.team.id);
      } catch (error) {
        this.log.warn('could not check a subscription with Stripe', { subscription: id, error });
      }
    }
    // A checkout whose webhook never came: the customer's newest subscription.
    for (const customer of await entitlements.customersWithoutSubscription(this.db)) {
      try {
        const list = await this.stripe.subscriptions.list({ customer, status: 'all', limit: 1 });
        if (list.data[0]) {
          await this.applySubscription(null, list.data[0]);
          checked += 1;
        }
      } catch (error) {
        this.log.warn('could not look up a customer with Stripe', { error });
      }
    }
    return { checked, ended };
  }
}

/** The subscription an event is about, if any. */
function subscriptionOf(event: Stripe.Event): string | null {
  const o = event.data.object as { object?: string; id?: string; subscription?: string | { id: string } | null };
  if (o.object === 'subscription' && typeof o.id === 'string') return o.id;
  if (o.object === 'checkout.session' && o.subscription) return typeof o.subscription === 'string' ? o.subscription : o.subscription.id;
  return null;
}
