/* The database as the server sees it: the generated auth schema matches what Better Auth needs, and the app role can
   read and write data but never change tables or read the migrations' bookkeeping. */
import { execFileSync } from 'node:child_process';
import pg from 'pg';
import { describe, expect, inject, it } from 'vitest';

describe('schema', () => {
  it('src/db/schema/auth.ts is what Better Auth needs (npm run auth:schema)', () => {
    execFileSync(process.execPath, ['--import', 'tsx', 'scripts/auth-schema.ts', '--check'], { stdio: 'pipe' });
  });
});

describe('database roles', () => {
  const asApp = async <T>(f: (c: pg.Client) => Promise<T>) => {
    const c = new pg.Client({ connectionString: inject('databaseUrl') });
    await c.connect();
    try {
      return await f(c);
    } finally {
      await c.end();
    }
  };

  it('the app role reads and writes data', async () => {
    await asApp(async (c) => {
      await c.query("insert into request_limit (key, count, window_start) values ('role-test', 1, 0) on conflict do nothing");
      expect((await c.query("select count(*)::int as n from request_limit where key = 'role-test'")).rows[0].n).toBe(1);
      await c.query("delete from request_limit where key = 'role-test'");
    });
  });

  it('the app role cannot create, alter or drop tables', async () => {
    await asApp(async (c) => {
      await expect(c.query('create table evil (id int)')).rejects.toThrow(/permission denied/);
      await expect(c.query('alter table "user" add column evil text')).rejects.toThrow(/must be owner/);
      await expect(c.query('drop table request_limit')).rejects.toThrow(/must be owner/);
      await expect(c.query('truncate request_limit')).rejects.toThrow(/permission denied/);
    });
  });

  it('the app role cannot see the migrations table', async () => {
    await asApp(async (c) => {
      await expect(c.query('select * from drizzle.__drizzle_migrations')).rejects.toThrow(/permission denied/);
    });
  });

  it('with no actor set, the RLS helpers match nobody', async () => {
    await asApp(async (c) => {
      const r = await c.query("select app_actor_id() as a, app_link_id() as l, app_is_member('00000000-0000-0000-0000-000000000000') as m");
      expect(r.rows[0]).toEqual({ a: null, l: null, m: false });
      await c.query('begin');
      await c.query("select set_config('app.actor_id', '11111111-1111-1111-1111-111111111111', true)");
      expect((await c.query('select app_actor_id() as a')).rows[0].a).toBe('11111111-1111-1111-1111-111111111111');
      await c.query('commit');
      expect((await c.query('select app_actor_id() as a')).rows[0].a).toBeNull();
    });
  });

  it('team roles are limited to admin, editor and viewer, and one membership per person', async () => {
    const owner = new pg.Client({ connectionString: inject('ownerUrl') });
    await owner.connect();
    try {
      const u = (await owner.query("insert into \"user\" (name, email, email_verified) values ('R', 'role-check-' || gen_random_uuid() || '@example.com', true) returning id")).rows[0].id;
      const t = (await owner.query("insert into organization (name, slug, created_at) values ('T', 'role-check-' || gen_random_uuid(), now()) returning id")).rows[0].id;
      await expect(owner.query("insert into member (organization_id, user_id, role, created_at) values ($1, $2, 'owner', now())", [t, u])).rejects.toThrow(/member_role_check/);
      await owner.query("insert into member (organization_id, user_id, role, created_at) values ($1, $2, 'viewer', now())", [t, u]);
      await expect(owner.query("insert into member (organization_id, user_id, role, created_at) values ($1, $2, 'editor', now())", [t, u])).rejects.toThrow(/member_organization_user_unique/);
    } finally {
      await owner.end();
    }
  });
});
