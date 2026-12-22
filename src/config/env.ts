import dotenv from 'dotenv';

dotenv.config({ quiet: true });

export type NodeEnv = 'development' | 'test' | 'production';

const nodeEnv = (process.env.NODE_ENV as NodeEnv) || 'development';
const isProduction = nodeEnv === 'production';

function bool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(value.toLowerCase());
}

function int(value: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/**
 * Secrets must be set explicitly in production. In development and tests a
 * clearly-labelled fallback is used so the app starts on a clean machine.
 */
function secret(name: string): string {
  const value = process.env[name];
  if (value && value.length >= 32) return value;
  if (isProduction) {
    throw new Error(`${name} must be set to at least 32 characters in production`);
  }
  if (value && nodeEnv === 'development') {
    console.warn(`[env] ${name} is shorter than 32 characters; use a long random value outside local development.`);
  }
  return value || `insecure-${nodeEnv}-only-${name.toLowerCase()}-change-me`;
}

const otpProvider = process.env.OTP_PROVIDER || 'console';
if (isProduction && otpProvider === 'console') {
  throw new Error('OTP_PROVIDER=console is not allowed in production; configure an SMS/email provider');
}

/**
 * One fixed code for every login and sign-up during local development, so no
 * one has to look for the printed code. Refused in production, ignored in tests.
 */
const otpDevStaticCode = (process.env.OTP_DEV_STATIC_CODE || '').trim();
if (otpDevStaticCode && isProduction) {
  throw new Error('OTP_DEV_STATIC_CODE is not allowed in production; remove it');
}
if (otpDevStaticCode && !/^\d{6}$/.test(otpDevStaticCode)) {
  throw new Error('OTP_DEV_STATIC_CODE must be exactly 6 digits, e.g. 111111');
}

const instagramProvider = (process.env.INSTAGRAM_PROVIDER || (process.env.META_APP_ID ? 'meta' : 'mock')) as
  | 'meta'
  | 'mock';
if (isProduction && instagramProvider !== 'meta') {
  throw new Error('INSTAGRAM_PROVIDER=mock is not allowed in production');
}
if (instagramProvider === 'meta' && (!process.env.META_APP_ID || !process.env.META_APP_SECRET)) {
  throw new Error('META_APP_ID and META_APP_SECRET are required when INSTAGRAM_PROVIDER=meta');
}

// Tests replace the gateway themselves, so a developer's local Razorpay settings never affect them
const paymentProvider = (
  nodeEnv === 'test' ? 'mock' : process.env.PAYMENT_PROVIDER || (process.env.RAZORPAY_KEY_ID ? 'razorpay' : 'mock')
) as 'razorpay' | 'mock';
if (isProduction && paymentProvider !== 'razorpay') {
  throw new Error('PAYMENT_PROVIDER=mock is not allowed in production');
}
if (
  paymentProvider === 'razorpay' &&
  (!process.env.RAZORPAY_KEY_ID || !process.env.RAZORPAY_KEY_SECRET || !process.env.RAZORPAY_WEBHOOK_SECRET)
) {
  throw new Error('RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET and RAZORPAY_WEBHOOK_SECRET are required when PAYMENT_PROVIDER=razorpay');
}

// Order notifications by email and SMS. console prints them (development); none sends only in-app notifications.
const messagingProvider = (process.env.MESSAGING_PROVIDER || 'console') as 'console' | 'none';
if (!['console', 'none'].includes(messagingProvider)) {
  throw new Error('MESSAGING_PROVIDER must be console or none (real email/SMS providers are not configured yet)');
}
if (isProduction && messagingProvider === 'console') {
  throw new Error('MESSAGING_PROVIDER=console is not allowed in production; use none until an email/SMS provider is configured');
}

// Draft uploads: s3 = AWS S3 (or an S3-compatible store); local = files on this machine, development only
const storageProvider = (nodeEnv === 'test' ? 'local' : process.env.STORAGE_PROVIDER || (process.env.S3_BUCKET ? 's3' : 'local')) as 's3' | 'local';
if (isProduction && storageProvider !== 's3') {
  throw new Error('STORAGE_PROVIDER=local is not allowed in production; configure S3');
}
if (storageProvider === 's3' && (!process.env.S3_BUCKET || !process.env.S3_REGION || !process.env.S3_ACCESS_KEY_ID || !process.env.S3_SECRET_ACCESS_KEY)) {
  throw new Error('S3_BUCKET, S3_REGION, S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY are required when STORAGE_PROVIDER=s3');
}

const env = {
  nodeEnv,
  isProduction,
  port: int(process.env.PORT, 4000),
  mongoUri: process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/influenzaa',
  redisUrl: process.env.REDIS_URL || 'redis://127.0.0.1:6379',
  websiteUrl: process.env.WEBSITE_URL || 'http://localhost:3000',
  adminUrl: process.env.ADMIN_URL || 'http://localhost:5173',
  /** Number of proxy hops to trust (1 behind the AWS ALB). */
  trustProxy: int(process.env.TRUST_PROXY, isProduction ? 1 : 0),

  jwtAccessSecret: secret('JWT_ACCESS_SECRET'),
  jwtRefreshSecret: secret('JWT_REFRESH_SECRET'),
  otpSecret: secret('OTP_SECRET'),
  accessTokenTtlSeconds: int(process.env.ACCESS_TOKEN_TTL_SECONDS, 15 * 60),
  refreshTokenTtlDays: int(process.env.REFRESH_TOKEN_TTL_DAYS, 30),
  adminRefreshTokenTtlHours: int(process.env.ADMIN_REFRESH_TOKEN_TTL_HOURS, 12),

  cookieSecure: bool(process.env.COOKIE_SECURE, isProduction),
  cookieDomain: process.env.COOKIE_DOMAIN || undefined,

  otpProvider,
  otpTtlSeconds: int(process.env.OTP_TTL_SECONDS, 5 * 60),
  otpMaxAttempts: int(process.env.OTP_MAX_ATTEMPTS, 5),
  otpResendSeconds: int(process.env.OTP_RESEND_SECONDS, 60),
  otpMaxSendsPerHour: int(process.env.OTP_MAX_SENDS_PER_HOUR, 5),
  /** Return the OTP in API responses. Never enabled in production. */
  otpDevEcho: !isProduction && bool(process.env.OTP_DEV_ECHO, true),
  /** Fixed code used instead of a random one. Development only. */
  otpDevStaticCode: nodeEnv === 'development' && otpDevStaticCode ? otpDevStaticCode : undefined,

  /** API base URL as seen from the browser (used to build the OAuth callback). */
  apiBaseUrl: process.env.API_BASE_URL || `http://localhost:${int(process.env.PORT, 4000)}/api/v1`,

  // --- Instagram (Instagram API with Instagram Login) ---
  /** meta = real Meta OAuth; mock = local fake account, development only */
  instagramProvider,
  metaAppId: process.env.META_APP_ID || '',
  metaAppSecret: process.env.META_APP_SECRET || '',
  metaGraphVersion: process.env.META_GRAPH_VERSION || 'v25.0',
  metaRedirectUri:
    process.env.META_REDIRECT_URI ||
    `${process.env.API_BASE_URL || `http://localhost:${int(process.env.PORT, 4000)}/api/v1`}/instagram/callback`,
  /** AES-256-GCM key material for Instagram tokens (any long random string). */
  tokenEncryptionKey: secret('TOKEN_ENCRYPTION_KEY'),
  /** Refresh long-lived tokens this many days before they expire. */
  instagramRefreshWindowDays: int(process.env.INSTAGRAM_REFRESH_WINDOW_DAYS, 15),
  /** Re-sync profile and media this often (hours). */
  instagramSyncIntervalHours: int(process.env.INSTAGRAM_SYNC_INTERVAL_HOURS, 24),

  // --- Payments (Razorpay) ---
  /** razorpay = real Razorpay (test or live keys); mock = local fake gateway, development only */
  paymentProvider,
  razorpayKeyId: process.env.RAZORPAY_KEY_ID || '',
  razorpayKeySecret: process.env.RAZORPAY_KEY_SECRET || '',
  razorpayWebhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET || '',
  razorpayApiUrl: process.env.RAZORPAY_API_URL || 'https://api.razorpay.com/v1',

  // --- Notifications ---
  messagingProvider,

  // --- File storage (draft uploads) ---
  storageProvider,
  s3Bucket: process.env.S3_BUCKET || '',
  s3Region: process.env.S3_REGION || '',
  s3AccessKeyId: process.env.S3_ACCESS_KEY_ID || '',
  s3SecretAccessKey: process.env.S3_SECRET_ACCESS_KEY || '',
  /** Optional, for S3-compatible stores; default https://<bucket>.s3.<region>.amazonaws.com */
  s3Endpoint: process.env.S3_ENDPOINT || '',
  /** Where STORAGE_PROVIDER=local keeps files */
  localUploadDir: process.env.LOCAL_UPLOAD_DIR || 'uploads',
};

export type Env = typeof env;
export default env;
