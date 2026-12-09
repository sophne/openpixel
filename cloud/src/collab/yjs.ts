/* Yjs for the relay. When NODE_ENV is "development", Yjs deep-freezes the content it decodes (it reads NODE_ENV
   once, as it loads), and freezing the byte arrays the core keeps in a document throws in Node: on a development
   server every update would fail. So the server loads Yjs here, with that switch hidden for the moment it loads,
   before the relay starts. */
import type * as Yjs from 'yjs';

let loaded: typeof Yjs | null = null;

/** Loads Yjs once (at startup, before the relay is made). */
export async function loadYjs(): Promise<typeof Yjs> {
  if (loaded) return loaded;
  const env = process.env.NODE_ENV;
  if (env === 'development') delete process.env.NODE_ENV;
  try {
    loaded = await import('yjs');
  } finally {
    if (env !== undefined) process.env.NODE_ENV = env;
  }
  return loaded;
}

/** Yjs, once loadYjs() has run. */
export function yjs(): typeof Yjs {
  if (!loaded) throw new Error('Yjs is not loaded: call loadYjs() before making the relay');
  return loaded;
}
