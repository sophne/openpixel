/* Where file contents live. Postgres keeps everything about a file (its revisions, who may see it, how big it is); a
   storage driver keeps only the bytes, under keys the server makes itself (`docs/<document id>/<sha-256>`), never a
   name or path that came from a request. Nobody reaches storage but this server: the bucket stays private and no
   address of it is ever handed out. */
import type { Config } from '../config';
import { DiskStorage } from './disk';
import { S3Storage } from './s3';

export interface Storage {
  /** Stores bytes under a key (replacing any there: a key is a content hash, so the bytes are the same). */
  put(key: string, bytes: Uint8Array): Promise<void>;
  /** The bytes, or null when there is no such key. */
  get(key: string): Promise<Uint8Array | null>;
  /** Removes a key; a missing key is not an error. */
  delete(key: string): Promise<void>;
  /** Whether storage answers (for /ready). */
  ready(): Promise<boolean>;
}

const KEY = /^docs\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f]{64}$/;

/** The key of one document's content with this SHA-256. Identical saves of one document share it. */
export function objectKey(documentId: string, sha256: string): string {
  const key = `docs/${documentId}/${sha256}`;
  assertKey(key);
  return key;
}

/** Every driver checks keys again, so nothing but a key made by objectKey() reaches a disk path or a bucket URL. */
export function assertKey(key: string): void {
  if (!KEY.test(key)) throw new Error('not a storage key');
}

export function createStorage(config: Config): Storage {
  const s = config.storage;
  return s.kind === 's3' ? new S3Storage(s, config.limits.maxFileBytes) : new DiskStorage(s.dir);
}
