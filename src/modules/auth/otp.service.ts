import type { Types } from 'mongoose';
import env from '../../config/env';
import { AppError } from '../../utils/AppError';
import { hmac, randomOtp, safeEqualHex } from '../../utils/crypto';
import { maskEmail, maskPhone } from '../../utils/validation';
import { OtpModel, type OtpChannel, type OtpPurpose } from './otp.model';
import { getOtpSender } from './otpSender';

export interface OtpTarget {
  identifier: string;
  channel: OtpChannel;
}

export interface OtpChallenge {
  channel: OtpChannel;
  destination: string;
  purpose: OtpPurpose;
  expiresInSeconds: number;
  resendAfterSeconds: number;
  /** Only present when OTP_DEV_ECHO is enabled outside production */
  devCode?: string;
}

const codeHash = (identifier: string, code: string) => hmac(env.otpSecret, `${identifier}:${code}`);

export function maskDestination(target: OtpTarget): string {
  return target.channel === 'sms' ? maskPhone(target.identifier) : maskEmail(target.identifier);
}

/** The response a caller gets when no code is sent (unknown account on login). */
export function silentChallenge(target: OtpTarget, purpose: OtpPurpose): OtpChallenge {
  return {
    channel: target.channel,
    destination: maskDestination(target),
    purpose,
    expiresInSeconds: env.otpTtlSeconds,
    resendAfterSeconds: env.otpResendSeconds,
  };
}

export async function issueOtp(
  userId: Types.ObjectId | undefined,
  target: OtpTarget,
  purpose: OtpPurpose,
): Promise<OtpChallenge> {
  const now = Date.now();
  const { identifier } = target;

  const latest = await OtpModel.findOne({ identifier, purpose }).sort({ createdAt: -1 }).lean();
  if (latest?.createdAt) {
    const elapsed = (now - latest.createdAt.getTime()) / 1000;
    if (elapsed < env.otpResendSeconds) {
      const retryAfter = Math.ceil(env.otpResendSeconds - elapsed);
      throw new AppError(429, 'OTP_RESEND_TOO_SOON', `Please wait ${retryAfter} seconds before requesting a new code`, {
        retryAfterSeconds: retryAfter,
      });
    }
  }

  const sentLastHour = await OtpModel.countDocuments({
    identifier,
    createdAt: { $gte: new Date(now - 60 * 60 * 1000) },
  });
  if (sentLastHour >= env.otpMaxSendsPerHour) {
    throw new AppError(429, 'OTP_SEND_LIMIT', 'Too many codes requested. Please try again later.');
  }

  // Only the newest code for an identifier + purpose is ever valid
  await OtpModel.updateMany(
    { identifier, purpose, consumedAt: null, supersededAt: null },
    { $set: { supersededAt: new Date(now) } },
  );

  const code = env.otpDevStaticCode ?? randomOtp();
  await OtpModel.create({
    ...(userId ? { userId } : {}),
    identifier,
    channel: target.channel,
    purpose,
    codeHash: codeHash(identifier, code),
    expiresAt: new Date(now + env.otpTtlSeconds * 1000),
    purgeAt: new Date(now + 24 * 60 * 60 * 1000),
  });

  await getOtpSender().send({
    channel: target.channel,
    destination: identifier,
    code,
    purpose,
    expiresInSeconds: env.otpTtlSeconds,
  });

  return {
    ...silentChallenge(target, purpose),
    ...(env.otpDevEcho ? { devCode: code } : {}),
  };
}

const invalidCode = (attemptsRemaining?: number) =>
  new AppError(
    400,
    'OTP_INVALID',
    'The code is incorrect or has expired',
    attemptsRemaining === undefined ? undefined : { attemptsRemaining },
  );

/**
 * Verifies and consumes the active code. Returns the user id the code was
 * issued for, or null for a code sent to details with no account yet.
 * Each code can be consumed exactly once.
 */
export async function verifyOtp(
  identifier: string,
  purpose: OtpPurpose,
  code: string,
): Promise<Types.ObjectId | null> {
  const otp = await OtpModel.findOne({ identifier, purpose, consumedAt: null, supersededAt: null }).sort({
    createdAt: -1,
  });
  if (!otp) throw invalidCode();

  if (otp.expiresAt.getTime() <= Date.now()) {
    throw new AppError(400, 'OTP_EXPIRED', 'The code has expired. Please request a new one.');
  }
  if (otp.attempts >= env.otpMaxAttempts) {
    throw new AppError(429, 'OTP_TOO_MANY_ATTEMPTS', 'Too many incorrect attempts. Please request a new code.');
  }

  if (!safeEqualHex(otp.codeHash, codeHash(identifier, code))) {
    const updated = await OtpModel.findOneAndUpdate(
      { _id: otp._id },
      { $inc: { attempts: 1 } },
      { returnDocument: 'after' },
    ).lean();
    const remaining = Math.max(0, env.otpMaxAttempts - (updated?.attempts ?? env.otpMaxAttempts));
    if (remaining === 0) {
      throw new AppError(429, 'OTP_TOO_MANY_ATTEMPTS', 'Too many incorrect attempts. Please request a new code.');
    }
    throw invalidCode(remaining);
  }

  // Atomic consume guards against the same code being used twice concurrently
  const consumed = await OtpModel.findOneAndUpdate(
    { _id: otp._id, consumedAt: null, supersededAt: null, attempts: { $lt: env.otpMaxAttempts } },
    { $set: { consumedAt: new Date() } },
  ).lean();
  if (!consumed) throw invalidCode();

  return otp.userId ?? null;
}
