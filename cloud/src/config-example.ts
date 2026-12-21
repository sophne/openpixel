import { loadConfig, type Config } from './config';

/** A valid configuration for tools and tests that need one but never serve anyone (schema generation). */
export function exampleConfig(overrides: Record<string, string> = {}): Config {
  return loadConfig({
    NODE_ENV: 'test',
    PUBLIC_URL: 'http://localhost:8080',
    DATABASE_URL: 'postgres://openpixel_app:unused@localhost:5432/openpixel',
    AUTH_SECRET: 'example-only-0123456789abcdefghijklmnopqrstuvwxyz',
    ...overrides,
  });
}
