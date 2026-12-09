/* The shapes of everything the API takes and gives, in one place. The server validates every request with these
   and its tests validate every response; the desktop app (desktop/host/cloud) validates every answer it gets from any
   server with the same schemas, because a server is untrusted input to the app.
   Objects are strict: an unknown key is an error, so a body can't set a field (role, team, quantity) nobody meant
   it to. This file imports nothing but zod, so the desktop app can bundle it. */
import { z } from 'zod';

export const API_PREFIX = '/api';

// MARK: - Server

/** Social sign-in a server may offer; the app shows a button only for those its discovery lists. */
export const SOCIAL_PROVIDERS = ['google', 'apple', 'github'] as const;

export const AuthMethods = z
  .object({
    emailPassword: z.boolean(),
    deviceCode: z.boolean(),
    twoFactor: z.boolean(),
    social: z.array(z.enum(SOCIAL_PROVIDERS)).max(8),
  })
  .strict();

/** GET /.well-known/openpixel-cloud: what the app reads before it signs in anywhere. */
export const Discovery = z
  .object({
    service: z.literal('openpixel-cloud'),
    name: z.string().min(1).max(80),
    version: z.string().min(1).max(64),
    apiVersion: z.number().int().min(1),
    minAppVersion: z.string().regex(/^\d+\.\d+\.\d+$/),
    auth: AuthMethods,
    signups: z.enum(['open', 'invite', 'closed']),
    billing: z.boolean(),
    limits: z.object({ maxFileMb: z.number().int().positive() }).strict(),
  })
  .strict();
export type Discovery = z.infer<typeof Discovery>;

export const Version = z.object({ version: z.string().min(1).max(64), apiVersion: z.number().int().min(1) }).strict();
export const Ready = z.object({ ok: z.boolean() }).strict();

export const ErrorBody = z.object({ error: z.string().max(500) }).strict();

// MARK: - Accounts

export const Me = z
  .object({
    id: z.string().uuid(),
    name: z.string().max(200),
    email: z.string().email().max(320),
    emailVerified: z.boolean(),
    twoFactorEnabled: z.boolean(),
    serverAdmin: z.boolean(),
  })
  .strict();
export type Me = z.infer<typeof Me>;

/** What the app sends to sign in or up (to Better Auth's /api/auth/sign-in/email and /sign-up/email). */
export const SignInBody = z.object({ email: z.string().email().max(320), password: z.string().min(1).max(256) }).strict();
export const SignUpBody = z
  .object({ name: z.string().trim().min(1).max(100), email: z.string().email().max(320), password: z.string().min(10).max(256) })
  .strict();

/** Better Auth's answer to the device-code request (RFC 8628). Only the fields the app uses are read. */
export const DeviceCode = z.object({
  device_code: z.string().min(16).max(256),
  user_code: z.string().min(4).max(32),
  verification_uri: z.string().url().max(2048),
  verification_uri_complete: z.string().url().max(2048).optional(),
  expires_in: z.number().int().positive().max(3600),
  interval: z.number().int().positive().max(60),
});
export type DeviceCode = z.infer<typeof DeviceCode>;

export const DeviceToken = z.object({ access_token: z.string().min(16).max(4096), token_type: z.string().max(32) });
export const DeviceTokenError = z.object({ error: z.enum(['authorization_pending', 'slow_down', 'expired_token', 'access_denied', 'invalid_grant', 'invalid_request']) });

// MARK: - Teams

export const TeamRole = z.enum(['admin', 'editor', 'viewer']);
export const Team = z.object({ id: z.string().uuid(), name: z.string().min(1).max(100), slug: z.string().max(100), role: TeamRole }).strict();
export const TeamList = z.object({ teams: z.array(Team) }).strict();
export const CreateTeamBody = z.object({ name: z.string().trim().min(1).max(100) }).strict();
export const Member = z.object({ userId: z.string().uuid(), name: z.string().max(200), role: TeamRole }).strict();
export const MemberList = z.object({ members: z.array(Member) }).strict();

/** Route params. A value that isn't a UUID answers 404 before any query runs. */
export const TeamParams = z.object({ teamId: z.string().uuid() }).strict();
