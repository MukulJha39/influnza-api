import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { Router, type Request } from 'express';
import { LocalStorage, contentDisposition, getFileStorage } from '../../integrations/storage';
import { AppError } from '../../utils/AppError';

/**
 * /api/v1/uploads/local/{key}: stands in for S3 presigned URLs when
 * STORAGE_PROVIDER=local (development). The signed query is the only
 * permission, exactly like a presigned URL.
 */
const router = Router();

function localStorage(): LocalStorage {
  const storage = getFileStorage();
  if (!(storage instanceof LocalStorage)) throw new AppError(404, 'NOT_FOUND', 'Not found');
  return storage;
}

function checkSignature(req: Request, op: 'put' | 'get', storage: LocalStorage, params: string[]): string {
  const key = ([] as string[]).concat(req.params.key as unknown as string[]).join('/');
  const q = req.query as Record<string, string | undefined>;
  const expires = Number(q.expires);
  if (q.op !== op || !Number.isFinite(expires) || expires < Date.now() / 1000) throw new AppError(403, 'LINK_EXPIRED', 'This link has expired');
  const extra = new URLSearchParams(params.map((p) => [p, q[p] ?? ''])).toString();
  const expected = Buffer.from(storage.signature(op, key, expires, extra));
  const given = Buffer.from(String(q.sig ?? ''));
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) throw new AppError(403, 'INVALID_SIGNATURE', 'Invalid link');
  return key;
}

router.put('/local/*key', async (req, res) => {
  const storage = localStorage();
  const key = checkSignature(req, 'put', storage, ['type', 'size']);
  const q = req.query as Record<string, string>;
  if ((req.get('content-type') ?? '').split(';')[0]!.trim() !== q.type) throw new AppError(400, 'CONTENT_TYPE_MISMATCH', 'The file type does not match the upload');
  const expected = Number(q.size);
  const target = storage.pathFor(key);
  await fs.promises.mkdir(path.dirname(target), { recursive: true });
  const temp = `${target}.${crypto.randomUUID()}.part`;
  let received = 0;
  const limit = new Transform({
    transform(chunk: Buffer, _enc, done) {
      received += chunk.length;
      done(received > expected ? new AppError(400, 'SIZE_MISMATCH', 'The file is larger than declared') : null, chunk);
    },
  });
  try {
    await pipeline(req, limit, fs.createWriteStream(temp));
    if (received !== expected) throw new AppError(400, 'SIZE_MISMATCH', 'The file size does not match the upload');
    await fs.promises.rename(temp, target);
  } catch (error) {
    await fs.promises.rm(temp, { force: true });
    throw error;
  }
  res.status(200).end();
});

router.get('/local/*key', async (req, res) => {
  const storage = localStorage();
  const key = checkSignature(req, 'get', storage, ['name', 'type', 'inline']);
  const q = req.query as Record<string, string>;
  const file = storage.pathFor(key);
  if (!(await storage.head(key))) throw new AppError(404, 'NOT_FOUND', 'File not found');
  // The website shows drafts in <video>/<img>, which helmet's default same-origin policy would block
  res.set('Cross-Origin-Resource-Policy', 'cross-origin');
  res.set('Content-Disposition', contentDisposition(q.name || 'file', q.inline === '1'));
  res.set('Cache-Control', 'private, max-age=300');
  res.type(q.type || 'application/octet-stream');
  res.sendFile(file);
});

export default router;
