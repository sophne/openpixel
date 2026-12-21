// `npm run auth:schema [-- --check]`: writes src/db/schema/auth.ts from Better Auth's own table list (src/db/auth-tables.ts).
// With --check it only compares and fails when the file is out of date.
import { readFileSync, writeFileSync } from 'node:fs';
import { authOptions } from '../src/auth';
import { renderAuthSchema } from '../src/db/auth-tables';
import { exampleConfig } from '../src/config-example';
import { MemoryMailer } from '../src/mail';

const file = new URL('../src/db/schema/auth.ts', import.meta.url);
const text = renderAuthSchema(authOptions({ config: exampleConfig(), db: null, mailer: new MemoryMailer() }));
if (process.argv.includes('--check')) {
  if (readFileSync(file, 'utf8') !== text) {
    console.error('src/db/schema/auth.ts is out of date: run `npm run auth:schema`, then `npm run db:generate`.');
    process.exit(1);
  }
} else {
  writeFileSync(file, text);
}
