# OpenPixel Cloud with live collaboration — implementation plan

## Context

OpenPixel (Rust core in `core/`, Electron app in `desktop/`, website in `web/`) is local-only today: one engine per
tab, `.openpixel` files on disk, no accounts, no server. The user wants what OpenPencil offers: a Cloud where people
sign in, keep files, share them, and edit together live, with paid plans through Stripe. Everything is open source,
so it must be safe to read: no bug in auth, billing or the database may let someone take over accounts, read other
teams' files or change plans. Self-hosters must be able to run the same Cloud with no billing (empty Stripe keys),
and the desktop app must sign in / sign up against any server. The hosted service runs on Hetzner through Coolify at
`app.openpixel.dev` (Cloud app + its own Postgres), separate from the website `openpixel.dev`, with Hetzner Object
Storage for files. The Cloud deploys only when a `v*` release tag is pushed, never on merges to `main`.

Replaces the earlier draft (`docs/cloud-and-sharing/README.md`, since removed from the working tree) and fixes its
review findings: per-pixel merging, sheets kept as a view, ids only written when present, colour-safe palette
merging. Phase 1 commits this plan as `docs/cloud/PLAN.md` so it lives in the repo.

## Decisions (fixed)

| Topic | Choice |
|---|---|
| Server | TypeScript, Node 22, **Hono**, new top-level folder `cloud/` in this repo |
| Auth | **Better Auth** (MIT library, tables in the same Postgres; no extra service) |
| Database | **PostgreSQL 17**, **Drizzle ORM**, generated migrations |
| Files | **Hetzner Object Storage** (S3 API, private bucket) for the hosted service; `disk` driver for small self-hosts |
| Live editing | **Yjs**: `yrs` in the Rust core (app, browser editor, server saving all use it); `yjs`/`y-protocols` in the relay |
| Billing | Stripe Checkout + Customer Portal + webhooks, inside `cloud/` as a module; **off when `STRIPE_SECRET_KEY` is empty** |
| Hosting | Coolify on Hetzner: Cloud app (Docker image from ghcr.io) + Coolify Postgres at `app.openpixel.dev`; website stays its own Coolify app at `openpixel.dev` |
| Deploy | On `v*` tags only: Actions tests + builds the image, pushes `ghcr.io/sophne/openpixel-cloud:<version>`, then calls Coolify's API to deploy that tag. Coolify auto-deploy off. Same `v*` tags as the desktop app |
| Collaboration only through a Cloud server | **No local-network or peer-to-peer editing, ever**: no LAN discovery, no WebRTC, no relay inside the desktop app. Shared editing needs a Cloud server; on `app.openpixel.dev` it needs a paid plan (see Phase 5) |
| Not in this plan | Hosted AI credits, comments, community gallery (later) |

## Architecture

```
 Desktop app (Electron)                     app.openpixel.dev  (Coolify, Hetzner)
  page ──post──▶ host (main process) ──HTTPS/WSS──▶  openpixel-cloud (one Node process)
                  ├─ engine (wasm core + yrs)          ├─ Hono API  /api/*   (zod-validated contract)
                  ├─ cloud/ client (servers, tokens)   ├─ Better Auth /api/auth/*
                  └─ room client (Yjs sync)            ├─ Relay  /api/rooms (WebSocket, Yjs)
 Browser ── app.openpixel.dev (web editor, same core) ─┤─ Billing (Stripe; off without keys)
                                                       ├─ Saver (wasm core: room → .openpixel + thumbnail)
                                                       └─ Web editor + account pages (static)
                                                  ──▶ Postgres 17 (Coolify)   ──▶ Hetzner Object Storage
 openpixel.dev (web/, Next.js) — separate Coolify app: marketing, pricing page, links into app.openpixel.dev
```

Key choice: **uploads and downloads go through the server** (pixel files are KB–MB; cap 32 MB). No presigned URLs,
no bucket CORS, quota checked and written in the same transaction, bucket never reachable from outside.

## Phases

Each phase ends merged to `main` with tests; the Cloud is deployable from phase 1 on.

### Phase 0 — Shared editing in the core (no network) · ~2 weeks
Files: `core/engine/src/collab.rs` (new), `model.rs`, `engine.rs`, `canvas.rs`, `formats.rs`, `core/wasm/src/js.rs`.
- **Stable ids**: optional `id` on sheets, layers, frames in `Document`; the reader keeps them, the writer writes them
  only when present (keeps `core/engine/tests/golden.rs` byte-equal); a shared document assigns missing ids once.
- **Shared document layout (yrs)**: `meta` map; `palette` = Y.Array of RGBA (order only); per sheet: props map +
  Y.Array of layer ids and of frame ids + props maps; **pixels: one Y.Map per cel (2D) or per 8×8×8 brick (3D),
  key = cell offset, value = RGBA as u32** (0 = empty). Cells store colours, not palette indexes, so two people
  adding colours at once never repaint each other's pixels; the engine maps colour → local palette index on apply
  (adding the colour if missing; past 256 colours, nearest).
- **Sheets are a view**: diffing and applying go through `sheet_doc(i)` / sheet ids, never the raw top-level fields
  that `activate_sheet` (`model.rs:251`) swaps. Active sheet/layer/frame per person live in presence, not the doc.
- **Hooks**: `Engine::edit` (`engine.rs:384-411`) already has `before` and the new doc: emit a patch per changed cel
  (Arc::ptr_eq, then cell compare) + structure + palette into the yrs doc with a local origin (`person`/`agent`).
  Also cover edits outside `edit()`: `rename_to` (223), `select_sheet` (view only: no doc write), atomic batch
  rollback (`pipeline.rs:273`: emit the net change), whole-doc replacements (`new_model`, `open_model`,
  `new_canvas`: refused while shared). `set_style` remaps every cell: allowed, it is one large edit.
- **Remote apply**: `Engine::apply_update(bytes)` decodes yrs events into a document patch, applies it without an
  undo entry, bumps `revision`, fires `changed("remote")`. New `Source` value `peer` in `host/core.ts:49`.
- **Undo while shared**: yrs `UndoManager` scoped to local origins, clock from `HostIo::now` (no `std::time` on
  wasm), so undo only reverts your own (and your agents') cells and skips cells someone else changed since. Joining
  a room clears the snapshot history (it would roll back others' work). Unshared documents keep snapshot undo.
- **Client ids** come from the host (random u64 per session), never yrs' own rng (unseeded on wasm32).
- wasm API: `encodeState()`, `encodeStateVector()`, `applyUpdate(bytes)`, `onUpdate(fn(bytes))`, `share()` /
  `unshare()`, all through `with_mut` so listeners fire. The desktop host only wires these to the Cloud room client
  (`desktop/host/collab/`); there is no other transport and no listening socket for peers.
- Tests (`core/engine/tests/collab.rs`): 2/3/10 engines, random tool calls, updates delivered in random orders and
  duplicated → identical documents; per-person undo never changes others' cells; concurrent colour adds keep both
  colours; sheet switching produces no updates; golden files unchanged; native-vs-wasm session extended
  (`core/wasm/tests/session.json`). Measure doc size for 64×64×8×4 and 128³ (budget: encoded ≤ 3× the file).

### Phase 1 — Cloud skeleton, accounts, self-host, deploy pipeline · ~3 weeks
- `cloud/` package: `src/app.ts` (Hono), `src/config.ts` (env, validated with zod at start: refuses to boot on bad
  config), `src/db/` (Drizzle schema, migrations, `migrate` command), `src/auth/` (Better Auth), `src/contract/`
  (zod schemas the desktop imports), `src/health.ts` (`/ready`, `/version`), `src/cli.ts` (`migrate`,
  `create-admin`, `secrets`), `Dockerfile` (multi-stage, non-root, like `web/Dockerfile`), `compose.yml`,
  `.env.example`, `README.md`.
- Better Auth: email + password with required verification, reset, sessions in Postgres, optional Google/GitHub,
  TOTP 2FA, **bearer + device-authorization plugins** for the desktop, organization plugin (teams; roles admin /
  editor / viewer). Sign-ups `open | invite | closed` (env). **No "first sign-up becomes admin"**: the operator runs
  `create-admin` (avoids takeover of a fresh public server).
- Discovery `GET /.well-known/openpixel-cloud`: name, version, API version, min app version, auth methods, sign-up
  mode, billing on/off, limits.
- Desktop (`desktop/host/cloud/`, `desktop/src/...`): Settings → Cloud lists servers (OpenPixel Cloud =
  `https://app.openpixel.dev` built in + "Your own server" by URL); HTTPS required except `localhost`; in-app
  email/password sign-in and sign-up, device code for social/2FA; token per server origin in Electron `safeStorage`;
  the main process is the only network path (page CSP stays closed). New message kind `{kind:'cloud', action}`
  through `AppHost.handle` (`desktop/host/documents.ts:173`). Platform gains `cloud?` services (absent in web preview).
- **Release pipeline** (`.github/workflows/release.yml`): new jobs
  1. `cloud-image` (needs `prepare`): `npm ci && npm test` in `cloud/` against a Postgres service container, build
     `linux/amd64,arm64`, push `ghcr.io/sophne/openpixel-cloud:<version>` (+ `latest` for stable), SBOM +
     provenance attestation, cosign keyless signature. Dry runs build without pushing.
  2. `cloud-deploy` (needs `build`, `cloud-image`; a `guard` step requires the tag to match
     `^v\d+\.\d+\.\d+$` and be on `origin/main`; environment `cloud-production` with tag policy `v*` **and a
     required reviewer** — the one control outside the repo, since a pushed tag runs the workflow file as it is at
     that commit, and environment patterns can't exclude `-`; the Coolify token lives only in this environment,
     never in the desktop `release` environment that beta tags can use). It verifies the image signature
     (`cosign verify` pinned to this workflow and tag) and then: `PATCH /api/v1/applications/<uuid>` with
     `docker_registry_image_tag=<version>`, then `POST /api/v1/deploy` `{uuid}` (Coolify's API; token needs `deploy` +
     `write`), poll `https://app.openpixel.dev/version` until it reports `<version>`, fail the release otherwise.
  3. `publish` (desktop) now also needs `cloud-deploy`, so a new app never reaches people before its server.
  The server only ever expands its API and DB (old apps keep working), so deploying it first is safe.
  Pre-release tags deploy to a **staging** Coolify app (`staging.app.openpixel.dev`, own DB + bucket) instead.
- `ci.yml`: `cloud` job on PRs touching `cloud/`, `core/`, `desktop/host/cloud/` (typecheck, lint, unit +
  integration tests on Postgres, `docker compose up` smoke test: create admin, sign up, sign in, `/ready`).
- CODEOWNERS: `/cloud/` and `/.github/` to @eminvkc. This plan committed as `docs/cloud/PLAN.md`.

### Phase 2 — Cloud documents and storage · ~2 weeks
- Tables: `document`, `revision`, `version`, `storage_usage`, `audit_event`; storage drivers `s3` (Hetzner endpoint,
  path-style, private bucket) and `disk`. Server-proxied upload with size cap, SHA-256, and a base-revision check
  (stale base → conflict, never silent overwrite). Quota reserved and committed in one transaction.
- Trash (30 days), version history (checkpoints + named versions), restore/duplicate; cleanup worker (in-process,
  advisory-lock guarded so only one instance runs it).
- Desktop: Home gains a place per server (its teams; Shared with you); Save to Cloud (copies), open, rename, move.
- *As built:* the upload check is a TypeScript mirror of the core's decoder (`cloud/src/files/inspect.ts`: format,
  sizes, layer/frame/cell limits, every cel inflated to exactly its size); parsing with the wasm core itself comes
  with Phase 3, when the server loads it for the saver. The cleanup job runs through two `SECURITY DEFINER`
  functions (`app_purge_expired_trash`, `app_storage_key_in_use`) and owner-only maintenance policies instead of an
  `openpixel_system` login, so a deployment still needs only two roles. Objects are deleted from storage by the
  worker from a `storage_garbage` queue, only once no revision uses the key; history keeps the newest 50 unnamed
  revisions plus every named version. "Shared with you" waits for Phase 4's document grants. Saving back from the
  desktop is "last base wins": a stale base makes a conflicted copy, never a merge (live editing is Phase 3).

### Phase 3 — Live collaboration · ~3 weeks
- `POST /api/documents/:id/ticket` → short-lived signed ticket (document, room epoch, permission, user, expiry 5 min,
  renewed by the client). Relay at `wss://…/api/rooms`: Yjs sync-step1/reply, update, awareness; joins as peer
  `server`; keeps encoded updates (not live docs), logs them to `room_update`, compacts to `room_snapshot`.
- Viewer updates dropped; presence rewritten with the ticket's verified name; per-frame and per-room size limits;
  revoking access bumps the epoch and closes old sockets.
- **Saver**: the server loads the wasm core, turns the room into a `.openpixel` revision + thumbnail a few seconds
  after edits settle (guests' edits are saved too; no "one editor saves").
- Desktop host `room` client per tab (`desktop/host/collab/`); page: avatars in `#top .left`, Share in `#top .right`
  (`desktop/src/editor/Editor.tsx:81-112`), cursors overlay in `Stage.tsx` (2D via `slice.ts` hover math, 3D via
  `gl.ts` line buffers) pushed with throttled `PC.presence()` / `PC.cursors()` (not `ui_state`). Agents through
  `openpixel --mcp` edit as their person, shown with a name and the person's colour. DOM additions also go into
  `style.css` and `tests/uitest.js`.
- **Seeing others live (presence)** — each person's presence (Yjs awareness, ~10/s, never saved) carries: name,
  colour, cursor cell (x, y[, z]) or null, active sheet / layer / frame (by id), tool and colour, selection box,
  and their view: 2D `sv` `{zoom, panX, panY}` and 3D `cam` `{yaw, pitch, dist, tx, ty, tz}`
  (`desktop/src/editor/core.ts:47-49`), plus their window's visible size so the view can be fitted.
  - Avatars in the top bar (agents with a small robot mark); hovering shows what they're on ("Frame 3 · Pencil").
  - Cursors: a coloured outline on the cell under their pointer with a name tag, on the same sheet/frame/slice as
    yours; their selection box drawn dashed in their colour; on the layers, frames and sheets lists a small dot
    in their colour shows where each person is. Someone on another sheet shows as a dot on that sheet's tab only.
  - Newly changed pixels from others flash briefly in that person's colour (from `changed("remote")` patches).
- **Follow someone** — click an avatar (or "Follow" in its menu) → your view tracks theirs:
  - you switch to their sheet, frame and slice/axis, and your 2D zoom/pan or 3D camera eases to theirs (fitted to
    your window size, so the same cells are centred); while following, their cursor is always visible;
  - a coloured frame around the canvas + "Following Ana · Stop" chip; any pan, zoom, orbit, sheet/frame change
    or Esc of yours stops following (drawing does not: you can follow and still edit);
  - "Spotlight" (presenter mode, later): one person asks everyone in the room to follow them; each person can
    leave with one click. Only editors can spotlight.
  - Following never writes to the document (views are presence only), so it works for viewers and guests too;
    the layer you edit stays your own choice.
  - If the followed person leaves or goes idle (>60 s without presence) following stops with a note.
- Presence is size-capped (8 KB), rate-limited, and the server re-stamps name/colour from the ticket, so nobody can
  show up as someone else; ids in presence are checked against the document before use (unknown sheet → ignored).

- *As built:* the room speaks its own small protocol (`cloud/src/contract/room.ts`) instead of y-protocols: binary
  frames SYNC1 / SYNC2 / UPDATE / PRESENCE carrying the core's Yjs v2 updates, and JSON text frames for hello,
  renew, welcome, saved and notices; the ticket goes in the first frame, never the URL. Presence is a strict schema
  of its own (no awareness CRDT); the server adds who sent it (`PeerPresence.who`, from the ticket), and a client id
  claimed by anyone else in an update closes the socket. The relay keeps the room as a compacted state plus an
  update log (`room_state`, `room_update`, `room_client`, under row-level security; no `openpixel_system` role) and
  appends each update before passing it on. The saver is a `worker_thread` running the same wasm core
  (`cloud/src/collab/saver*.{ts,mjs}`), saving 3 s after the last edit (30 s at most) as the last person who edited.
  When someone writes a revision through the files API while the room has unsaved edits, the room wins: its content
  is saved on top of the newer revision, which stays in history. When the room has nothing unsaved it starts again
  from the new revision and clients rejoin (close code 4009). Thumbnails from the saver are not done yet. The Docker
  build context is now the repository root, so the image builds the core to wasm itself. Desktop: one `Room` per
  tab (`desktop/host/collab/room.ts`); pending local edits are sent before joining, uploads pause while a tab is
  live, a viewer's tab only runs read-only tools, and agents editing through the tab go out as its person, named in
  presence. The page gets one call, `PC.room(view)` (`src/editor/presence.ts`, `Room.tsx`). The editor has no
  selection tool yet, so selections are drawn when someone sends one but the desktop sends none; changed pixels
  flash as one box around the changed area; sheets are named by position in presence (they have no ids yet);
  Spotlight is still for later. Yjs deep-freezes what it decodes under `NODE_ENV=development`, which throws on the
  core's byte arrays, so the server loads it through `src/collab/yjs.ts` with that switch hidden.

### Phase 4 — Teams, sharing, web editor · ~3 weeks
- Team invitations (7 days), roles, leave/transfer (a team always keeps an admin, enforced in SQL), document grants,
  share links (secret in URL fragment, only SHA-256 stored, Reset link), guests per `GUEST_LINKS`.
- Web editor at `app.openpixel.dev`: `desktop/web` build with a Cloud `Platform` (files from the API), plus account
  pages (sign-in, sign-up, verify, reset, device approval, teams, plan). Served by the Cloud with a strict CSP.
- `openpixel://` links (`cloud?url=…`): register the scheme in `electron-builder.yml`, handle `open-url` /
  `second-instance`, and fix `parseArgs` (`desktop/electron/main.ts:29-47`) so a URL is never treated as a file.
- Email via SMTP outbox (optional; without it, links are copied by hand).
- *As built:*
  - Teams: rename, delete (refused while the team has files), roles, remove, leave. The last admin can't leave or
    be demoted: a trigger refuses it (`0007_sharing_security.sql`), and the API answers 409. Removing someone or
    changing a role closes their live rooms at once.
  - Invitations last 7 days, are for one address, and only a verified account with that address can see or accept
    them; at most 50 a day per team. Without `SMTP_URL` the dialog shows the link (`/invite/<id>`) to pass on.
  - Share links: one per file, Off / Can view / Can edit. The secret (32 random bytes) is shown once, travels only in
    the fragment (`/s/<doc>#<secret>`, sent as the `x-openpixel-link` header), and only its SHA-256 is stored. Opening
    it signed in makes a guest grant; the file shows under **Shared with you**. Reset link or Off removes every guest
    and closes their rooms. `GUEST_LINKS`: `off`, `accounts` (default: signed-in only) or `anyone` (also a read-only
    look at the last saved version without an account, 1200 an hour per address).
  - Row-level security covers grants, links, invitations and the audit log; every sharing change is audited.
  - Web editor: the server serves the `desktop/web` build (`WEB_DIR`, built into the image) at `/`, `/s/…` and
    `/invite/…`, from a fixed in-memory list of files, with `default-src 'self'` CSP, `frame-ancestors 'none'` and
    no source maps. In the page the Cloud host talks to its own origin with the session cookie (`desktop/web/cloud-web.ts`);
    only that server is offered. Account pages reuse the app's dialogs; device approval and plans come with Phase 5.
  - Desktop: `openpixel://cloud?url=…` is registered; `open-url`, `second-instance` and start-up arguments hand the
    link to the page (Home ▸ Cloud signs in first if needed). `parseArgs` never takes a `scheme:` argument for a file.
  - Checked live in the browser against a local server: a share link opened by a second account (sign-in, Shared with
    you, the live room as editor), a team made in the web editor, an invitation by link accepted, Reset link.

### Phase 5 — Billing · ~2 weeks
- Stripe product + one recurring USD price, `tiered`/`volume`: ≤19 $2.00, ≤99 $1.75, above $1.50; quantity
  `max(5, editors)` computed on the server. Checkout (subscription) and Customer Portal; webhooks update an
  `entitlement` row. Free = 300 MB. Over quota or lapsed → read-only, nothing deleted. Stripe Tax on.
- **Collaboration is the paid feature** on the hosted service: a free account keeps its own files in the Cloud
  (300 MB) but can't invite team members, create share links or open a live room. An active subscription unlocks
  teams, sharing and live editing. People invited by a paying team (members within paid seats, guests by link)
  join without paying. Checked on the server in `can()` (`doc.share`, `room.join`, `member.invite` need an
  entitlement with `collab=true`), never in the app; a lapsed plan makes shared documents read-only and closes
  rooms, deleting nothing.
- Billing module loads only when `STRIPE_SECRET_KEY` is set; otherwise limits from `PLAN_STORAGE_MB` /
  `PLAN_MAX_EDITORS` (empty = unlimited) and no billing routes exist.
- Website `web/`: pricing page and Cloud docs; links to `app.openpixel.dev`.
- *As built:*
  - **One place decides**: `cloud/src/billing/plans.ts` says, per space, whether it collaborates (`collab`), its
    bytes and (teams) its seats. Billing off: everything collaborates, `PLAN_STORAGE_MB` each, `PLAN_MAX_EDITORS`
    editors. Billing on: a team collaborates while its subscription is `active`, `trialing` or `past_due` (Stripe is
    retrying), with `SEAT_STORAGE_MB` (2 GB) per seat; someone's own files get `FREE_STORAGE_MB` (300 MB) and
    collaborate while they hold an editor's or admin's seat in such a team. Every route and the relay ask it.
  - **`can()` takes `collab`** on team, space and document resources: without it `doc.share`, `room.join` and
    `member.invite` are refused, and `doc.create`/`doc.write`/`version.create` only for a space's owner (a team
    without a plan is read-only; your own files stay yours). Narrowing access never needs a plan: new actions
    `doc.unshare` (turning a link off, removing or lowering guests) and `invitation.manage`, plus `team.billing`.
    A refusal only the plan causes answers `402` with the reason (`assertCanWithPlan`); anything else stays `404`.
  - **Seats**: editors and admins take one; viewers and guests don't. Making someone an editor or admin, or
    accepting such an invitation, takes an advisory lock per team, counts, then writes: 50 accepts at once with one
    seat left let exactly one in. Inviting an editor is refused up front when the plan is full. A team with a plan
    can't be deleted until it is cancelled.
  - **Stripe** (`cloud/src/billing/index.ts`, routes under `/api/teams/:id/plan`, admins only): Checkout with the
    configured price, `quantity = max(5, editors and admins)`, Stripe Tax and tax ids on; one customer per team
    (idempotency key), kept in `entitlement`; the portal; seat changes through `subscriptionItems.update` and never
    below the seats in use. The app opens only `checkout.stripe.com` and `billing.stripe.com`.
  - **Webhook** `POST /api/billing/webhook` (no session; 512 KB): raw body, signature with 300 s tolerance, the
    other mode ignored. The subscription is refetched before anything is stored, so a Stripe outage leaves the
    event new for Stripe to retry; then one transaction stores the event id (unique: replays and parallel duplicates
    change nothing) and writes the plan from the fetched subscription, the entitlement row locked by customer. A
    subscription of an unknown customer, or whose metadata names another team, is ignored, as is a second
    subscription while one is active. Order doesn't matter (`deleted` before `updated` stays ended).
  - **When a plan ends**: the relay checks every room again (`recheckAll`) and closes sockets whose space no longer
    collaborates; links stop admitting new people; files stay readable and downloadable.
  - **Nightly** (`cloud/src/jobs/reconcile.ts`, one server at a time): every subscription refetched, and customers
    whose checkout webhook never came looked up.
  - **App**: the team dialog has a Plan section for admins (seats used, renewal, Change seats, Manage billing,
    Choose a plan); the Cloud page says when a space has no plan. **Website**: `/pricing` and `/cloud`.
  - **Product decisions to confirm**: 2 GB per seat; own files shareable through a seat in a paid team; `past_due`
    still collaborating; viewers free with no cap.

## Security (applies to every phase)

Open source means attackers read the code, so safety comes from server-side checks and tests, never from hiding.
Everything below is "must have before launch" unless marked later.

**Authorization (the biggest risk: reading or changing another team's data)**
- One choke point `can(actor, action, resource)` in `cloud/src/access/`; every route calls it, and every query that
  loads a document, revision, team or grant goes through repository functions that take the actor and add the
  scope (team membership / grant / link) to the `WHERE` clause. A lint rule forbids importing the raw Drizzle
  tables outside `src/db/repos/`.
- Ids are UUIDs, but never treated as secrets: knowing an id grants nothing.
- "Not found" and "forbidden" both answer 404. Objects are strict (`.strict()`), so a body can't set `role`,
  `teamId` or `quantity` it wasn't meant to (mass assignment).
- **Better Auth's own organization endpoints that change things** (invite, accept, remove, set role, leave,
  delete) are switched off with `disabledPaths` and wrapped in our routes that call `can()` first, so there is no
  second, unguarded API.
- **Postgres row-level security as a second wall** on tenant tables (documents, revisions, room updates and
  snapshots, share links, grants): each request transaction sets `app.actor_id` / `app.link_id` with
  `set_config(..., true)`, policies call one `STABLE` function, `FORCE ROW LEVEL SECURITY`. A forgotten `WHERE`
  then returns nothing instead of another team's data. Jobs (webhooks, compaction, reconciliation) use a separate
  `openpixel_system` role, only from `cloud/src/jobs/`. Better Auth's tables have no RLS.
- Invariants in constraints: unique memberships, `CHECK` on role values, a deferred constraint trigger so a team
  always keeps an admin, `audit_event` insert-only for the app role, foreign keys with explicit `ON DELETE`.
- Permission matrix test: every role (owner, admin, editor, viewer, guest-view, guest-edit, other-team user,
  signed-out) × every route → expected allow/deny, generated from one table so a new route without a row fails CI.

**Input and output**
- Every route's params, query and body validated with zod from `src/contract/`; unknown keys rejected; route params
  that fail validation answer 404 before any query. JSON only; no HTML is built from values. Response schemas also
  validated in tests so no field (password hash, token, email of another team's member) leaks.
- Uploaded files parsed by the wasm core before they are stored (it already treats files as untrusted); size caps
  on every body.

**Accounts (Better Auth)**
- `baseURL` fixed from `PUBLIC_URL`, never from the `Host` header (else reset emails could link to an attacker's
  domain); `secret` ≥ 32 bytes or the server refuses to start.
- Cookies `Secure`, `HttpOnly`, `SameSite=Lax`, host-only on `app.openpixel.dev` (openpixel.dev never gets them);
  `trustedOrigins` = the server's own origin only; Hono `csrf()` on cookie-authenticated changes; the desktop uses
  bearer tokens; a request carrying both a cookie and a bearer token is refused.
- OAuth account linking only while signed in, never automatically by email; fresh session (≤10 min) required for
  2FA changes, email change, account deletion, billing portal and ownership transfer.
- Device-code approval page needs a fresh, 2FA-complete session, shows where the request came from and warns
  "only approve a code you started yourself"; each approved device is a named, revocable session.
- Rate limits stored in Postgres (survive restarts, shared by instances): sign-in, sign-up, reset, verify, 2FA,
  device-code polling; per IP and per account. Sign-up/reset answer the same for known and unknown emails.
- Passwords: library defaults (scrypt), minimum length 10, checked against a breached-password list (later).
- Sessions revocable (Sessions page, "sign out everywhere"); changing password or 2FA revokes other sessions; device
  tokens expire and can be revoked; static roles only (no `dynamicAccessControl`).
- Email change confirmed from the new address and notified to the old one; new sign-in from a new address emailed.

**Share links, invitations, tickets**
- Link secrets: 32 random bytes, sent only in the URL fragment, stored as SHA-256, compared in constant time; Reset
  rotates; revoking bumps the document's room epoch.
- Invitations bound to the invited email (accepting needs a verified session with that email), expire in 7 days,
  single use, per-sender daily limits.
- Room tickets: signed (HMAC with a server key), 5-minute expiry, carry document, epoch, permission, user; the
  relay re-checks expiry and epoch on every message it handles and closes the socket when either is stale.

**Relay**
- The ticket travels in the first frame, never the URL (no tickets in proxy logs); no ticket within 5 s → close.
  Revoking a session, removing a member or resetting a link closes affected sockets at once (in-process event).
- The server's wasm saver runs in a `worker_thread` with memory limits and a timeout, so a hostile document can't
  hang the process that also serves accounts and billing.
- Origin check for browsers; limits per frame (256 KiB, fragmented above), per room (doc size
  cap), per IP (connections), per user (rooms). Viewer and guest-view updates dropped; awareness stamped with the
  ticket's identity (no impersonation). Malformed frames close the socket. Fuzz test on the frame decoder.

**Storage and quotas**
- Bucket private; keys never leave the server; object keys are server-made (`docs/<uuid>/<sha256>`), never from
  user input. Quota: `UPDATE storage_usage SET used = used + $n WHERE owner = $o AND used + $n <= limit RETURNING`
  inside the upload transaction, so concurrent uploads cannot overshoot.

**Billing (Stripe)**
- Webhook route reads the **raw body**, verifies `Stripe-Signature` with the webhook secret and a 5-minute tolerance,
  stores each `event.id` in `stripe_event` (unique) before acting → replays are no-ops.
- Never trusts the client for price, plan or quantity: Checkout sessions are created server-side with the configured
  price id; quantity = seats counted on the server inside the same transaction that changes membership.
- Webhooks don't trust event order: on any subscription event, re-fetch the subscription from Stripe and write the
  current state (`status`, `quantity`, `current_period_end`) to `entitlement`.
- The Stripe customer id is stored per account and checked against the session's account on every portal/checkout
  call (no account can open another's portal). Nightly reconciliation job compares Stripe and the DB and logs
  differences. Live keys only in Coolify; CI and staging use test-mode keys.
- Seat-using changes (accept invitation, add member, change role) first lock the billing account row
  (`SELECT … FOR UPDATE`), then count, then write: 50 parallel accepts with one seat left → exactly one succeeds.
  If paid seats drop below seats in use, nobody is removed, but no seat can be added.
- Restricted Stripe key (only the permissions used); production refuses to start with a test key and staging with a
  live key; events whose `livemode` doesn't match are ignored.
- Billing off (empty key): no billing routes or webhook route are mounted; entitlements come from env limits, with
  collaboration on (someone running their own server has paid for it in hosting and upkeep).
  **Fail closed**: with `OPENPIXEL_HOSTED=true` (the official service) and no Stripe key the server refuses to
  start, so a config slip can't make everything free and unlimited.

**Database and secrets**
- Two roles: migration owner vs app role (DML only on app tables). Typed Drizzle queries only; raw SQL only in
  migrations and a reviewed `sql/` helper file. Migrations expand-only between releases.
- Config validated at boot; secrets only from env (Coolify), never logged (logger redacts `authorization`, `cookie`,
  `*secret*`, `*token*`, `password`); GitHub secret scanning + push protection on.

**Desktop talking to any server**
- Servers are untrusted input: every response validated with the same zod contract and size-capped; HTTPS required
  (except `localhost`); URLs with `user@` refused, hosts shown in punycode; first connection to a server other than
  `app.openpixel.dev` asks for confirmation; tokens stored per exact origin and only ever sent to that origin, by one
  `cloudFetch(serverId, path)` in the main process with `redirect: 'manual'` (any redirect = error); the page names
  servers by id, never by URL; on Linux without a keyring the token stays in memory only; downloaded files go
  through the core's file checks.

**Headers and the web editor**
- Strict CSP (`default-src 'self'`, `wasm-unsafe-eval` for the core, no inline script), HSTS, `X-Content-Type-Options`,
  `Referrer-Policy: no-referrer` (keeps link fragments out), `frame-ancestors 'none'`.

**CI/CD**
- Four independent gates on production: the admins-only `v*` tag ruleset; the guard regex + job `if`; the
  `cloud-production` environment with a required reviewer; the Coolify token existing only there. Treat that token
  as full control of production (it needs `write` to set the image tag); Coolify dashboard behind 2FA.
- Actions pinned by SHA (already the repo's rule), job-level `permissions` only, `persist-credentials: false`, no
  `${{ }}` inside `run:`; images built from digest-pinned bases with SBOM + provenance, cosign-signed, Trivy scan
  fails on fixable criticals; Dependabot for `cloud/` and its base image; CodeQL `security-extended` on `cloud/`;
  gitleaks; actionlint/zizmor on workflows; `npm audit --omit=dev --audit-level=high` gate; `cloud` CI job made a
  required check in `.github/setup-repo.sh`; CODEOWNERS on `cloud/src/{access,billing,db}` and `cloud/Dockerfile`.

**Before launch (later items marked in the phases)**
- An external security review / pentest of auth, sharing, relay and billing; a bug-bounty note in `SECURITY.md`
  (which also gains a "What OpenPixel Cloud trusts" section).

## Hosting setup (one-time, documented in `cloud/README.md`)

- DNS: `app.openpixel.dev`, `staging.app.openpixel.dev` → Hetzner server; Coolify handles TLS.
- Coolify: Postgres 17 resource (not exposed publicly), Cloud app as "Docker image"
  `ghcr.io/sophne/openpixel-cloud` with **auto-deploy off**, health check `/ready`, env from Coolify secrets.
- Two DB roles: `openpixel_owner` (migrations, run by the container's `migrate` step via `DATABASE_MIGRATION_URL`)
  and `openpixel_app` (DML only) for the server.
- Hetzner Object Storage: private buckets `openpixel-files` (+ staging), keys scoped to that bucket; a separate
  bucket for Coolify's scheduled Postgres backups (daily, 30 days), restore drill before launch.
- Coolify API token with deploy rights for the Cloud apps only, stored in the `cloud-production` / `cloud-staging`
  GitHub environments.

## How the work is done

- Each phase is one or more PRs from fresh branches off `origin/main` (in a git worktree, since this folder is
  shared with other sessions), squash-merged after code-owner review; commits end with the Co-Authored-By line;
  `docs/launch/` is never committed.
- Open item for later (doesn't block phase 0–1): the licence for `cloud/` (MIT like the repo, or AGPL-3.0).

## Verification

- `cd core && cargo test` (collab convergence, undo, golden files, native-vs-wasm).
- `cd cloud && npm test` against real Postgres (testcontainers / CI service):
  - permission matrix (every actor × every action, own team and other team; a route without rows fails CI);
  - IDOR: for every route with an id, team A using team B's ids (and mixed ids) → 404 and an unchanged database;
  - RLS: app role with no actor set sees 0 rows; DDL and audit updates fail;
  - webhooks: unsigned, wrong secret, stale timestamp, duplicate (applied once), `deleted` before `updated`
    (final state = Stripe's), livemode mismatch, metadata pointing at another account; Stripe CLI test clocks on
    staging for renewal, failed payment, cancellation;
  - concurrency: 50 parallel accepts with one seat left, 100 parallel uploads vs quota, demoting the last two
    admins at once, the same webhook twice in parallel;
  - auth: same answers for known/unknown emails, 429 on the 6th sign-in even with a forged `X-Forwarded-For`,
    foreign-Origin cookie POST → 403, forged `Host` doesn't change reset links, reset revokes sessions;
  - relay: fast-check fuzzing of frames (no crash, bounded memory), viewer updates never stored or broadcast,
    presence spoofing dropped, revocation closes sockets within 1 s; `cargo-fuzz` on the core's Yjs → document path;
  - migrations from empty and from the previous release's schema with seed data;
  - paid collaboration: with billing on, a free account gets 403/404 on share links, invitations, tickets and
    room join; after a test-mode subscription it works; after cancellation rooms close and documents turn read-only;
    with billing off (self-host) collaboration works without any plan.
- Desktop: cross-origin redirect never carries `Authorization`; http, `user@` and oversized discovery refused.
- Before launch: an external security review of authorization, billing, relay and desktop token handling.
- `cd desktop && npm test`, `npm run test:ui` (Share, Settings → Cloud), plus a two-app Playwright test editing one
  document through a local `docker compose up` Cloud: B sees A's cursor on the right cell and A's avatar; B
  follows A → B's sheet, frame and view match A's after A switches frame and zooms; B panning stops following;
  a viewer can follow but its edits never arrive.
- Self-host smoke: fresh `docker compose up` with empty Stripe keys → create-admin, sign up from the desktop app,
  save, share, edit live in two windows.
- Release dry run (Actions → release → Run workflow) builds the image without pushing; a `v…-beta.1` tag deploys
  staging only; a stable tag deploys production after the image check and before the desktop release is published.
