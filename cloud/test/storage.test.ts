/* The storage drivers: keys only ever made by the server, the disk driver's files, and S3 request signing (checked
   against AWS's published example) and requests (against a stand-in S3 on localhost). */
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { assertKey, objectKey } from '../src/storage';
import { DiskStorage } from '../src/storage/disk';
import { EMPTY_SHA256, S3Storage, signV4 } from '../src/storage/s3';

const SHA = 'a'.repeat(64);

describe('keys', () => {
  it('only docs/<uuid>/<sha-256> is a key', () => {
    const id = randomUUID();
    expect(objectKey(id, SHA)).toBe(`docs/${id}/${SHA}`);
    for (const bad of ['../etc/passwd', `docs/${id}/../${SHA}`, `docs/${id}/${SHA}/x`, `docs/not-a-uuid/${SHA}`, `docs/${id}/${'A'.repeat(64)}`, `/docs/${id}/${SHA}`, '']) {
      expect(() => assertKey(bad), bad).toThrow();
    }
    expect(() => objectKey('..', SHA)).toThrow();
  });
});

describe('disk', () => {
  const dir = mkdtempSync(join(tmpdir(), 'openpixel-disk-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('puts, gets and deletes, leaving no temporary files', async () => {
    const s = new DiskStorage(dir);
    expect(await s.ready()).toBe(true);
    const key = objectKey(randomUUID(), SHA);
    expect(await s.get(key)).toBeNull();
    await s.put(key, new Uint8Array([1, 2, 3]));
    expect([...(await s.get(key))!]).toEqual([1, 2, 3]);
    await s.put(key, new Uint8Array([1, 2, 3]));
    expect(readdirSync(join(dir, 'docs', key.split('/')[1]!))).toEqual([SHA]);
    await s.delete(key);
    await s.delete(key);
    expect(await s.get(key)).toBeNull();
    await expect(s.get('../../etc/passwd')).rejects.toThrow('not a storage key');
  });
});

describe('s3', () => {
  it('signs the way AWS says (GET Object example, Signature Version 4)', () => {
    // https://docs.aws.amazon.com/AmazonS3/latest/API/sig-v4-header-based-auth.html
    const h = signV4({
      method: 'GET',
      host: 'examplebucket.s3.amazonaws.com',
      path: '/test.txt',
      headers: { range: 'bytes=0-9' },
      payloadHash: EMPTY_SHA256,
      region: 'us-east-1',
      accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
      secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
      now: new Date('2013-05-24T00:00:00Z'),
    });
    expect(h.authorization).toBe(
      'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41',
    );
  });

  it('talks path-style to the bucket and never follows redirects', async () => {
    const seen: { method: string; url: string; auth: string; hash: string }[] = [];
    const objects = new Map<string, Buffer>();
    const read = (req: IncomingMessage) => new Promise<Buffer>((done) => {
      const parts: Buffer[] = [];
      req.on('data', (p: Buffer) => parts.push(p)).on('end', () => done(Buffer.concat(parts)));
    });
    const http = createServer(async (req, res) => {
      seen.push({ method: req.method!, url: req.url!, auth: String(req.headers.authorization), hash: String(req.headers['x-amz-content-sha256']) });
      if (req.url === '/files/redirect') return res.writeHead(301, { location: 'http://elsewhere.example/' }).end();
      if (req.method === 'HEAD') return res.writeHead(200).end();
      if (req.method === 'PUT') objects.set(req.url!, await read(req));
      if (req.method === 'DELETE') objects.delete(req.url!);
      if (req.method === 'GET') {
        const o = objects.get(req.url!);
        return o ? res.writeHead(200, { 'content-length': o.length }).end(o) : res.writeHead(404).end('<Error/>');
      }
      res.writeHead(200).end();
    });
    await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
    const port = (http.address() as { port: number }).port;
    try {
      const s = new S3Storage({ endpoint: `http://127.0.0.1:${port}`, bucket: 'files', region: 'eu-central', accessKeyId: 'id', secretAccessKey: 'secret' }, 1024);
      const key = objectKey(randomUUID(), SHA);
      expect(await s.ready()).toBe(true);
      await s.put(key, new Uint8Array([9, 8, 7]));
      expect([...(await s.get(key))!]).toEqual([9, 8, 7]);
      await s.delete(key);
      expect(await s.get(key)).toBeNull();
      expect(seen.map((r) => `${r.method} ${r.url}`)).toEqual(['HEAD /files', `PUT /files/${key}`, `GET /files/${key}`, `DELETE /files/${key}`, `GET /files/${key}`]);
      for (const r of seen) expect(r.auth).toMatch(/^AWS4-HMAC-SHA256 Credential=id\/\d{8}\/eu-central\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/);
      expect(seen[1]!.hash).not.toBe(EMPTY_SHA256);
    } finally {
      http.close();
    }
  });
});
