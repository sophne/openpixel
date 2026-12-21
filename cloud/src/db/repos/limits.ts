/* Attempt counters in Postgres (they survive restarts and are shared by every instance). One statement per hit, so
   parallel requests can't slip past the limit. */
import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { Db } from '..';

export const limitKey = (scope: string, value: string) => createHash('sha256').update(`${scope}\0${value}`).digest('hex');

/** Counts one attempt; true while the count within the window is at most `max`. */
export async function hit(db: Db, key: string, windowSeconds: number, max: number, now = Date.now()): Promise<boolean> {
  const start = now - windowSeconds * 1000;
  const result = await db.execute<{ count: number }>(sql`
    insert into request_limit (key, count, window_start) values (${key}, 1, ${now})
    on conflict (key) do update set
      count = case when request_limit.window_start < ${start} then 1 else request_limit.count + 1 end,
      window_start = case when request_limit.window_start < ${start} then ${now} else request_limit.window_start end
    returning count`);
  const count = Number(result.rows[0]?.count ?? 0);
  return count <= max;
}
