/* The server refuses to start on a config it can't trust, and says which setting is wrong without echoing secrets. */
import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../src/config';

const base = {
  PUBLIC_URL: 'https://app.example.com',
  DATABASE_URL: 'postgres://openpixel_app:pw@db:5432/openpixel',
  AUTH_SECRET: 'a-real-looking-secret-0123456789abcdefghijklm',
};
const hosted = { ...base, OPENPIXEL_HOSTED: 'true', NODE_ENV: 'production', STRIPE_SECRET_KEY: 'rk_live_abc123', STRIPE_WEBHOOK_SECRET: 'whsec_abc', SMTP_URL: 'smtp://u:p@mail:587', TRUST_PROXY_HOPS: '1' };

function problems(env: Record<string, string>): string[] {
  try {
    loadConfig(env);
  } catch (e) {
    expect(e).toBeInstanceOf(ConfigError);
    return (e as ConfigError).problems;
  }
  return [];
}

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
    expect(problems({ ...base, STRIPE_SECRET_KEY: 'pk_test_abc', STRIPE_WEBHOOK_SECRET: 'whsec_x' }).join('\n')).toMatch(/STRIPE_SECRET_KEY/);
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
