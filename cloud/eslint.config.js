// Lint rules that guard the security design, not just style:
// - only src/db/ (the repositories and the migration command) may import the tables or the database driver, so every
//   query goes through a repository that scopes it to the actor (docs/cloud/PLAN.md, Security → Authorization);
// - src/contract/ imports nothing but zod (the desktop app bundles it).
import tseslint from 'typescript-eslint';

const outsideDb = {
  patterns: [
    { group: ['**/db/schema', '**/db/schema/*', '../schema', './schema'], message: 'Only src/db/ may use the tables: go through a repository in src/db/repos.' },
    { group: ['drizzle-orm/*', 'pg'], message: 'Only src/db/ talks to the database: go through a repository in src/db/repos.' },
  ],
};

export default tseslint.config(
  { ignores: ['dist/', 'node_modules/', 'drizzle/', 'public/', 'scratch/', 'core-pkg/'] },
  ...tseslint.configs.recommended,
  {
    files: ['**/*.ts'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      'no-restricted-syntax': ['error', { selector: "CallExpression[callee.property.name='$queryRawUnsafe']", message: 'No raw SQL from strings.' }, { selector: "MemberExpression[property.name='unsafe']", message: 'No raw SQL from strings.' }],
    },
  },
  {
    files: ['src/**/*.ts'],
    ignores: ['src/db/**'],
    rules: { 'no-restricted-imports': ['error', outsideDb] },
  },
  {
    files: ['src/contract/**/*.ts'],
    rules: { 'no-restricted-imports': ['error', { patterns: [{ regex: '^(?!zod$|\\./room$)', message: 'src/contract imports only zod and its own files (the desktop app bundles it).' }] }] },
  },
);
