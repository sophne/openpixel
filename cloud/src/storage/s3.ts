/* STORAGE=s3: any S3-compatible bucket (Hetzner Object Storage, MinIO, AWS), path-style, signed with AWS Signature
   Version 4. Written out here instead of pulling in an SDK: four requests (PUT, GET, DELETE, HEAD of the bucket) and
   one signing function with a test against AWS's published example. Requests never follow redirects and give up
   after a while, so a misbehaving endpoint can't hang uploads. */
import { createHash, createHmac } from 'node:crypto';
import { assertKey, type Storage } from '.';

export interface S3Settings {
  endpoint: string;
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
}

const sha256hex = (data: Uint8Array | string) => createHash('sha256').update(data).digest('hex');
const hmac = (key: Buffer | string, data: string) => createHmac('sha256', key).update(data).digest();
export const EMPTY_SHA256 = sha256hex('');

/** RFC 3986 encoding as SigV4 wants it (encodeURIComponent leaves !'()* alone). */
const encode = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

export interface SignInput {
  method: string;
  host: string;
  /** The path as sent, each segment already encoded. */
  path: string;
  query?: Record<string, string>;
  /** Headers to sign besides host, x-amz-date and x-amz-content-sha256 (lowercase names). */
  headers?: Record<string, string>;
  payloadHash: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  now: Date;
}

/** The headers that make a request signed (Authorization, x-amz-date, x-amz-content-sha256). */
export function signV4(input: SignInput): Record<string, string> {
  const amzDate = input.now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const day = amzDate.slice(0, 8);
  const headers: Record<string, string> = {
    ...Object.fromEntries(Object.entries(input.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v.trim()])),
    host: input.host,
    'x-amz-content-sha256': input.payloadHash,
    'x-amz-date': amzDate,
  };
  const names = Object.keys(headers).sort();
  const query = Object.entries(input.query ?? {})
    .map(([k, v]) => [encode(k), encode(v)] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');
  const canonical = [input.method, input.path, query, names.map((n) => `${n}:${headers[n]}\n`).join(''), names.join(';'), input.payloadHash].join('\n');
  const scope = `${day}/${input.region}/s3/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256hex(canonical)].join('\n');
  const key = hmac(hmac(hmac(hmac(`AWS4${input.secretAccessKey}`, day), input.region), 's3'), 'aws4_request');
  const signature = createHmac('sha256', key).update(toSign).digest('hex');
  return {
    authorization: `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}`,
    'x-amz-date': amzDate,
    'x-amz-content-sha256': input.payloadHash,
  };
}

export class S3Storage implements Storage {
  private readonly s: S3Settings;
  private readonly host: string;
  private readonly maxBytes: number;
  constructor(settings: S3Settings, maxFileBytes: number) {
    this.s = settings;
    this.host = new URL(settings.endpoint).host;
    this.maxBytes = maxFileBytes;
  }

  private async send(method: 'GET' | 'PUT' | 'DELETE' | 'HEAD', key: string | null, body?: Uint8Array): Promise<Response> {
    if (key !== null) assertKey(key);
    const path = `/${encode(this.s.bucket)}${key === null ? '' : `/${key.split('/').map(encode).join('/')}`}`;
    const payloadHash = body ? sha256hex(body) : EMPTY_SHA256;
    const signed = signV4({ method, host: this.host, path, payloadHash, region: this.s.region, accessKeyId: this.s.accessKeyId, secretAccessKey: this.s.secretAccessKey, now: new Date() });
    const headers: Record<string, string> = { ...signed };
    if (body) headers['content-type'] = 'application/octet-stream';
    return fetch(`${this.s.endpoint}${path}`, { method, headers, body, redirect: 'error', signal: AbortSignal.timeout(60_000) });
  }

  async put(key: string, bytes: Uint8Array): Promise<void> {
    const res = await this.send('PUT', key, bytes);
    await res.arrayBuffer().catch(() => undefined);
    if (!res.ok) throw new Error(`storage refused the upload (${res.status})`);
  }

  async get(key: string): Promise<Uint8Array | null> {
    const res = await this.send('GET', key);
    if (res.status === 404) {
      await res.arrayBuffer().catch(() => undefined);
      return null;
    }
    if (!res.ok) throw new Error(`storage could not read a file (${res.status})`);
    const length = Number(res.headers.get('content-length') ?? '0');
    if (length > this.maxBytes * 2) throw new Error('storage sent more than a file can hold');
    return new Uint8Array(await res.arrayBuffer());
  }

  async delete(key: string): Promise<void> {
    const res = await this.send('DELETE', key);
    await res.arrayBuffer().catch(() => undefined);
    if (!res.ok && res.status !== 404) throw new Error(`storage could not delete a file (${res.status})`);
  }

  async ready(): Promise<boolean> {
    try {
      const res = await this.send('HEAD', null);
      return res.ok;
    } catch {
      return false;
    }
  }
}
