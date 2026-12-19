import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import env from '../../config/env';
import { presignS3 } from './s3Presign';

export interface StoredObject {
  sizeBytes: number;
  contentType?: string;
}

export interface UploadTarget {
  url: string;
  method: 'PUT';
  /** Headers the browser must send with the upload, exactly as given */
  headers: Record<string, string>;
  expiresAt: Date;
}

/**
 * Private file storage for draft uploads. Browsers upload and download
 * directly with short-lived signed URLs; the API never streams S3 files.
 */
export interface FileStorage {
  readonly provider: 's3' | 'local';
  uploadTarget(key: string, contentType: string, sizeBytes: number, expiresSeconds: number): UploadTarget;
  /** A short-lived link; inline lets the browser play or show it instead of downloading */
  downloadUrl(key: string, fileName: string, contentType: string, expiresSeconds: number, inline: boolean): string;
  head(key: string): Promise<StoredObject | null>;
  delete(key: string): Promise<void>;
}

/** Content-Disposition with a safe ASCII fallback and the real (UTF-8) name. */
export function contentDisposition(fileName: string, inline: boolean): string {
  const ascii = fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `${inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}

export class S3Storage implements FileStorage {
  readonly provider = 's3' as const;
  private readonly endpoint: string;

  constructor(
    private readonly config = {
      bucket: env.s3Bucket,
      region: env.s3Region,
      accessKeyId: env.s3AccessKeyId,
      secretAccessKey: env.s3SecretAccessKey,
      endpoint: env.s3Endpoint,
    },
  ) {
    // Custom endpoints (S3-compatible stores) use path-style URLs
    this.endpoint = config.endpoint
      ? `${config.endpoint.replace(/\/$/, '')}/${config.bucket}`
      : `https://${config.bucket}.s3.${config.region}.amazonaws.com`;
  }

  private sign(method: 'GET' | 'PUT' | 'HEAD' | 'DELETE', key: string, expiresSeconds: number, extra: { headers?: Record<string, string>; query?: Record<string, string> } = {}) {
    return presignS3(this.config, { method, endpoint: this.endpoint, key, expiresSeconds, signedHeaders: extra.headers, query: extra.query });
  }

  uploadTarget(key: string, contentType: string, sizeBytes: number, expiresSeconds: number): UploadTarget {
    // Signing the type and length makes S3 reject any other file
    const headers = { 'content-type': contentType, 'content-length': String(sizeBytes) };
    return {
      url: this.sign('PUT', key, expiresSeconds, { headers }),
      method: 'PUT',
      headers: { 'Content-Type': contentType },
      expiresAt: new Date(Date.now() + expiresSeconds * 1000),
    };
  }

  downloadUrl(key: string, fileName: string, contentType: string, expiresSeconds: number, inline: boolean): string {
    return this.sign('GET', key, expiresSeconds, {
      query: { 'response-content-disposition': contentDisposition(fileName, inline), 'response-content-type': contentType },
    });
  }

  async head(key: string): Promise<StoredObject | null> {
    const res = await fetch(this.sign('HEAD', key, 60), { method: 'HEAD', signal: AbortSignal.timeout(10_000) });
    if (res.status === 404 || res.status === 403) return null;
    if (!res.ok) throw new Error(`S3 HEAD failed with ${res.status}`);
    return { sizeBytes: Number(res.headers.get('content-length') ?? 0), contentType: res.headers.get('content-type') ?? undefined };
  }

  async delete(key: string): Promise<void> {
    const res = await fetch(this.sign('DELETE', key, 60), { method: 'DELETE', signal: AbortSignal.timeout(10_000) });
    if (!res.ok && res.status !== 404) throw new Error(`S3 DELETE failed with ${res.status}`);
  }
}

/**
 * Development storage: files under LOCAL_UPLOAD_DIR, uploaded and downloaded
 * through the API (/api/v1/uploads/local/...) with HMAC-signed URLs that
 * behave like S3 presigned URLs. Refused in production by env.ts.
 */
export class LocalStorage implements FileStorage {
  readonly provider = 'local' as const;
  readonly root = path.resolve(env.localUploadDir);
  private readonly secret = crypto.createHash('sha256').update(`${env.jwtAccessSecret}:local-uploads`).digest();

  signature(op: 'put' | 'get', key: string, expires: number, extra: string): string {
    return crypto.createHmac('sha256', this.secret).update(`${op}\n${key}\n${expires}\n${extra}`).digest('base64url');
  }

  pathFor(key: string): string {
    const full = path.resolve(this.root, key);
    if (!full.startsWith(this.root + path.sep)) throw new Error('Invalid key');
    return full;
  }

  private url(op: 'put' | 'get', key: string, expiresSeconds: number, params: Record<string, string>): string {
    const expires = Math.floor(Date.now() / 1000) + expiresSeconds;
    const extra = new URLSearchParams(params).toString();
    const sig = this.signature(op, key, expires, extra);
    const query = new URLSearchParams({ ...params, op, expires: String(expires), sig });
    return `${env.apiBaseUrl}/uploads/local/${key.split('/').map(encodeURIComponent).join('/')}?${query}`;
  }

  uploadTarget(key: string, contentType: string, sizeBytes: number, expiresSeconds: number): UploadTarget {
    return {
      url: this.url('put', key, expiresSeconds, { type: contentType, size: String(sizeBytes) }),
      method: 'PUT',
      headers: { 'Content-Type': contentType },
      expiresAt: new Date(Date.now() + expiresSeconds * 1000),
    };
  }

  downloadUrl(key: string, fileName: string, contentType: string, expiresSeconds: number, inline: boolean): string {
    return this.url('get', key, expiresSeconds, { name: fileName, type: contentType, inline: inline ? '1' : '0' });
  }

  async head(key: string): Promise<StoredObject | null> {
    try {
      const stat = await fs.promises.stat(this.pathFor(key));
      return { sizeBytes: stat.size };
    } catch {
      return null;
    }
  }

  async delete(key: string): Promise<void> {
    await fs.promises.rm(this.pathFor(key), { force: true });
  }
}

let storage: FileStorage = env.storageProvider === 's3' ? new S3Storage() : new LocalStorage();

export function getFileStorage(): FileStorage {
  return storage;
}

/** Replace the storage (tests). */
export function setFileStorage(next: FileStorage): void {
  storage = next;
}
