import { rateLimit, type Options } from 'express-rate-limit';
import env from '../config/env';

/** Functional tests make many requests from one IP; rateLimit.test.ts opts back in. */
const skipInTests = () => env.nodeEnv === 'test' && process.env.ENABLE_RATE_LIMITS_IN_TESTS !== '1';

/**
 * In-memory stores are per process. Before running more than one API task in
 * production, switch these to a shared store (for example MongoDB).
 */
function limiter(windowMinutes: number, limit: number, message: string): ReturnType<typeof rateLimit> {
  const options: Partial<Options> = {
    windowMs: windowMinutes * 60 * 1000,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    skip: skipInTests,
    handler: (_req, res, _next, opts) => {
      res.status(opts.statusCode).json({ error: { code: 'RATE_LIMITED', message } });
    },
  };
  return rateLimit(options);
}

/** Sending OTPs (register / login): costs money and can be abused for SMS spam. */
export const otpSendLimiter = limiter(15, 10, 'Too many code requests. Please try again in a few minutes.');

/** Verifying OTPs: limits brute force across many identifiers from one IP. */
export const otpVerifyLimiter = limiter(15, 30, 'Too many attempts. Please try again in a few minutes.');

/** Admin password login. */
export const adminLoginLimiter = limiter(15, 10, 'Too many sign-in attempts. Please try again in a few minutes.');

/** Instagram connect starts and OAuth callbacks. */
export const instagramOAuthLimiter = limiter(15, 30, 'Too many Instagram connection attempts. Please try again later.');

/** Meta server-to-server callbacks (deauthorize / data deletion). */
export const metaCallbackLimiter = limiter(1, 120, 'Too many requests.');

/**
 * Public discovery (search and creator pages). Generous because the website
 * renders these pages on its server, so its requests share the server's IP.
 */
export const discoveryLimiter = limiter(1, 600, 'Too many requests. Please slow down.');

/** Starting and confirming checkouts (each start creates a Razorpay order). */
export const checkoutLimiter = limiter(15, 30, 'Too many checkout attempts. Please try again in a few minutes.');

/** Razorpay webhooks (server-to-server). */
export const paymentWebhookLimiter = limiter(1, 300, 'Too many requests.');

/** Session refresh / logout. */
export const sessionLimiter = limiter(1, 60, 'Too many requests. Please slow down.');

/** Starting draft uploads (each creates a storage upload slot). */
export const uploadLimiter = limiter(15, 60, 'Too many uploads. Please try again in a few minutes.');

/** Opening disputes, writing dispute messages and reviews. */
export const disputeLimiter = limiter(15, 30, 'Too many requests. Please try again in a few minutes.');

/** The public contact form. */
export const contactLimiter = limiter(60, 5, 'You have sent several messages already. Please try again in an hour.');

/** Follows, likes, saves and comment reports: quick taps are normal, scripts are not. */
export const socialLimiter = limiter(1, 120, 'You are going a little fast. Please wait a moment.');

/** Writing comments. */
export const commentLimiter = limiter(10, 30, 'You have posted a lot of comments. Please wait a few minutes.');
