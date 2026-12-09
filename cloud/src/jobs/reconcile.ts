/* The nightly plan check (billing on): every team's plan made what Stripe says now, in case a webhook was lost.
   One server at a time (an advisory lock); a plan that ended closes its live rooms. */
import { sql } from 'drizzle-orm';
import type { Billing } from '../billing';
import type { Db } from '../db';
import type { Logger } from '../log';

const LOCK_RECONCILE = 0x6f70_0004;

export interface ReconcileOptions {
  db: Db;
  billing: Billing;
  log: Logger;
  /** Called when a team's plan ended, so its live rooms close. */
  ended: () => void;
  everyHours?: number;
}

export async function runReconcile({ db, billing, log, ended }: ReconcileOptions): Promise<{ checked: number; ended: string[] } | null> {
  return db.transaction(async (tx) => {
    const r = await tx.execute<{ got: boolean }>(sql`select pg_try_advisory_xact_lock(${LOCK_RECONCILE}, 0) as got`);
    if (!r.rows[0]?.got) return null;
    const report = await billing.reconcile();
    if (report.ended.length) ended();
    log.info('plans checked with Stripe', { checked: report.checked, ended: report.ended.length });
    return report;
  });
}

/** Starts the worker; the returned function stops it. */
export function startReconcile(options: ReconcileOptions): () => void {
  const every = (options.everyHours ?? 24) * 3_600_000;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout>;
  const tick = async () => {
    try {
      await runReconcile(options);
    } catch (error) {
      options.log.error('plan check failed', { error });
    }
    if (!stopped) timer = setTimeout(() => void tick(), every);
  };
  timer = setTimeout(() => void tick(), 5 * 60_000);
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
