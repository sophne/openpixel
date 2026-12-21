# OpenPixel Cloud

Accounts, teams, cloud files and (later) live collaboration for [OpenPixel](https://openpixel.dev). The official
service runs at **app.openpixel.dev**; anyone can run the same server for themselves. Billing (Stripe) is off unless
you give it keys, so a self-hosted server has no plans and no limits but the ones you set.

The design, the phases and the security rules are in [docs/cloud/PLAN.md](../docs/cloud/PLAN.md). This is phase 1:
accounts, teams, the deploy pipeline and the desktop app's sign-in. Documents, sharing, live editing and billing come
in the next phases.

- Node 22, [Hono](https://hono.dev), [Better Auth](https://better-auth.com), [Drizzle](https://orm.drizzle.team),
  PostgreSQL 17.
- One process; one Postgres; no other services.

## Run it yourself (Docker Compose)

```sh
cd cloud
cp .env.example .env
docker compose run --rm cloud secrets        # prints AUTH_SECRET=…; put it in .env
# fill in PUBLIC_URL, the three database passwords, and (optional) SMTP_URL
docker compose up -d
docker compose exec cloud openpixel-cloud create-admin --email you@example.com --name "Your Name"
```

`create-admin` reads the password from its input (type it and press Enter), or from `OPENPIXEL_ADMIN_PASSWORD`; it
never takes it on the command line. Nobody becomes an admin by signing up, so a new public server can't be taken over
by whoever signs up first.

Then in the OpenPixel app: **Home → Cloud → Add a server**, enter your `PUBLIC_URL`, sign in. Or open `PUBLIC_URL` in
a browser: the server also serves the web editor.

For anything but `localhost`, put a proxy that terminates TLS in front (Caddy, Traefik, nginx), use an `https://`
`PUBLIC_URL`, and set `TRUST_PROXY_HOPS=1`. Without `SMTP_URL`, verification and password-reset links are written to
the server's log (`docker compose logs cloud`) for you to pass on.

### Settings

All settings come from the environment (see [.env.example](.env.example)). The server checks them before it starts
and refuses to run on a bad one, naming the setting. The ones that matter most:

| Setting | |
|---|---|
| `PUBLIC_URL` | Where people reach the server. Emailed links and cookies use it, never the request's `Host`. |
| `AUTH_SECRET` | At least 32 random bytes (`openpixel-cloud secrets`). Changing it signs everyone out. |
| `DATABASE_URL` | The **app** login: data only. |
| `DATABASE_MIGRATION_URL` | The **owner** login. When set, `serve` migrates first and then drops it; or run `openpixel-cloud migrate` yourself and leave it out of the server's environment. |
| `SIGNUPS` | `open`, `invite` (only addresses with an invitation) or `closed`. |
| `TRUST_PROXY_HOPS` | Proxies in front that append to `X-Forwarded-For`. Too high a number lets clients pick their own address and dodge rate limits. |
| `STORAGE` | `disk` (a folder: `STORAGE_DIR`, a volume in Compose) or `s3` (`S3_ENDPOINT`, `S3_BUCKET`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`). The bucket stays private: files only pass through the server. |
| `MAX_FILE_MB`, `PLAN_STORAGE_MB`, `TRASH_DAYS` | Largest upload (32), space per person and per team when billing is off (1024), days a file stays in the trash (30). |
| `PLAN_MAX_EDITORS` | Billing off: the most editors and admins a team may have. Empty: no limit. |
| `GUEST_LINKS` | Share links: `off`, `accounts` (default: people sign in to open one) or `anyone` (without an account, a read-only look at the last saved version). |
| `WEB_DIR` | The web editor's files (`desktop/web/dist`), served at `/`. Set in the image; leave it out to serve only the API. |
| `STRIPE_SECRET_KEY` | Empty: billing off, and every space can share and edit live. Set (with `STRIPE_WEBHOOK_SECRET` and `STRIPE_PRICE_ID`): collaboration is what a team pays for (see *Billing*). |
| `FREE_STORAGE_MB`, `SEAT_STORAGE_MB` | Billing on: each person's own files (300), and each paid seat's share of its team's space (2048). |
| `OPENPIXEL_HOSTED` | Only for app.openpixel.dev: refuses to start without Stripe, SMTP and a proxy. |

### Billing

With `STRIPE_SECRET_KEY` set, a team buys one subscription to `STRIPE_PRICE_ID` (per seat, tiered by volume in
Stripe), with one seat for each editor and admin and at least 5. Viewers and people a single file is shared with
are free. Without an active plan (`active`, `trialing`, or `past_due` while Stripe retries) a team can't invite,
share or open live rooms, and its files are read-only; nothing is ever deleted. Someone's own files can be shared
while they hold a seat in a team with a plan. The server answers `402` with the reason.

Setting it up in Stripe (test mode first, on staging):

1. A product with one recurring USD price, *per unit*, *volume* tiers: 1–19 $2.00, 20–99 $1.75, 100+ $1.50.
   Its id is `STRIPE_PRICE_ID`.
2. Stripe Tax on, with the business address and registrations.
3. The customer portal: payment methods, invoices and cancelling on; **changing quantities off** (seats change in
   the app, which never lets them drop below the editors and admins a team has).
4. A webhook endpoint at `https://<your server>/api/billing/webhook` for `checkout.session.completed` and
   `customer.subscription.created`, `.updated`, `.deleted`, `.paused`, `.resumed`. Its signing secret is
   `STRIPE_WEBHOOK_SECRET`.
5. A restricted key (`rk_…`) with write access to Customers, Checkout Sessions, Customer portal and Subscriptions
   (items included), and nothing else. `OPENPIXEL_HOSTED` takes a live key only at `https://app.openpixel.dev` and a
   test key everywhere else.

The server never takes a price, a quantity or a plan from a request or from an event's body: it counts seats
itself, and every webhook makes the plan what a subscription freshly fetched from Stripe says. A nightly check does
the same for every team, in case a webhook was lost.

### Two database logins

The server never runs as the database owner. `docker/initdb/10-roles.sh` makes:

- `openpixel_owner`: owns the database, runs migrations;
- `openpixel_app`: what the server uses; `migrate` grants it `SELECT, INSERT, UPDATE, DELETE` and nothing else (no
  `CREATE`, `ALTER`, `DROP`, no access to the migrations' bookkeeping).

On your own Postgres:

```sql
CREATE ROLE openpixel_owner LOGIN PASSWORD '…';
CREATE ROLE openpixel_app LOGIN PASSWORD '…';
CREATE DATABASE openpixel OWNER openpixel_owner;
\c openpixel
ALTER SCHEMA public OWNER TO openpixel_owner;
REVOKE ALL ON DATABASE openpixel FROM PUBLIC;
GRANT CONNECT ON DATABASE openpixel TO openpixel_app;
```

## The hosted service (app.openpixel.dev on Hetzner, through Coolify)

One-time setup, done by hand by a maintainer:

1. **DNS**: `app.openpixel.dev` and `staging.app.openpixel.dev` → the Hetzner server. Coolify gets the certificates.
2. **Postgres**: a Coolify *PostgreSQL 17* resource per environment (production, staging), not exposed publicly.
   Create the two roles above in each (`openpixel_owner`, `openpixel_app`), with long random passwords.
3. **The app**: a Coolify application of type *Docker image*, image `ghcr.io/sophne/openpixel-cloud`, port 8080,
   health check path `/ready`, **auto-deploy off** (releases deploy it, never a push). Its environment (Coolify
   secrets): `PUBLIC_URL=https://app.openpixel.dev`, `OPENPIXEL_HOSTED=true`, `TRUST_PROXY_HOPS=1`, `AUTH_SECRET`,
   `DATABASE_URL` (app role), `DATABASE_MIGRATION_URL` (owner role), `SMTP_URL`, `MAIL_FROM`, `STRIPE_SECRET_KEY`
   (restricted live key) and `STRIPE_WEBHOOK_SECRET`. Staging is the same app again at `staging.app.openpixel.dev`
   with its own database, test-mode Stripe keys and `OPENPIXEL_HOSTED=true`.
4. **Object storage** (phase 2): private Hetzner buckets `openpixel-files` and `openpixel-files-staging`, keys scoped
   to their bucket. A separate bucket for Coolify's scheduled Postgres backups (daily, kept 30 days); do a restore
   drill before launch.
5. **Deploy token**: a Coolify API token that can deploy these two apps only (`deploy` + `write`: setting the image
   tag needs write). Treat it as full control of production. In GitHub, create two environments:
   - `cloud-production`: deployment tag rule `v*`, **a required reviewer**, secrets `COOLIFY_TOKEN`, variables
     `COOLIFY_URL` (e.g. `https://coolify.example.com`), `COOLIFY_APP_UUID`, `CLOUD_URL=https://app.openpixel.dev`;
   - `cloud-staging`: deployment tag rule `v*`, the same names for the staging app and
     `CLOUD_URL=https://staging.app.openpixel.dev`.
   The token lives only there, never in the desktop's `release` environment.
6. Coolify's dashboard behind 2FA.

### How a release deploys

Pushing a tag `v1.2.3` (admins only, see [RELEASING.md](../RELEASING.md)) runs `.github/workflows/release.yml`:

1. `cloud-image` tests the server against Postgres, builds the image for `linux/amd64` and `linux/arm64`, pushes
   `ghcr.io/sophne/openpixel-cloud:1.2.3` (and `latest` for a stable tag) with an SBOM and a provenance attestation,
   and signs it with cosign (keyless, tied to this workflow).
2. `cloud-deploy` checks that the tag is a stable `vX.Y.Z` on `main`, waits for the reviewer's approval in
   `cloud-production`, verifies the image's signature, tells Coolify to run that tag, and waits until
   `https://app.openpixel.dev/version` reports it. A pre-release tag (`v1.2.3-beta.1`) deploys staging instead.
3. Only then is the desktop release published, so a new app never reaches people before its server.

Merges to `main` deploy nothing. Migrations only ever add (expand-only), so the server can go first and older apps
keep working.

## Development

```sh
cd cloud
npm ci
npm run build:core       # the wasm core for the saver (Rust, the wasm32 target and wasm-bindgen-cli 0.2.100)
docker run -d --name opcloud-pg -e POSTGRES_PASSWORD=postgres -p 55432:5432 postgres:17-alpine
npm test                 # unit + integration tests against that Postgres (TEST_DATABASE_URL to use another)
npm run test:smoke       # the self-host path in Docker: compose up, create-admin, sign up, sign in
npm run typecheck && npm run lint
```

- `npm run auth:schema` rewrites `src/db/schema/auth.ts` from the tables Better Auth needs (after upgrading it or
  changing plugins); `npm run db:generate` then writes the migration. Never edit a migration that shipped.
- Only `src/db/` may touch the tables (lint rule): routes go through the repositories in `src/db/repos`, which take
  the actor and scope every query, and ask `can()` (`src/access`) first.
- Every route needs a row in `test/permissions.test.ts`, or the tests fail.
- `src/contract/` holds the request and response schemas; the desktop app validates every answer with them.

## What it trusts

Nothing a client sends: not the `Host` header (links come from `PUBLIC_URL`), not `X-Forwarded-For` beyond the
configured proxies, not ids (knowing one grants nothing; other teams' ids answer 404), not bodies (strict schemas). A
request with both a session cookie and a bearer token is refused; a cookie-carrying change must come from
`PUBLIC_URL`'s origin. Report security problems as [SECURITY.md](../SECURITY.md) says.

Files: every upload is read before it is stored (only OpenPixel files, within the size cap, every cel unpacking to
exactly its grid), stored under a key the server makes (`docs/<document id>/<sha-256>`), and saved on top of a named
revision only (an older base answers 409, never overwrites). Space is reserved in the same transaction as the save.
Postgres row-level security (`drizzle/0003_documents_security.sql`) is the second wall: the server's login sees only
the rows of the person a request is for. The audit log is append-only for that login. A cleanup worker in the server
(one instance at a time) deletes files that have been in the trash for `TRASH_DAYS`, and stored objects nothing
refers to any more.
