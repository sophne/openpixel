/* Live rooms: the ticket route's answer and the relay's protocol (src/collab/relay.ts), shared with the app.

   The socket is wss://<server>/api/rooms. Its first frame is text, {"type":"hello","ticket":"…"} (never the URL, so
   tickets stay out of proxy logs); later, {"type":"renew","ticket":"…"} before the ticket runs out. Everything
   else is binary: one byte that says what it is, then the payload.

     SYNC1    a state vector: "this is what I have"
     SYNC2    an update: what the other side was missing (the answer to SYNC1)
     UPDATE   an update made since (the core's takeUpdates())
     PRESENCE JSON: client → server, the person's own Presence; server → client, PeerPresence (state null: left)

   Updates are Yjs updates in format v2, as the core's yrs makes them. The server answers hello with Welcome (text)
   and its own SYNC1, then SYNC2 for the client's SYNC1; after a save it sends saved. It closes the socket with one of
   ROOM_CLOSE's codes when something is wrong. */
import { z } from 'zod';

export const ROOM_MESSAGE = { SYNC1: 0, SYNC2: 1, UPDATE: 2, PRESENCE: 3 } as const;

/** Close codes the relay uses (the reason text is for people). */
export const ROOM_CLOSE = {
  /** No valid ticket in time, or a bad one. */
  TICKET: 4001,
  /** Access to the document ended (moved, trashed, deleted, role changed): ask for a new ticket to find out. */
  ACCESS: 4003,
  /** The ticket ran out and was not renewed. */
  EXPIRED: 4004,
  /** A frame, update, presence or the room went over a limit. */
  TOO_LARGE: 4008,
  /** The room started again from a newer revision: join it fresh (this copy's shared state is from before). */
  RESET: 4009,
  /** A frame that isn't the protocol. */
  MALFORMED: 4010,
  /** Too many sockets from this address or this person. */
  TOO_MANY: 4029,
  /** The server failed; try again. */
  SERVER: 4500,
} as const;

/** Limits both sides keep: a frame, one presence. */
export const ROOM_LIMITS = { frameBytes: 256 * 1024, presenceBytes: 8 * 1024, ticketSeconds: 300, helloMs: 5000 } as const;

export const RoomPermission = z.enum(['edit', 'view']);
export type RoomPermission = z.infer<typeof RoomPermission>;

/** POST /api/documents/:docId/ticket */
export const Ticket = z
  .object({
    ticket: z.string().min(16).max(2048),
    expiresAt: z.string().datetime(),
    /** wss:// (ws:// on localhost) address of the relay. */
    url: z.string().url().max(2048),
    permission: RoomPermission,
    you: z.object({ id: z.string().uuid(), name: z.string().max(200), color: z.string().regex(/^#[0-9a-f]{6}$/) }).strict(),
  })
  .strict();
export type Ticket = z.infer<typeof Ticket>;

const Cell = z.number().int().min(-1).max(4096);
const Id = z.string().min(1).max(64);
const Num = z.number().finite().min(-1e6).max(1e6);

/** What a person shows the others (never saved). The server stamps who it is (PeerPresence), so none of that is here. */
export const Presence = z
  .object({
    /** The cell under the pointer: [x, y] on a 2D sheet (y = image row), [x, y, z] in 3D; null when off the canvas. */
    cursor: z.union([z.tuple([Cell, Cell]), z.tuple([Cell, Cell, Cell])]).nullable(),
    sheet: Id.nullable(),
    layer: Id.nullable(),
    frame: Id.nullable(),
    /** The 2D slice of a 3D model being drawn on, if any. */
    slice: z.object({ axis: z.enum(['x', 'y', 'z']), index: Cell }).strict().nullable(),
    tool: z.string().max(32),
    color: z.string().regex(/^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/).nullable(),
    /** The selection box: [x0, y0, x1, y1] (2D) or [x0, y0, z0, x1, y1, z1] (3D). */
    selection: z.union([z.tuple([Cell, Cell, Cell, Cell]), z.tuple([Cell, Cell, Cell, Cell, Cell, Cell])]).nullable(),
    /** The person's view, so others can follow it: 2D zoom and pan, or the 3D camera. */
    view: z
      .union([
        z.object({ mode: z.literal('2d'), zoom: Num, panX: Num, panY: Num }).strict(),
        z.object({ mode: z.literal('3d'), yaw: Num, pitch: Num, dist: Num, tx: Num, ty: Num, tz: Num }).strict(),
      ])
      .nullable(),
    /** The canvas area's size in CSS pixels (to fit a followed view to another window). */
    viewport: z.tuple([z.number().int().min(0).max(20000), z.number().int().min(0).max(20000)]).nullable(),
    /** An agent drawing for this person right now (its name), shown as their agent. */
    agent: z.string().max(80).nullable(),
  })
  .strict();
export type Presence = z.infer<typeof Presence>;

/** A peer in the room, as the server says who it is. `peer` is per socket (one person can be in twice). */
export const Peer = z
  .object({
    peer: z.number().int().min(1),
    user: z.string().uuid(),
    name: z.string().max(200),
    color: z.string().regex(/^#[0-9a-f]{6}$/),
    permission: RoomPermission,
  })
  .strict();
export type Peer = z.infer<typeof Peer>;
export const PeerPresence = z.object({ who: Peer, state: Presence.nullable() }).strict();
export type PeerPresence = z.infer<typeof PeerPresence>;

/** Text frames from the server. */
export const RoomControl = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('welcome'),
      you: Peer,
      /** This room's id: it changes when the room starts again from a newer revision (then ROOM_CLOSE.RESET). */
      room: z.string().uuid(),
      /** The revision the room's content was last saved as (or started from). */
      revision: z.number().int().min(1),
    })
    .strict(),
  z.object({ type: z.literal('saved'), revision: z.number().int().min(1) }).strict(),
  z.object({ type: z.literal('renewed'), expiresAt: z.string().datetime() }).strict(),
  /** Something the people in the room should know (the room could not be saved, …). */
  z.object({ type: z.literal('notice'), text: z.string().max(500) }).strict(),
]);
export type RoomControl = z.infer<typeof RoomControl>;

/** Text frames from the client. */
export const RoomHello = z.object({ type: z.enum(['hello', 'renew']), ticket: z.string().min(16).max(2048) }).strict();
