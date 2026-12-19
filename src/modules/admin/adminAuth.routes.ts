import { Router } from 'express';
import { adminLoginLimiter, sessionLimiter } from '../../middlewares/rateLimiters';
import { AppError } from '../../utils/AppError';
import { parse } from '../../utils/validation';
import { audit } from '../audit/audit.service';
import { adminLoginSchema } from '../auth/auth.schemas';
import { verifyAdminCredentials } from '../auth/auth.service';
import { endSession, rotateSession, startSession } from '../auth/token.service';

const router = Router();

router.post('/login', adminLoginLimiter, async (req, res) => {
  const { email, password } = parse(adminLoginSchema, req.body);
  const user = await verifyAdminCredentials(email, password);
  if (!user) {
    await audit({ action: 'admin.login', outcome: 'failure', metadata: { email } }, req);
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect');
  }
  const session = await startSession(user, 'admin', req, res);
  await audit({ action: 'admin.login', actorId: String(user._id), actorRole: 'admin' }, req);
  res.json({ user: user.toJSON(), ...session });
});

router.post('/refresh', sessionLimiter, async (req, res) => {
  const { user, ...session } = await rotateSession('admin', req, res);
  res.json({ user: user.toJSON(), ...session });
});

router.post('/logout', sessionLimiter, async (req, res) => {
  await endSession('admin', req, res);
  res.status(204).end();
});

export default router;
