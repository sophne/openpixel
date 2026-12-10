/* The server's settings, read once from the environment and checked before anything starts. A setting that is
   missing, malformed or unsafe stops the server with a message naming it: OpenPixel Cloud never boots on a config it
   cannot trust (for example the hosted service without Stripe, which would make every plan free). Secrets come only
   from the environment and are never printed. */
import { z } from 'zod';

const bool = z
  .enum(['true', 'false', '1', '0', ''])
  .optional()
  .transform((v) => v === 'true' || v === '1');

const optionalText = z
  .string()
  .optional()
  .transform((v) => (v === undefined || v.trim() === '' ? undefined : v.trim()));

/** A Postgres role name as it can appear in GRANT without quoting. */
const roleName = z.string().regex(/^[a-z_][a-z0-9_]{0,62}$/, 'must be a lowercase Postgres role name');

const postgresUrl = z
  .string()
  .url()
  .refine((u) => /^postgres(ql)?:\/\//.test(u), 'must be a postgres:// URL');

const envSchema = z
  .object({
    NODE_ENV: z.enum(['production', 'development', 'test']).default('production'),
    /** Where people reach this server, e.g. https://app.openpixel.dev. Links in emails and the auth base URL come from
        here, never from the request's Host header. */
    PUBLIC_URL: z.string().url(),
    PORT: z.coerce.number().int().min(1).max(65535).default(8080),
    HOST: z.string().default('0.0.0.0'),
    /** What this server calls itself in the app's server list. */
    SERVER_NAME: z.string().min(1).max(80).default('OpenPixel Cloud'),
    /** The server's own database login: data only (no CREATE, ALTER, DROP). */
    DATABASE_URL: postgresUrl,
    /** The owner login that runs migrations (`openpixel-cloud migrate`). Only needed by that command. */
    DATABASE_MIGRATION_URL: postgresUrl.optional().or(z.literal('').transform(() => undefined)),
    /** The role DATABASE_URL logs in as; migrations grant it data access to every table. */
    DATABASE_APP_ROLE: roleName.default('openpixel_app'),
    /** Signs sessions and tokens. At least 32 bytes; `openpixel-cloud secrets` prints a fresh one. */
    AUTH_SECRET: z.string(),
    /** Who may create an account: anyone (open), only people with an invitation (invite), or nobody (closed). */
    SIGNUPS: z.enum(['open', 'invite', 'closed']).default('open'),
    /** The official hosted service (app.openpixel.dev). Turns on the fail-closed checks below. */
    OPENPIXEL_HOSTED: bool,
    /** Empty: billing is off and no billing routes exist (self-hosting). */
    STRIPE_SECRET_KEY: optionalText,
    STRIPE_WEBHOOK_SECRET: optionalText,
    /** The team plan's recurring price (price_…): per seat, tiered by volume in Stripe. Required when billing is on. */
    STRIPE_PRICE_ID: optionalText,
    /** How many reverse proxies sit in front of the server and append to X-Forwarded-For (Coolify's Traefik: 1).
        0: the address of the connection itself is the client's. A higher number than there really are lets anyone
        pick their own address and escape rate limits. */
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),
    /** smtp://user:pass@host:587 for account emails. Without it emails are written to the server log (self-hosting
        and development only). */
    SMTP_URL: optionalText,
    MAIL_FROM: z.string().default('OpenPixel Cloud <no-reply@localhost>'),
    /** Sign-in with GitHub / Google / Apple (optional). Both values of a pair, or neither. Apple's secret is the
        client-secret JWT made from your Sign in with Apple key. */
    GITHUB_CLIENT_ID: optionalText,
    GITHUB_CLIENT_SECRET: optionalText,
    GOOGLE_CLIENT_ID: optionalText,
    GOOGLE_CLIENT_SECRET: optionalText,
    APPLE_CLIENT_ID: optionalText,
    APPLE_CLIENT_SECRET: optionalText,
    /** Where files are kept: `disk` (a folder, for one machine) or `s3` (any S3-compatible bucket, e.g. Hetzner Object
        Storage). The bucket stays private: files only ever pass through this server. */
    STORAGE: z.enum(['disk', 's3']).default('disk'),
    /** `disk`: the folder (a volume in Docker). */
    STORAGE_DIR: z.string().default('./data/files'),
    /** `s3`: e.g. https://fsn1.your-objectstorage.com, the bucket, its region and a key that only reaches that bucket. */
    S3_ENDPOINT: optionalText,
    S3_BUCKET: optionalText,
    S3_REGION: z.string().regex(/^[a-z0-9-]{1,32}$/, 'must be a region name like eu-central-1').default('us-east-1'),
    S3_ACCESS_KEY_ID: optionalText,
    S3_SECRET_ACCESS_KEY: optionalText,
    /** The largest file anyone may upload, in MB. */
    MAX_FILE_MB: z.coerce.number().int().min(1).max(512).default(32),
    /** How much each person's own files and each team's files may take, in MB (billing replaces this for paid plans). */
    PLAN_STORAGE_MB: z.coerce.number().int().min(1).max(10_000_000).default(1024),
    /** Billing on: what each person's own files and each team without a plan may take, in MB. */
    FREE_STORAGE_MB: z.coerce.number().int().min(1).max(10_000_000).default(300),
    /** Billing on: what each paid seat adds to its team's files, in MB. */
    SEAT_STORAGE_MB: z.coerce.number().int().min(1).max(10_000_000).default(2048),
    /** Billing off: how many editors and admins a team may have. Empty: no limit. */
    PLAN_MAX_EDITORS: z.preprocess((v) => (v === '' ? undefined : v), z.coerce.number().int().min(1).max(100_000).optional()),
    /** Days a file stays in the trash before it is deleted for good. */
    TRASH_DAYS: z.coerce.number().int().min(1).max(365).default(30),
    /** Who a file's share link lets in: nobody (off: no share links), people signed in to this server (accounts), or
        also signed-out visitors, who may only look at the file's last saved version (anyone). */
    GUEST_LINKS: z.enum(['off', 'accounts', 'anyone']).default('accounts'),
    /** The web editor's built files (desktop/web/dist: index.html and assets/). Empty: no web editor is served (the
        API, the device page and the reset page still are). The image sets it. */
    WEB_DIR: optionalText,
    /** The oldest desktop app this server still works with. */
    MIN_APP_VERSION: z
      .string()
      .regex(/^\d+\.\d+\.\d+$/)
      .default('1.0.0'),
    /** Set by the image build; `dev` when run from source. */
    OPENPIXEL_VERSION: z.string().min(1).max(64).default('dev'),
    LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  })
  .superRefine((env, ctx) => {
    const fail = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
    let url: URL;
    try {
      url = new URL(env.PUBLIC_URL);
    } catch {
      return; // already reported as an invalid URL
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') fail('PUBLIC_URL', 'must be http(s)');
    if (url.pathname !== '/' || url.search || url.hash || url.username || url.password) {
      fail('PUBLIC_URL', 'must be an origin only, like https://app.example.com (no path, query or user)');
    }
    const local = isLocalHost(url.hostname);
    if (url.protocol === 'http:' && !local) fail('PUBLIC_URL', 'must use https:// unless the server is on localhost');
    if (Buffer.byteLength(env.AUTH_SECRET, 'utf8') < 32) fail('AUTH_SECRET', 'must be at least 32 bytes (run `openpixel-cloud secrets`)');
    if (/^(change-?me|secret|password|x+|0+)$/i.test(env.AUTH_SECRET) || new Set(env.AUTH_SECRET).size < 8) {
      fail('AUTH_SECRET', 'looks like a placeholder; use a random value (run `openpixel-cloud secrets`)');
    }
    if (Boolean(env.GITHUB_CLIENT_ID) !== Boolean(env.GITHUB_CLIENT_SECRET)) fail('GITHUB_CLIENT_SECRET', 'set both GitHub values or neither');
    if (Boolean(env.GOOGLE_CLIENT_ID) !== Boolean(env.GOOGLE_CLIENT_SECRET)) fail('GOOGLE_CLIENT_SECRET', 'set both Google values or neither');
    if (Boolean(env.APPLE_CLIENT_ID) !== Boolean(env.APPLE_CLIENT_SECRET)) fail('APPLE_CLIENT_SECRET', 'set both Apple values or neither');
    if (env.STRIPE_SECRET_KEY && !/^(sk|rk)_(live|test)_/.test(env.STRIPE_SECRET_KEY)) fail('STRIPE_SECRET_KEY', 'is not a Stripe secret or restricted key');
    if (env.STRIPE_SECRET_KEY && !env.STRIPE_WEBHOOK_SECRET) fail('STRIPE_WEBHOOK_SECRET', 'is required when billing is on');
    if (env.STRIPE_WEBHOOK_SECRET && !/^whsec_[A-Za-z0-9]+$/.test(env.STRIPE_WEBHOOK_SECRET)) fail('STRIPE_WEBHOOK_SECRET', 'is not a Stripe webhook signing secret (whsec_…)');
    if (env.STRIPE_SECRET_KEY && !env.STRIPE_PRICE_ID) fail('STRIPE_PRICE_ID', 'is required when billing is on');
    if (env.STRIPE_PRICE_ID && !/^price_[A-Za-z0-9]+$/.test(env.STRIPE_PRICE_ID)) fail('STRIPE_PRICE_ID', 'is not a Stripe price id (price_…)');
    if (!env.STRIPE_SECRET_KEY && (env.STRIPE_WEBHOOK_SECRET || env.STRIPE_PRICE_ID)) fail('STRIPE_SECRET_KEY', 'is required when the other Stripe settings are set');
    if (env.SMTP_URL && !/^smtps?:\/\//.test(env.SMTP_URL)) fail('SMTP_URL', 'must be an smtp:// or smtps:// URL');
    if (env.STORAGE === 's3') {
      for (const key of ['S3_ENDPOINT', 'S3_BUCKET', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY'] as const) {
        if (!env[key]) fail(key, 'is required when STORAGE=s3');
      }
      if (env.S3_BUCKET && !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(env.S3_BUCKET)) fail('S3_BUCKET', 'is not a bucket name');
      if (env.S3_ENDPOINT) {
        try {
          const e = new URL(env.S3_ENDPOINT);
          if (e.pathname !== '/' || e.search || e.username) fail('S3_ENDPOINT', 'must be an origin only, like https://fsn1.your-objectstorage.com');
          if (e.protocol !== 'https:' && !isLocalHost(e.hostname)) fail('S3_ENDPOINT', 'must use https:// unless it is on localhost');
        } catch {
          fail('S3_ENDPOINT', 'is not a URL');
        }
      }
    }
    // The hosted service fails closed: a forgotten key must never turn into free, unlimited plans or lost emails.
    if (env.OPENPIXEL_HOSTED) {
      if (env.NODE_ENV !== 'production') fail('NODE_ENV', 'must be production on the hosted service');
      if (!env.STRIPE_SECRET_KEY) fail('STRIPE_SECRET_KEY', 'is required when OPENPIXEL_HOSTED=true (billing cannot be off on the hosted service)');
      // Production charges for real; staging (any other address) never does.
      const production = url.origin === HOSTED_ORIGIN;
      if (env.STRIPE_SECRET_KEY && production && !/_live_/.test(env.STRIPE_SECRET_KEY)) fail('STRIPE_SECRET_KEY', `must be a live key on ${HOSTED_ORIGIN}`);
      if (env.STRIPE_SECRET_KEY && !production && !/_test_/.test(env.STRIPE_SECRET_KEY)) fail('STRIPE_SECRET_KEY', `must be a test key anywhere but ${HOSTED_ORIGIN} (staging)`);
      if (!env.SMTP_URL) fail('SMTP_URL', 'is required when OPENPIXEL_HOSTED=true (account emails cannot go to the log)');
      if (url.protocol !== 'https:') fail('PUBLIC_URL', 'must use https:// when OPENPIXEL_HOSTED=true');
      if (env.TRUST_PROXY_HOPS < 1) fail('TRUST_PROXY_HOPS', 'must be at least 1 behind the hosted service\'s proxy');
      if (env.STORAGE !== 's3') fail('STORAGE', 'must be s3 when OPENPIXEL_HOSTED=true (files cannot live on one machine\'s disk)');
    }
  });

export type Env = z.input<typeof envSchema>;

/** The official service's address: the only one that may charge with a live Stripe key. */
export const HOSTED_ORIGIN = 'https://app.openpixel.dev';

export interface Config {
  env: 'production' | 'development' | 'test';
  publicUrl: string;
  /** PUBLIC_URL's origin: the only origin trusted for cookies, CSRF checks and redirects. */
  origin: string;
  /** The cookie gets `Secure`: PUBLIC_URL is https. */
  secureCookies: boolean;
  port: number;
  host: string;
  serverName: string;
  databaseUrl: string;
  migrationUrl: string | undefined;
  appRole: string;
  authSecret: string;
  signups: 'open' | 'invite' | 'closed';
  hosted: boolean;
  billing: { enabled: false } | { enabled: true; secretKey: string; webhookSecret: string; priceId: string; live: boolean };
  /** What plans allow (src/billing/plans.ts): with billing on, a free space's bytes, each paid seat's bytes and the
      fewest seats a plan has; with billing off, the most editors a team may have (null: no limit). */
  plans: { freeBytes: number; seatBytes: number; minSeats: number; maxEditors: number | null };
  trustProxyHops: number;
  mail: { smtpUrl: string | undefined; from: string };
  social: Partial<Record<'github' | 'google' | 'apple', { clientId: string; clientSecret: string }>>;
  storage:
    | { kind: 'disk'; dir: string }
    | { kind: 's3'; endpoint: string; bucket: string; region: string; accessKeyId: string; secretAccessKey: string };
  limits: { maxFileBytes: number; spaceBytes: number; trashDays: number };
  guestLinks: 'off' | 'accounts' | 'anyone';
  webDir: string | undefined;
  minAppVersion: string;
  version: string;
  logLevel: 'debug' | 'info' | 'warn' | 'error';
}

export class ConfigError extends Error {
  constructor(readonly problems: string[]) {
    super(`OpenPixel Cloud will not start, its settings need fixing:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    this.name = 'ConfigError';
  }
}

export function isLocalHost(hostname: string): boolean {
  const h = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return h === 'localhost' || h.endsWith('.localhost') || h === '127.0.0.1' || h === '::1';
}

/** Reads and checks the settings. Throws ConfigError listing every problem (never the secret values themselves). */
export function loadConfig(source: Record<string, string | undefined> = process.env): Config {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    // Issue messages are ours or zod's ("Required", "Invalid url"): they name the setting, never echo its value.
    throw new ConfigError(parsed.error.issues.map((i) => `${i.path.join('.') || 'environment'}: ${i.message}`));
  }
  const e = parsed.data;
  const url = new URL(e.PUBLIC_URL);
  const social: Config['social'] = {};
  if (e.GITHUB_CLIENT_ID && e.GITHUB_CLIENT_SECRET) social.github = { clientId: e.GITHUB_CLIENT_ID, clientSecret: e.GITHUB_CLIENT_SECRET };
  if (e.GOOGLE_CLIENT_ID && e.GOOGLE_CLIENT_SECRET) social.google = { clientId: e.GOOGLE_CLIENT_ID, clientSecret: e.GOOGLE_CLIENT_SECRET };
  if (e.APPLE_CLIENT_ID && e.APPLE_CLIENT_SECRET) social.apple = { clientId: e.APPLE_CLIENT_ID, clientSecret: e.APPLE_CLIENT_SECRET };
  return {
    env: e.NODE_ENV,
    publicUrl: url.origin,
    origin: url.origin,
    secureCookies: url.protocol === 'https:',
    port: e.PORT,
    host: e.HOST,
    serverName: e.SERVER_NAME,
    databaseUrl: e.DATABASE_URL,
    migrationUrl: e.DATABASE_MIGRATION_URL,
    appRole: e.DATABASE_APP_ROLE,
    authSecret: e.AUTH_SECRET,
    signups: e.SIGNUPS,
    hosted: e.OPENPIXEL_HOSTED,
    billing:
      e.STRIPE_SECRET_KEY && e.STRIPE_WEBHOOK_SECRET && e.STRIPE_PRICE_ID
        ? { enabled: true, secretKey: e.STRIPE_SECRET_KEY, webhookSecret: e.STRIPE_WEBHOOK_SECRET, priceId: e.STRIPE_PRICE_ID, live: /_live_/.test(e.STRIPE_SECRET_KEY) }
        : { enabled: false },
    plans: { freeBytes: e.FREE_STORAGE_MB * 1024 * 1024, seatBytes: e.SEAT_STORAGE_MB * 1024 * 1024, minSeats: 5, maxEditors: e.PLAN_MAX_EDITORS ?? null },
    trustProxyHops: e.TRUST_PROXY_HOPS,
    mail: { smtpUrl: e.SMTP_URL, from: e.MAIL_FROM },
    social,
    storage:
      e.STORAGE === 's3'
        ? { kind: 's3', endpoint: new URL(e.S3_ENDPOINT!).origin, bucket: e.S3_BUCKET!, region: e.S3_REGION, accessKeyId: e.S3_ACCESS_KEY_ID!, secretAccessKey: e.S3_SECRET_ACCESS_KEY! }
        : { kind: 'disk', dir: e.STORAGE_DIR },
    limits: { maxFileBytes: e.MAX_FILE_MB * 1024 * 1024, spaceBytes: e.PLAN_STORAGE_MB * 1024 * 1024, trashDays: e.TRASH_DAYS },
    guestLinks: e.GUEST_LINKS,
    webDir: e.WEB_DIR,
    minAppVersion: e.MIN_APP_VERSION,
    version: e.OPENPIXEL_VERSION,
    logLevel: e.LOG_LEVEL,
  };
}
