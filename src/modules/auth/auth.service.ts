import bcrypt from 'bcryptjs';
import { AppError } from '../../utils/AppError';
import { UserModel, type UserDocument } from '../users/user.model';
import { issueOtp, verifyOtp, type OtpChallenge, type OtpTarget } from './otp.service';
import type { LoginInput, RegisterInput, VerifyOtpInput } from './auth.schemas';

function targetOf(input: { phone?: string; email?: string }): OtpTarget {
  return input.phone
    ? { identifier: input.phone, channel: 'sms' }
    : { identifier: input.email as string, channel: 'email' };
}

function findByTarget(target: OtpTarget) {
  return UserModel.findOne(target.channel === 'sms' ? { phone: target.identifier } : { email: target.identifier });
}

/**
 * Creates (or refreshes) an unverified account and sends a registration code.
 * The account becomes active only after the code is verified.
 */
export async function register(input: RegisterInput): Promise<OtpChallenge> {
  const target = targetOf(input);
  let user = await findByTarget(target);

  if (user && user.status !== 'pending') {
    throw new AppError(
      409,
      'ACCOUNT_EXISTS',
      `An account with this ${target.channel === 'sms' ? 'mobile number' : 'email'} already exists. Please log in.`,
    );
  }

  if (user) {
    // Unverified sign-up being retried: let the person correct their details.
    user.name = input.name;
    user.role = input.role;
    await user.save();
  } else {
    try {
      user = await UserModel.create({
        role: input.role,
        name: input.name,
        status: 'pending',
        ...(target.channel === 'sms' ? { phone: target.identifier } : { email: target.identifier }),
      });
    } catch (error) {
      if ((error as { code?: number }).code === 11000) {
        throw new AppError(409, 'ACCOUNT_EXISTS', 'An account with these details already exists. Please log in.');
      }
      throw error;
    }
  }

  return issueOtp(user._id, target, 'register');
}

/**
 * Sends a login code. Unknown details are told to sign up first, and suspended
 * accounts are told so, instead of waiting for a code that never arrives.
 * Admin accounts sign in through the admin portal, so they count as unknown here.
 */
export async function requestLogin(input: LoginInput): Promise<OtpChallenge> {
  const target = targetOf(input);
  const user = await findByTarget(target);
  if (!user || (user.role !== 'creator' && user.role !== 'buyer')) {
    throw new AppError(
      404,
      'ACCOUNT_NOT_FOUND',
      `No account uses this ${target.channel === 'sms' ? 'mobile number' : 'email'}. Please sign up first, then log in.`,
    );
  }
  if (user.status === 'suspended') {
    throw new AppError(403, 'ACCOUNT_SUSPENDED', 'This account has been suspended. Please contact support.');
  }
  return issueOtp(user._id, target, 'login');
}

/** Verifies a register/login code and returns the now-active user. */
export async function completeOtp(input: VerifyOtpInput): Promise<UserDocument> {
  const target = targetOf(input);
  const userId = await verifyOtp(target.identifier, input.purpose, input.code);

  const user = await UserModel.findById(userId);
  if (!user) throw new AppError(400, 'OTP_INVALID', 'The code is incorrect or has expired');
  if (user.status === 'suspended') {
    throw new AppError(403, 'ACCOUNT_SUSPENDED', 'This account has been suspended. Please contact support.');
  }

  const now = new Date();
  if (user.status === 'pending') user.status = 'active';
  if (target.channel === 'sms') user.phoneVerifiedAt ??= now;
  else user.emailVerifiedAt ??= now;
  user.lastLoginAt = now;
  await user.save();
  return user;
}

// A valid bcrypt hash used to keep response timing equal for unknown emails.
const DUMMY_HASH = bcrypt.hashSync('influenzaa-timing-dummy', 12);

/** Admin email + password check. Returns null on any failure. */
export async function verifyAdminCredentials(email: string, password: string): Promise<UserDocument | null> {
  const user = await UserModel.findOne({ email, role: 'admin' }).select('+passwordHash');
  const ok = await bcrypt.compare(password, user?.passwordHash ?? DUMMY_HASH);
  if (!user || !user.passwordHash || !ok || user.status !== 'active') return null;
  user.lastLoginAt = new Date();
  await user.save();
  return user;
}

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 12);
}
