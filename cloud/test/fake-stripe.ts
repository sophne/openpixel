/* A stand-in for the parts of Stripe's API the server uses: customers, Checkout and portal sessions, subscriptions and
   their items. Tests change what "Stripe says" (a subscription's status, seats, metadata), then send signed events. */
import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import Stripe from 'stripe';

export const WEBHOOK_SECRET = 'whsec_testsecret0123456789';
export const PRICE = 'price_team';
export const STRIPE_ENV = { STRIPE_SECRET_KEY: 'sk_test_fake', STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET, STRIPE_PRICE_ID: PRICE };

const id = (prefix: string) => `${prefix}_${randomBytes(8).toString('hex')}`;

export interface FakeSubscription {
  id: string;
  object: 'subscription';
  customer: string;
  status: Stripe.Subscription.Status;
  livemode: boolean;
  cancel_at_period_end: boolean;
  metadata: Record<string, string>;
  items: { object: 'list'; data: { id: string; object: 'subscription_item'; price: { id: string; object: 'price' }; quantity: number; current_period_end: number }[] };
}

/** Form-encoded Stripe parameters as nested objects (line_items[0][price] → { line_items: { 0: { price } } }). */
function parseForm(body: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of new URLSearchParams(body)) {
    const keys = k.split(/\[|\]\[|\]/).filter(Boolean);
    let at = out as Record<string, unknown>;
    keys.forEach((key, i) => {
      if (i === keys.length - 1) at[key] = v;
      else at = (at[key] ??= {}) as Record<string, unknown>;
    });
  }
  return out;
}

const read = (req: IncomingMessage) =>
  new Promise<string>((resolve) => {
    let s = '';
    req.on('data', (c: Buffer) => (s += c.toString('utf8')));
    req.on('end', () => resolve(s));
  });

export class FakeStripe {
  readonly customers = new Map<string, { id: string; name: string; metadata: Record<string, string> }>();
  readonly subscriptions = new Map<string, FakeSubscription>();
  /** Every request: method, path and parameters. */
  readonly calls: { method: string; path: string; params: Record<string, unknown> }[] = [];
  /** Answer every request with a 500 (Stripe unreachable). */
  down = false;
  private server!: Server;
  port = 0;
  /** A client of this stand-in, with no retries. */
  client!: Stripe;

  async start(): Promise<void> {
    this.server = createServer((req, res) => {
      void read(req).then((body) => {
        const url = new URL(req.url ?? '/', 'http://x');
        const params = req.method === 'GET' ? Object.fromEntries(url.searchParams) : parseForm(body);
        this.calls.push({ method: req.method ?? '', path: url.pathname, params });
        const send = (status: number, value: unknown) => {
          res.writeHead(status, { 'content-type': 'application/json', 'request-id': id('req') });
          res.end(JSON.stringify(value));
        };
        if (this.down) return send(500, { error: { type: 'api_error', message: 'down' } });
        try {
          const answer = this.route(req.method ?? 'GET', url.pathname, params);
          if (answer === null) return send(404, { error: { type: 'invalid_request_error', message: 'No such resource', code: 'resource_missing' } });
          send(200, answer);
        } catch (e) {
          send(400, { error: { type: 'invalid_request_error', message: String(e) } });
        }
      });
    });
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r));
    this.port = (this.server.address() as { port: number }).port;
    this.client = new Stripe(STRIPE_ENV.STRIPE_SECRET_KEY, { host: '127.0.0.1', port: this.port, protocol: 'http', maxNetworkRetries: 0, telemetry: false });
  }

  close(): Promise<void> {
    return new Promise((r) => this.server.close(() => r()));
  }

  private route(method: string, path: string, p: Record<string, unknown>): unknown {
    let m: RegExpMatchArray | null;
    if (method === 'POST' && path === '/v1/customers') {
      const c = { id: id('cus'), object: 'customer', name: String(p.name ?? ''), metadata: (p.metadata ?? {}) as Record<string, string>, livemode: false };
      this.customers.set(c.id, c);
      return c;
    }
    if (method === 'POST' && path === '/v1/checkout/sessions') return { id: id('cs'), object: 'checkout.session', url: `https://checkout.stripe.test/${id('pay')}`, livemode: false };
    if (method === 'POST' && path === '/v1/billing_portal/sessions') return { id: id('bps'), object: 'billing_portal.session', url: `https://billing.stripe.test/${id('p')}`, livemode: false };
    if (method === 'GET' && path === '/v1/subscriptions') {
      const data = [...this.subscriptions.values()].filter((s) => s.customer === p.customer).reverse();
      return { object: 'list', data: data.slice(0, Number(p.limit ?? 10)), has_more: false, url: '/v1/subscriptions' };
    }
    if (method === 'GET' && (m = path.match(/^\/v1\/subscriptions\/([^/]+)$/))) return this.subscriptions.get(m[1]!) ?? null;
    if (method === 'POST' && (m = path.match(/^\/v1\/subscription_items\/([^/]+)$/))) {
      for (const s of this.subscriptions.values()) {
        const item = s.items.data.find((i) => i.id === m![1]);
        if (item) {
          item.quantity = Number(p.quantity);
          return { ...item, subscription: s.id };
        }
      }
      return null;
    }
    return null;
  }

  /** What Checkout would make: a subscription of the customer's, `seats` of the price. */
  subscribe(customer: string, seats: number, extra: Partial<FakeSubscription> = {}): FakeSubscription {
    const s: FakeSubscription = {
      id: id('sub'),
      object: 'subscription',
      customer,
      status: 'active',
      livemode: false,
      cancel_at_period_end: false,
      metadata: {},
      items: { object: 'list', data: [{ id: id('si'), object: 'subscription_item', price: { id: PRICE, object: 'price' }, quantity: seats, current_period_end: Math.floor(Date.now() / 1000) + 30 * 86400 }] },
      ...extra,
    };
    this.subscriptions.set(s.id, s);
    return s;
  }

  /** A signed webhook request for an event about `object` (what the event's body says, not necessarily what Stripe says now). */
  event(type: string, object: unknown, opts: { id?: string; livemode?: boolean; secret?: string; timestamp?: number } = {}): { body: string; signature: string; id: string } {
    const eventId = opts.id ?? id('evt');
    const body = JSON.stringify({ id: eventId, object: 'event', type, livemode: opts.livemode ?? false, created: Math.floor(Date.now() / 1000), api_version: '2026-11-18.endive', data: { object } });
    const signature = this.client.webhooks.generateTestHeaderString({ payload: body, secret: opts.secret ?? WEBHOOK_SECRET, timestamp: opts.timestamp });
    return { body, signature, id: eventId };
  }
}
