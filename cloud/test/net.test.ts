import { describe, expect, it } from 'vitest';
import { sameOriginTarget } from '../src/app';
import { clientIp } from '../src/net';
import { redact } from '../src/log';

describe('client address', () => {
  it('without trusted proxies, the connection is the client and X-Forwarded-For is ignored', () => {
    expect(clientIp('10.0.0.5', '1.2.3.4', 0)).toBe('10.0.0.5');
    expect(clientIp('::ffff:10.0.0.5', null, 0)).toBe('10.0.0.5');
  });
  it('with N proxies, the N-th address from the right is the client; whatever the client wrote to the left is ignored', () => {
    expect(clientIp('172.16.0.2', '6.6.6.6, 9.9.9.9', 1)).toBe('9.9.9.9');
    expect(clientIp('172.16.0.2', '6.6.6.6, 9.9.9.9, 172.16.0.9', 2)).toBe('9.9.9.9');
  });
  it('falls back to the connection when the header is short or not an address', () => {
    expect(clientIp('172.16.0.2', null, 1)).toBe('172.16.0.2');
    expect(clientIp('172.16.0.2', 'not-an-ip', 1)).toBe('172.16.0.2');
  });
});

describe('redirect targets', () => {
  it('only paths on this server and its own origin', () => {
    const o = 'https://app.example.com';
    expect(sameOriginTarget('/done', o)).toBe(true);
    expect(sameOriginTarget('https://app.example.com/x', o)).toBe(true);
    for (const bad of ['//evil.example', '/\\evil.example', 'https://evil.example', 'https://app.example.com.evil.example/', 'javascript:alert(1)', 'http://app.example.com/']) {
      expect(sameOriginTarget(bad, o), bad).toBe(false);
    }
  });
});

describe('logs', () => {
  it('redact credentials by key and inside text', () => {
    const out = redact({ authorization: 'Bearer abc', cookie: 'a=b', nested: { refreshToken: 'x', ok: 'fine' }, msg: 'sent Bearer abc.def to postgres://u:pw@db/x' }) as Record<string, any>;
    expect(out.authorization).toBe('[redacted]');
    expect(out.cookie).toBe('[redacted]');
    expect(out.nested.refreshToken).toBe('[redacted]');
    expect(out.nested.ok).toBe('fine');
    expect(out.msg).not.toContain('abc.def');
    expect(out.msg).not.toContain('pw@');
  });
});
