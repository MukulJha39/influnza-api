import { Router } from 'express';
import { authenticate } from '../../middlewares/authenticate';
import { otpSendLimiter, otpVerifyLimiter, sessionLimiter } from '../../middlewares/rateLimiters';
import { AppError } from '../../utils/AppError';
import { parse } from '../../utils/validation';
import { UserModel } from '../users/user.model';
import { loginSchema, registerSchema, verifyOtpSchema } from './auth.schemas';
import { completeOtp, register, requestLogin } from './auth.service';
import { endSession, rotateSession, startSession } from './token.service';

const router = Router();

/** Creator (phone) or buyer (phone or email) sign-up. Sends a registration code. */
router.post('/register', otpSendLimiter, async (req, res) => {
  const input = parse(registerSchema, req.body);
  const otp = await register(input);
  res.status(201).json({ otp });
});

/** Sends a login code to a registered phone or email. */
router.post('/login', otpSendLimiter, async (req, res) => {
  const input = parse(loginSchema, req.body);
  const otp = await requestLogin(input);
  res.json({ otp });
});

/** Verifies a register/login code, starts a session and sets the refresh cookie. */
router.post('/verify-otp', otpVerifyLimiter, async (req, res) => {
  const input = parse(verifyOtpSchema, req.body);
  const user = await completeOtp(input);
  const session = await startSession(user, 'web', req, res);
  res.json({ user: user.toJSON(), ...session });
});

/** Rotates the refresh cookie and returns a new access token. */
router.post('/refresh', sessionLimiter, async (req, res) => {
  const { user, ...session } = await rotateSession('web', req, res);
  res.json({ user: user.toJSON(), ...session });
});

/** Ends the current session. Works even if the access token has expired. */
router.post('/logout', sessionLimiter, async (req, res) => {
  await endSession('web', req, res);
  res.status(204).end();
});

/** The signed-in user (website or admin token). */
router.get('/me', authenticate, async (req, res) => {
  const user = await UserModel.findById(req.auth!.userId);
  if (!user) throw new AppError(404, 'NOT_FOUND', 'User not found');
  res.json({ user: user.toJSON() });
});

export default router;
