/* Accounts, with Better Auth: email + password (verified email required), password reset, sessions in Postgres,
   TOTP two-factor, bearer tokens and device codes for the desktop app, optional GitHub/Google sign-in, and teams
   (the organization plugin: roles admin / editor / viewer).
   Safety choices made here, each with a test in test/auth.test.ts:
   - baseURL is PUBLIC_URL, never the request's Host, so emailed links can't point elsewhere;
   - only PUBLIC_URL's origin is trusted (cookies are host-only, SameSite=Lax, Secure on https);
   - rate limits are stored in Postgres and keyed on the address `clientIp` worked out (src/net.ts), never on a
     header the client could send;
   - every organization endpoint is switched off: teams change only through our routes, which ask `can()` first;
   - accounts are never linked by email on their own; a provider is linked only while signed in. */
import { betterAuth, type BetterAuthOptions } from 'better-auth';
import { APIError } from 'better-auth/api';
import { bearer } from 'better-auth/plugins/bearer';
import { deviceAuthorization } from 'better-auth/plugins/device-authorization';
import { organization } from 'better-auth/plugins/organization';
import { createAccessControl } from 'better-auth/plugins/access';
import { twoFactor } from 'better-auth/plugins/two-factor';
import type { Config } from '../config';
import type { Db } from '../db';
import * as invitations from '../db/repos/invitations';
import { authDatabase } from '../db/auth-adapter';
import type { Mailer } from '../mail';
import { CLIENT_IP_HEADER } from '../net';
import { DESKTOP_CLIENT_ID } from '../version';

/** Sessions are fresh for this long after sign-in: approving a device or changing 2FA needs a fresh one. */
export const FRESH_SESSION_SECONDS = 10 * 60;

/** Team roles. Static: no dynamic access control. What each may do is decided by `can()` (src/access). */
const ac = createAccessControl({ team: ['read'] } as const);
export const teamRoles = {
  admin: ac.newRole({ team: ['read'] }),
  editor: ac.newRole({ team: ['read'] }),
  viewer: ac.newRole({ team: ['read'] }),
};

export interface AuthDeps {
  config: Config;
  db: Db | null;
  mailer: Mailer;
}

function plugins(config: Config) {
  return [
    twoFactor({ issuer: config.serverName }),
    // The desktop app keeps a session token and sends it as `Authorization: Bearer`; only signed tokens count.
    bearer({ requireSignature: true }),
    deviceAuthorization({
      expiresIn: '10m',
      interval: '5s',
      verificationUri: `${config.publicUrl}/device`,
      validateClient: (clientId: string) => clientId === DESKTOP_CLIENT_ID,
    }),
    organization({
      ac,
      roles: teamRoles,
      creatorRole: 'admin',
      invitationExpiresIn: 7 * 24 * 60 * 60,
    }),
  ];
}

/** Every path the organization plugin would add. All of them are switched off (see `disabledPaths`). */
export function organizationPaths(config: Config): string[] {
  const org = plugins(config).find((p) => p.id === 'organization');
  const endpoints = (org?.endpoints ?? {}) as Record<string, { path?: string }>;
  return Object.values(endpoints)
    .map((e) => e.path)
    .filter((p): p is string => typeof p === 'string')
    .sort();
}

/** Sign-in and account paths with their own, tighter limits (per address; see also src/limits.ts per account). */
export const AUTH_RATE_RULES: Record<string, { window: number; max: number }> = {
  '/sign-in/email': { window: 60, max: 5 },
  '/sign-up/email': { window: 60 * 60, max: 10 },
  '/request-password-reset': { window: 60 * 60, max: 5 },
  '/reset-password': { window: 60 * 60, max: 10 },
  '/send-verification-email': { window: 60 * 60, max: 5 },
  '/verify-email': { window: 60 * 60, max: 20 },
  '/two-factor/verify-totp': { window: 60, max: 5 },
  '/two-factor/verify-backup-code': { window: 60, max: 5 },
  '/two-factor/enable': { window: 60, max: 5 },
  '/device/code': { window: 60, max: 10 },
  '/device/token': { window: 60, max: 30 },
  '/device/approve': { window: 60, max: 10 },
};

export function authOptions({ config, db, mailer }: AuthDeps): BetterAuthOptions {
  const socialProviders: NonNullable<BetterAuthOptions['socialProviders']> = {};
  if (config.social.github) socialProviders.github = { ...config.social.github, disableImplicitSignUp: config.signups !== 'open' };
  if (config.social.google) socialProviders.google = { ...config.social.google, disableImplicitSignUp: config.signups !== 'open' };
  if (config.social.apple) socialProviders.apple = { ...config.social.apple, disableImplicitSignUp: config.signups !== 'open' };

  return {
    appName: config.serverName,
    baseURL: config.publicUrl,
    basePath: '/api/auth',
    secret: config.authSecret,
    // Apple posts its answer back from its own page (form_post); Better Auth turns that into a GET here at once.
    trustedOrigins: [config.origin, ...(config.social.apple ? ['https://appleid.apple.com'] : [])],
    ...(db ? { database: authDatabase(db) } : {}),
    emailAndPassword: {
      enabled: true,
      disableSignUp: config.signups === 'closed',
      requireEmailVerification: true,
      minPasswordLength: 10,
      maxPasswordLength: 256,
      autoSignIn: false,
      revokeSessionsOnPasswordReset: true,
      resetPasswordTokenExpiresIn: 60 * 60,
      async sendResetPassword({ user, url }) {
        await mailer.send({
          to: user.email,
          subject: 'Reset your OpenPixel password',
          text: `Someone asked to reset the password of your OpenPixel account on ${config.publicUrl}.\n\nTo choose a new one, open:\n${url}\n\nIf it wasn't you, ignore this email: nothing changes.`,
          link: url,
        });
      },
    },
    emailVerification: {
      sendOnSignUp: true,
      sendOnSignIn: true,
      autoSignInAfterVerification: false,
      expiresIn: 24 * 60 * 60,
      async sendVerificationEmail({ user, url }) {
        await mailer.send({
          to: user.email,
          subject: 'Confirm your email for OpenPixel',
          text: `Confirm your email address for OpenPixel Cloud on ${config.publicUrl}:\n${url}\n\nIf you didn't create an account, ignore this email.`,
          link: url,
        });
      },
    },
    socialProviders,
    account: {
      accountLinking: { enabled: true, disableImplicitLinking: true, trustedProviders: [] },
    },
    session: {
      expiresIn: 30 * 24 * 60 * 60,
      updateAge: 24 * 60 * 60,
      freshAge: FRESH_SESSION_SECONDS,
    },
    user: {
      // Changing the email or deleting the account come later, behind a fresh session (docs/cloud/PLAN.md).
      changeEmail: { enabled: false },
      deleteUser: { enabled: false },
    },
    rateLimit: {
      enabled: true,
      storage: 'database',
      window: 60,
      max: 100,
      customRules: AUTH_RATE_RULES,
    },
    advanced: {
      cookiePrefix: 'openpixel',
      useSecureCookies: config.secureCookies,
      // Host-only (no Domain attribute): openpixel.dev and other subdomains never receive the session.
      defaultCookieAttributes: { sameSite: 'lax', httpOnly: true, secure: config.secureCookies },
      ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] },
      database: { generateId: 'uuid' },
      // On, always. Better Auth turns both off by itself under NODE_ENV=test; set here, the tests run what runs live.
      disableOriginCheck: false,
      disableCSRFCheck: false,
    },
    disabledPaths: organizationPaths(config),
    databaseHooks: {
      user: {
        create: {
          async before(user, ctx) {
            // Only sign-ups over HTTP are limited: the operator's `openpixel-cloud create-admin` has no request.
            if (!ctx) return { data: user };
            if (config.signups === 'closed') throw new APIError('FORBIDDEN', { message: 'Sign-up is closed on this server.' });
            // Invite-only servers: an account needs a pending invitation for that address.
            if (config.signups === 'invite') {
              if (!db || !(await invitations.hasPendingFor(db, user.email))) {
                throw new APIError('FORBIDDEN', { message: 'Sign-up on this server needs an invitation.' });
              }
            }
            return { data: user };
          },
        },
      },
    },
    plugins: plugins(config),
    telemetry: { enabled: false },
  };
}

export function createAuth(deps: AuthDeps & { db: Db }) {
  return betterAuth(authOptions(deps));
}

export type Auth = ReturnType<typeof createAuth>;
