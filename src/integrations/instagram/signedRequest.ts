import crypto from 'node:crypto';

/**
 * Parses and verifies a Meta `signed_request` (deauthorize and data-deletion
 * callbacks). Returns null when the signature or payload is invalid.
 */
export function parseSignedRequest(signedRequest: unknown, appSecret: string): Record<string, unknown> | null {
  if (typeof signedRequest !== 'string' || !appSecret) return null;
  const [encodedSig, payload] = signedRequest.split('.', 2);
  if (!encodedSig || !payload) return null;

  const expected = crypto.createHmac('sha256', appSecret).update(payload).digest();
  const actual = Buffer.from(encodedSig, 'base64url');
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) return null;

  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Record<string, unknown>;
    if (typeof data.algorithm === 'string' && data.algorithm.toUpperCase() !== 'HMAC-SHA256') return null;
    return data;
  } catch {
    return null;
  }
}

/** Builds a signed_request the way Meta does (used by tests). */
export function buildSignedRequest(data: Record<string, unknown>, appSecret: string): string {
  const payload = Buffer.from(JSON.stringify({ algorithm: 'HMAC-SHA256', ...data })).toString('base64url');
  const sig = crypto.createHmac('sha256', appSecret).update(payload).digest('base64url');
  return `${sig}.${payload}`;
}
