/* The saver: runs the OpenPixel core in a worker thread (saver-worker.mjs) for the two jobs the server needs it for,
   starting a room from a file (seed) and turning a room back into a file (save). One job at a time; each has a time
   limit, and a worker that runs over (or dies) is replaced, so a hostile document costs at most that much time. */
import { randomInt } from 'node:crypto';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';

export type DocKind = 'sprite' | 'model' | 'canvas';

type Job = { op: 'seed'; file: Uint8Array; clientId: number } | { op: 'save'; state: Uint8Array; clientId: number };
type Answer<J extends Job> = J extends { op: 'seed' } ? { state: Uint8Array; kind: DocKind } : { file: Uint8Array; kind: DocKind };

export class SaverError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SaverError';
  }
}

/** Where the core's package is: CORE_PKG_DIR, else core-pkg/ next to src/ or dist/ (the image has /app/core-pkg). */
export function coreDir(): string {
  const env = process.env.CORE_PKG_DIR;
  if (env) return resolve(env);
  let at = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 4; i++) {
    if (existsSync(join(at, 'core-pkg', 'openpixel_wasm.js'))) return join(at, 'core-pkg');
    at = dirname(at);
  }
  throw new SaverError('the OpenPixel core (core-pkg) was not found: run `npm run build:core` in cloud/');
}

/** Where the worker's script is: next to this file (src/collab) or, bundled, next to dist/cli.mjs. */
function workerFile(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  for (const f of [join(here, 'saver-worker.mjs'), join(here, 'collab', 'saver-worker.mjs')]) if (existsSync(f)) return f;
  throw new SaverError('saver-worker.mjs is missing');
}

/** A Yjs client id for the server's own edits (the seed): random, so two starts never share one. */
export const serverClientId = (): number => randomInt(1, 2 ** 47);

export class Saver {
  private worker: Worker | null = null;
  private ready: Promise<void> | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private next = 1;
  private readonly timeoutMs: number;
  private closed = false;

  constructor(options: { timeoutMs?: number } = {}) {
    this.timeoutMs = options.timeoutMs ?? 20_000;
  }

  seed(file: Uint8Array): Promise<Answer<{ op: 'seed'; file: Uint8Array; clientId: number }>> {
    return this.run({ op: 'seed', file, clientId: serverClientId() });
  }

  save(state: Uint8Array): Promise<Answer<{ op: 'save'; state: Uint8Array; clientId: number }>> {
    return this.run({ op: 'save', state, clientId: serverClientId() });
  }

  async close(): Promise<void> {
    this.closed = true;
    await this.worker?.terminate();
    this.worker = null;
  }

  private run<J extends Job>(job: J): Promise<Answer<J>> {
    const p = this.queue.then(() => this.exec(job));
    this.queue = p.catch(() => undefined);
    return p as Promise<Answer<J>>;
  }

  private start(): Promise<void> {
    if (this.ready) return this.ready;
    const w = new Worker(workerFile(), {
      workerData: { coreDir: coreDir() },
      // The JavaScript heap; the core's own memory is WebAssembly's, bounded by the core's size checks.
      resourceLimits: { maxOldGenerationSizeMb: 512, maxYoungGenerationSizeMb: 64 },
    });
    this.worker = w;
    this.ready = new Promise<void>((resolve, reject) => {
      const onMessage = (m: { ready?: boolean }) => {
        if (m.ready) {
          w.off('message', onMessage);
          w.off('error', reject);
          resolve();
        }
      };
      w.on('message', onMessage);
      w.once('error', reject);
    });
    w.once('exit', () => {
      if (this.worker === w) {
        this.worker = null;
        this.ready = null;
      }
    });
    w.unref();
    return this.ready;
  }

  private async exec(job: Job): Promise<unknown> {
    if (this.closed) throw new SaverError('the saver is closed');
    const starting = this.start();
    this.worker?.ref(); // a job keeps the process up; an idle worker doesn't
    await starting;
    const w = this.worker;
    if (!w) throw new SaverError('the saver stopped');
    const id = this.next++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        cleanup();
        // Over time: this worker is replaced (terminate also frees its WebAssembly memory).
        void w.terminate();
        reject(new SaverError('the document took too long to process'));
      }, this.timeoutMs);
      const onMessage = (m: { id?: number; ok?: boolean; out?: unknown; error?: string }) => {
        if (m.id !== id) return;
        cleanup();
        if (m.ok) resolve(m.out);
        else reject(new SaverError(m.error ?? 'failed'));
      };
      const onExit = () => {
        cleanup();
        reject(new SaverError('the saver stopped'));
      };
      const cleanup = () => {
        clearTimeout(timer);
        w.unref();
        w.off('message', onMessage);
        w.off('exit', onExit);
      };
      w.on('message', onMessage);
      w.once('exit', onExit);
      w.postMessage({ id, job });
    });
  }
}
