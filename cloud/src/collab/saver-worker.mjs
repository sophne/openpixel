// The saver's worker thread (src/collab/saver.ts starts it): the OpenPixel core (WebAssembly, the same build the app
// uses) turns a file into a room's first state, and a room's state back into a file. It runs apart from the server's
// own thread so a hostile document can't hang accounts and billing: the server gives each job a time limit and
// replaces the worker when one runs over. Plain JavaScript, so it runs as it is under tsx, vitest and in the image.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parentPort, workerData } from 'node:worker_threads';

const dir = workerData.coreDir;
const core = await import(pathToFileURL(join(dir, 'openpixel_wasm.js')).href);
core.initSync({ module: readFileSync(join(dir, 'openpixel_wasm_bg.wasm')) });

/** An engine whose only files are the ones in `files`: no disk, no network. */
function engine(files) {
  return new core.Engine({
    read: (p) => {
      const f = files.get(p);
      if (!f) throw new Error('no such file');
      return f;
    },
    write: (p, d) => {
      files.set(p, new Uint8Array(d));
    },
    exists: (p) => files.has(p),
    createDirAll: () => {},
    homeDir: () => '/',
    now: () => Date.now() / 1000,
  });
}

function kindOf(e) {
  return e.isCanvas ? 'canvas' : e.isSprite ? 'sprite' : 'model';
}

function run(job) {
  const files = new Map();
  const e = engine(files);
  try {
    if (job.op === 'seed') {
      // A file → the room's first state.
      files.set('/doc.openpixel', job.file);
      e.execute('open_model', JSON.stringify({ path: '/doc.openpixel' }), 'home');
      e.share(job.clientId);
      return { state: e.encodeState(), kind: kindOf(e) };
    }
    if (job.op === 'save') {
      // The room's state → a file.
      e.share(job.clientId, job.state);
      e.autosave('/doc.openpixel');
      const file = files.get('/doc.openpixel');
      if (!file) throw new Error('the core wrote no file');
      return { file, kind: kindOf(e) };
    }
    throw new Error(`unknown job ${job.op}`);
  } finally {
    e.free();
  }
}

parentPort.on('message', (msg) => {
  try {
    const out = run(msg.job);
    parentPort.postMessage({ id: msg.id, ok: true, out });
  } catch (err) {
    parentPort.postMessage({ id: msg.id, ok: false, error: err instanceof Error ? err.message : String(err) });
  }
});
parentPort.postMessage({ ready: true });
