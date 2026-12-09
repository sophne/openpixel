// `npm run db:generate`: writes a new SQL migration in drizzle/ from the schema (src/db/schema). Migrations only
// add: a release never drops or renames what the previous release still reads (docs/cloud/PLAN.md, "expand-only").
import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'postgresql',
  schema: ['./src/db/schema/auth.ts', './src/db/schema/app.ts'],
  out: './drizzle',
  strict: true,
  verbose: true,
});
