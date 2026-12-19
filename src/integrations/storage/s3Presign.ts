import crypto from 'node:crypto';

/**
 * AWS Signature Version 4, query-string ("presigned URL") form, for S3.
 * https://docs.aws.amazon.com/AmazonS3/latest/API/sigv4-query-string-auth.html
 * Kept dependency-free on purpose; covered by the AWS documentation example in storage.test.ts.
 */

export interface S3Credentials {
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
}

export interface PresignInput {
  method: 'GET' | 'PUT' | 'HEAD' | 'DELETE';
  /** e.g. https://bucket.s3.ap-south-1.amazonaws.com */
  endpoint: string;
  /** Object key without a leading slash */
  key: string;
  expiresSeconds: number;
  /** Extra headers the client must send exactly (lower-case names), e.g. content-type */
  signedHeaders?: Record<string, string>;
  /** Extra query parameters, e.g. response-content-disposition */
  query?: Record<string, string>;
  now?: Date;
}

/** RFC 3986 encoding as AWS requires (encodeURIComponent leaves !'()* alone). */
export function awsEncode(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

const sha256Hex = (value: string) => crypto.createHash('sha256').update(value, 'utf8').digest('hex');
const hmac = (key: Buffer | string, value: string) => crypto.createHmac('sha256', key).update(value, 'utf8').digest();

export function presignS3(credentials: S3Credentials, input: PresignInput): string {
  const now = input.now ?? new Date();
  const amzDate = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, ''); // 20130524T000000Z
  const date = amzDate.slice(0, 8);
  const scope = `${date}/${credentials.region}/s3/aws4_request`;
  const url = new URL(input.endpoint);
  const basePath = url.pathname.replace(/\/$/, '');
  const canonicalUri = `${basePath}/${input.key.split('/').map(awsEncode).join('/')}`;

  const headers: Record<string, string> = { host: url.host, ...(input.signedHeaders ?? {}) };
  const headerNames = Object.keys(headers).map((h) => h.toLowerCase()).sort();
  const lowered = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  const signedHeaders = headerNames.join(';');

  const query: Record<string, string> = {
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${credentials.accessKeyId}/${scope}`,
    'X-Amz-Date': amzDate,
    'X-Amz-Expires': String(input.expiresSeconds),
    'X-Amz-SignedHeaders': signedHeaders,
    ...(input.query ?? {}),
  };
  const canonicalQuery = Object.keys(query)
    .sort()
    .map((k) => `${awsEncode(k)}=${awsEncode(query[k]!)}`)
    .join('&');
  const canonicalHeaders = headerNames.map((h) => `${h}:${String(lowered[h]).trim()}\n`).join('');

  const canonicalRequest = [input.method, canonicalUri, canonicalQuery, canonicalHeaders, signedHeaders, 'UNSIGNED-PAYLOAD'].join('\n');
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonicalRequest)].join('\n');
  const signingKey = hmac(hmac(hmac(hmac(`AWS4${credentials.secretAccessKey}`, date), credentials.region), 's3'), 'aws4_request');
  const signature = crypto.createHmac('sha256', signingKey).update(stringToSign, 'utf8').digest('hex');

  return `${url.origin}${canonicalUri}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}
