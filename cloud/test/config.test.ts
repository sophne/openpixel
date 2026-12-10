/* The server refuses to start on a config it can't trust, and says which setting is wrong without echoing secrets. */
import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../src/config';

const base = {
  PUBLIC_URL: 'https://app.example.com',
  DATABASE_URL: 'postgres://openpixel_app:pw@db:5432/openpixel',
  AUTH_SECRET: 'a-real-looking-secret-0123456789abcdefghijklm',
};
const hosted = { ...base, PUBLIC_URL: 'https://app.openpixel.dev', OPENPIXEL_HOSTED: 'true', NODE_ENV: 'production', STRIPE_SECRET_KEY: 'rk_live_abc123', STRIPE_WEBHOOK_SECRET: 'whsec_abc', STRIPE_PRICE_ID: 'price_team', SMTP_URL: 'smtp://u:p@mail:587', TRUST_PROXY_HOPS: '1', STORAGE: 's3', S3_ENDPOINT: 'https://fsn1.your-objectstorage.com', S3_BUCKET: 'openpixel-files', S3_ACCESS_KEY_ID: 'key-id', S3_SECRET_ACCESS_KEY: 'key-secret' };

function problems(env: Record<string, string>): string[] {
  try {
    loadConfig(env);
  } catch (e) {
    expect(e).toBeInstanceOf(ConfigError);
    return (e as ConfigError).problems;
  }
  return [];
}

describe('file storage settings', () => {
  it('defaults to a folder and 32 MB files', () => {
    const c = loadConfig(base);
    expect(c.storage).toEqual({ kind: 'disk', dir: './data/files' });
    expect(c.limits.maxFileBytes).toBe(32 * 1024 * 1024);
    expect(c.limits.trashDays).toBe(30);
  });
  it('s3 needs its endpoint, bucket and key, over https', () => {
    expect(problems({ ...base, STORAGE: 's3' }).join('\n')).toMatch(/S3_ENDPOINT.*\n.*S3_BUCKET.*\n.*S3_ACCESS_KEY_ID.*\n.*S3_SECRET_ACCESS_KEY/s);
    const s3 = { ...base, STORAGE: 's3', S3_ENDPOINT: 'https://fsn1.your-objectstorage.com', S3_BUCKET: 'openpixel-files', S3_ACCESS_KEY_ID: 'id', S3_SECRET_ACCESS_KEY: 'secret' };
    expect(loadConfig(s3).storage).toMatchObject({ kind: 's3', endpoint: 'https://fsn1.your-objectstorage.com', bucket: 'openpixel-files', region: 'us-east-1' });
    expect(problems({ ...s3, S3_ENDPOINT: 'http://storage.example.com' }).join('\n')).toMatch(/S3_ENDPOINT: must use https/);
    expect(problems({ ...s3, S3_ENDPOINT: 'https://storage.example.com/bucket' }).join('\n')).toMatch(/S3_ENDPOINT: must be an origin/);
    expect(problems({ ...s3, S3_BUCKET: 'Bad_Bucket' }).join('\n')).toMatch(/S3_BUCKET/);
    // A problem names the setting, never its value.
    expect(problems({ ...s3, S3_SECRET_ACCESS_KEY: '', S3_ENDPOINT: 'nope' }).join('\n')).not.toContain('secret');
  });
  it('the hosted service keeps files in s3', () => {
    expect(problems({ ...hosted, STORAGE: 'disk' }).join('\n')).toMatch(/STORAGE: must be s3/);
  });
});

describe('config fails closed', () => {
  it('a complete self-host config starts, with billing off', () => {
    const c = loadConfig(base);
    expect(c.billing.enabled).toBe(false);
    expect(c.origin).toBe('https://app.example.com');
    expect(c.secureCookies).toBe(true);
    expect(c.signups).toBe('open');
  });

  it('the hosted service starts only with billing, email and a proxy configured', () => {
    expect(problems(hosted)).toEqual([]);
    expect(loadConfig(hosted).billing).toMatchObject({ enabled: true, live: true });
    const { STRIPE_SECRET_KEY: _s, ...noStripe } = hosted;
    expect(problems(noStripe).join('\n')).toMatch(/STRIPE_SECRET_KEY: is required when OPENPIXEL_HOSTED=true/);
    expect(problems({ ...hosted, STRIPE_SECRET_KEY: '' }).join('\n')).toMatch(/STRIPE_SECRET_KEY/);
    const { SMTP_URL: _m, ...noSmtp } = hosted;
    expect(problems(noSmtp).join('\n')).toMatch(/SMTP_URL/);
    expect(problems({ ...hosted, TRUST_PROXY_HOPS: '0' }).join('\n')).toMatch(/TRUST_PROXY_HOPS/);
    expect(problems({ ...hosted, NODE_ENV: 'development' }).join('\n')).toMatch(/NODE_ENV/);
  });

  it('production charges only with a live key, and staging only with a test key', () => {
    expect(problems({ ...hosted, STRIPE_SECRET_KEY: 'rk_test_abc123' }).join('\n')).toMatch(/STRIPE_SECRET_KEY: must be a live key on https:\/\/app.openpixel.dev/);
    const staging = { ...hosted, PUBLIC_URL: 'https://staging.openpixel.dev' };
    expect(problems(staging).join('\n')).toMatch(/STRIPE_SECRET_KEY: must be a test key/);
    expect(problems({ ...staging, STRIPE_SECRET_KEY: 'rk_test_abc123' })).toEqual([]);
    expect(loadConfig({ ...staging, STRIPE_SECRET_KEY: 'rk_test_abc123' }).billing).toMatchObject({ enabled: true, live: false, priceId: 'price_team' });
  });

  it('the auth secret must be at least 32 bytes and not a placeholder', () => {
    expect(problems({ ...base, AUTH_SECRET: 'short' }).join('\n')).toMatch(/AUTH_SECRET: must be at least 32 bytes/);
    expect(problems({ ...base, AUTH_SECRET: 'x'.repeat(40) }).join('\n')).toMatch(/AUTH_SECRET: looks like a placeholder/);
    const { AUTH_SECRET: _a, ...none } = base;
    expect(problems(none).join('\n')).toMatch(/AUTH_SECRET/);
  });

  it('never prints a secret value in its message', () => {
    const secret = 'sk_test_0123456789-but-not-a-valid-pairing';
    try {
      loadConfig({ ...base, AUTH_SECRET: 'tiny', STRIPE_SECRET_KEY: secret });
    } catch (e) {
      expect(String((e as Error).message)).not.toContain('tiny');
      expect(String((e as Error).message)).not.toContain(secret);
    }
  });

  it('PUBLIC_URL is an https origin (http only on localhost), with no path, user or query', () => {
    expect(problems({ ...base, PUBLIC_URL: 'http://app.example.com' }).join('\n')).toMatch(/PUBLIC_URL: must use https/);
    expect(problems({ ...base, PUBLIC_URL: 'http://localhost:8080' })).toEqual([]);
    expect(problems({ ...base, PUBLIC_URL: 'https://app.example.com/cloud' }).join('\n')).toMatch(/origin only/);
    expect(problems({ ...base, PUBLIC_URL: 'https://user:pw@app.example.com' }).join('\n')).toMatch(/origin only/);
    expect(problems({ ...base, PUBLIC_URL: 'not a url' }).join('\n')).toMatch(/PUBLIC_URL/);
  });

  it('billing needs both Stripe values and a real key shape', () => {
    expect(problems({ ...base, STRIPE_SECRET_KEY: 'sk_test_abc' }).join('\n')).toMatch(/STRIPE_WEBHOOK_SECRET/);
    expect(problems({ ...base, STRIPE_SECRET_KEY: 'pk_test_abc', STRIPE_WEBHOOK_SECRET: 'whsec_x', STRIPE_PRICE_ID: 'price_x' }).join('\n')).toMatch(/STRIPE_SECRET_KEY/);
    expect(problems({ ...base, STRIPE_SECRET_KEY: 'sk_test_abc', STRIPE_WEBHOOK_SECRET: 'whsec_x' }).join('\n')).toMatch(/STRIPE_PRICE_ID: is required/);
    expect(problems({ ...base, STRIPE_SECRET_KEY: 'sk_test_abc', STRIPE_WEBHOOK_SECRET: 'whsec_x', STRIPE_PRICE_ID: 'prod_x' }).join('\n')).toMatch(/STRIPE_PRICE_ID: is not a Stripe price id/);
    expect(problems({ ...base, STRIPE_WEBHOOK_SECRET: 'whsec_x' }).join('\n')).toMatch(/STRIPE_SECRET_KEY: is required when the other Stripe settings/);
    const on = loadConfig({ ...base, STRIPE_SECRET_KEY: 'sk_test_abc', STRIPE_WEBHOOK_SECRET: 'whsec_x', STRIPE_PRICE_ID: 'price_x' });
    expect(on.billing).toMatchObject({ enabled: true, live: false, priceId: 'price_x' });
    expect(on.plans).toEqual({ freeBytes: 300 * 1048576, seatBytes: 2048 * 1048576, minSeats: 5, maxEditors: null });
    expect(loadConfig({ ...base, PLAN_MAX_EDITORS: '3' }).plans.maxEditors).toBe(3);
  });

  it('social sign-in needs both halves of a pair', () => {
    expect(problems({ ...base, GITHUB_CLIENT_ID: 'id' }).join('\n')).toMatch(/GITHUB_CLIENT_SECRET/);
    expect(problems({ ...base, APPLE_CLIENT_SECRET: 'jwt' }).join('\n')).toMatch(/APPLE_CLIENT_SECRET/);
  });

  it('rejects unknown sign-up modes, bad role names and non-postgres URLs', () => {
    expect(problems({ ...base, SIGNUPS: 'everyone' }).join('\n')).toMatch(/SIGNUPS/);
    expect(problems({ ...base, DATABASE_APP_ROLE: 'app; drop table user' }).join('\n')).toMatch(/DATABASE_APP_ROLE/);
    expect(problems({ ...base, DATABASE_URL: 'mysql://x@y/z' }).join('\n')).toMatch(/DATABASE_URL/);
  });
});
