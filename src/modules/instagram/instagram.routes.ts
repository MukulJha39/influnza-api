import express, { Router } from 'express';
import env from '../../config/env';
import { authenticate, requireAudience, requireRole } from '../../middlewares/authenticate';
import { instagramOAuthLimiter, metaCallbackLimiter } from '../../middlewares/rateLimiters';
import { parseSignedRequest } from '../../integrations/instagram';
import { AppError } from '../../utils/AppError';
import {
  disconnect,
  getDataDeletionStatus,
  getStatus,
  handleCallback,
  handleDataDeletion,
  handleDeauthorize,
  requestSync,
  startConnect,
} from './instagram.service';

const router = Router();
const creatorOnly = [authenticate, requireRole('creator'), requireAudience('web')];
const metaForm = express.urlencoded({ extended: false, limit: '20kb' });

/**
 * Starts OAuth. Called with fetch (Bearer token); the website then sends the
 * browser to authorizeUrl. Also sets the httpOnly browser-nonce cookie.
 */
router.get('/connect', instagramOAuthLimiter, ...creatorOnly, async (req, res) => {
  res.json(await startConnect(req.auth!.userId, res));
});

/** Instagram redirects the browser here; we always redirect back to the website. */
router.get('/callback', instagramOAuthLimiter, async (req, res) => {
  const target = await handleCallback(req, res);
  res.set('Cache-Control', 'no-store').redirect(302, target);
});

router.get('/status', ...creatorOnly, async (req, res) => {
  res.json(await getStatus(req.auth!.userId));
});

router.post('/sync', ...creatorOnly, async (req, res) => {
  const result = await requestSync(req.auth!.userId);
  res.status(202).json({ ...result, status: await getStatus(req.auth!.userId) });
});

router.post('/disconnect', ...creatorOnly, async (req, res) => {
  await disconnect(req.auth!.userId, req);
  res.status(204).end();
});

function igUserIdFrom(body: unknown): string {
  const data = parseSignedRequest((body as { signed_request?: unknown })?.signed_request, env.metaAppSecret);
  const userId = data?.user_id;
  if (!data || (typeof userId !== 'string' && typeof userId !== 'number')) {
    throw new AppError(400, 'INVALID_SIGNED_REQUEST', 'Invalid signed request');
  }
  return String(userId);
}

/** Meta "Deauthorize callback URL". */
router.post('/meta/deauthorize', metaCallbackLimiter, metaForm, async (req, res) => {
  await handleDeauthorize(igUserIdFrom(req.body));
  res.json({ success: true });
});

/** Meta "Data deletion request URL". Response format is defined by Meta. */
router.post('/meta/data-deletion', metaCallbackLimiter, metaForm, async (req, res) => {
  res.json(await handleDataDeletion(igUserIdFrom(req.body)));
});

/** Public status page for a data-deletion confirmation code. */
router.get('/data-deletion/:code', metaCallbackLimiter, async (req, res) => {
  const code = String(req.params.code);
  if (!/^[a-f0-9]{16}$/.test(code)) throw new AppError(404, 'NOT_FOUND', 'Unknown confirmation code');
  res.json(await getDataDeletionStatus(code));
});

export default router;
