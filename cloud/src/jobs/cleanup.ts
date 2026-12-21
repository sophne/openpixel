/* The cleanup worker, in the server process. Every few minutes one instance (an advisory lock: two containers never
   run it together) deletes documents that have been in the trash longer than TRASH_DAYS, then deletes stored objects
   nobody refers to any more. Each object is checked and deleted under its document's lock, the same lock a save
   holds while it stores bytes, so an object a save is about to use is never deleted. A failed delete stays queued
   and is tried again next time. This file is the only caller of the maintenance functions that reach across spaces
   (app_purge_expired_trash, app_storage_key_in_use). */
import * as documents from '../db/repos/documents';
import type { Db } from '../db';
import type { Logger } from '../log';
import type { Storage } from '../storage';

const BATCH = 200;

export interface CleanupOptions {
  db: Db;
  storage: Storage;
  log: Logger;
  trashDays: number;
  /** Minutes between runs. */
  everyMinutes?: number;
}

export interface CleanupReport {
  ran: boolean;
  purged: number;
  deleted: number;
  failed: number;
}

/** One run. `ran` is false when another instance holds the lock. */
export async function runCleanup({ db, storage, log, trashDays }: CleanupOptions): Promise<CleanupReport> {
  const report: CleanupReport = { ran: false, purged: 0, deleted: 0, failed: 0 };
  report.ran = await documents.withCleanupLock(db, async () => {
    for (;;) {
      const n = await documents.purgeExpiredTrash(db, trashDays, BATCH);
      report.purged += n;
      if (n < BATCH) break;
    }
    const seen = new Set<string>();
    for (;;) {
      const items = (await documents.garbage(db, BATCH)).filter((i) => !seen.has(i.key));
      if (items.length === 0) break;
      for (const item of items) {
        seen.add(item.key);
        try {
          if ((await documents.collect(db, item, () => storage.delete(item.key))) === 'deleted') report.deleted += 1;
        } catch (error) {
          report.failed += 1;
          log.warn('could not delete a stored file; it stays queued', { error });
        }
      }
    }
  });
  if (report.purged || report.deleted || report.failed) log.info('cleanup', { ...report });
  return report;
}

/** Starts the worker; the returned function stops it. */
export function startCleanup(options: CleanupOptions): () => void {
  const every = (options.everyMinutes ?? 10) * 60_000;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout>;
  const tick = async () => {
    try {
      await runCleanup(options);
    } catch (error) {
      options.log.error('cleanup failed', { error });
    }
    if (!stopped) timer = setTimeout(() => void tick(), every);
  };
  timer = setTimeout(() => void tick(), 30_000);
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
