import { sql } from 'drizzle-orm';
import type { Db } from '..';

/** The database answers and this version's tables are there and readable by the app role. */
export async function ready(db: Db): Promise<boolean> {
  try {
    await db.execute(sql`select 1 from server_admin limit 1`);
    await db.execute(sql`select 1 from request_limit limit 1`);
    await db.execute(sql`select 1 from storage_garbage limit 1`);
    return true;
  } catch {
    return false;
  }
}
