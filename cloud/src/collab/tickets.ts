/* Room tickets: what POST /api/documents/:docId/ticket hands out and the relay takes in its first frame. A ticket is
   `<payload>.<mac>`, both base64url: the payload is JSON saying who may do what in which room until when, the mac an
   HMAC-SHA256 of it with a key derived from AUTH_SECRET (never the secret itself). The relay checks the mac, the
   expiry and the document's room epoch; it never looks anything else up to trust a ticket, and re-checks the expiry
   and epoch on every message it handles. */
import { createHmac, hkdfSync, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

const Payload = z
  .object({
    v: z.literal(1),
    doc: z.string().uuid(),
    epoch: z.number().int().min(0),
    perm: z.enum(['edit', 'view']),
    user: z.string().uuid(),
    name: z.string().max(200),
    color: z.string().regex(/^#[0-9a-f]{6}$/),
    /** Expiry, ms since 1970. */
    exp: z.number().int().positive(),
  })
  .strict();
export type TicketPayload = z.infer<typeof Payload>;

export class Tickets {
  private readonly key: Buffer;
  constructor(authSecret: string) {
    this.key = Buffer.from(hkdfSync('sha256', authSecret, 'openpixel-cloud', 'room tickets v1', 32));
  }

  sign(p: Omit<TicketPayload, 'v'>): string {
    const body = Buffer.from(JSON.stringify({ v: 1, ...p })).toString('base64url');
    return `${body}.${this.mac(body)}`;
  }

  /** The payload of a ticket this server made, or null (forged, damaged, or not one). Expiry is the caller's check. */
  read(ticket: string): TicketPayload | null {
    if (typeof ticket !== 'string' || ticket.length > 2048) return null;
    const dot = ticket.indexOf('.');
    if (dot <= 0 || dot !== ticket.lastIndexOf('.')) return null;
    const body = ticket.slice(0, dot);
    const mac = Buffer.from(ticket.slice(dot + 1), 'base64url');
    const want = Buffer.from(this.mac(body), 'base64url');
    if (mac.length !== want.length || !timingSafeEqual(mac, want)) return null;
    try {
      const p = Payload.safeParse(JSON.parse(Buffer.from(body, 'base64url').toString('utf8')));
      return p.success ? p.data : null;
    } catch {
      return null;
    }
  }

  private mac(body: string): string {
    return createHmac('sha256', this.key).update(body).digest('base64url');
  }
}

/** A person's colour in rooms: the same on every server and in every room, from their id. */
export function personColor(userId: string): string {
  const COLORS = ['#e5484d', '#f76b15', '#d6a10e', '#30a46c', '#12a594', '#0091ff', '#3e63dd', '#8e4ec6', '#d6409f', '#a18072', '#5b9a2f', '#e54666'];
  let h = 0;
  for (const ch of userId) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return COLORS[h % COLORS.length] as string;
}
