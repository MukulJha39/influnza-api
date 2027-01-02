import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import env from '../../config/env';
import { AppError } from '../../utils/AppError';
import { getOrCreateCreatorProfile } from '../creators/creatorProfile.model';
import { UserModel, type UserDocument } from '../users/user.model';
import {
  issueOtp,
  maskDestination,
  silentChallenge,
  verifyOtp,
  type OtpChallenge,
  type OtpTarget,
} from './otp.service';
import type { CompleteSignupInput, LoginInput, RegisterInput, VerifyOtpInput } from './auth.schemas';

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
 * Sends a login code. Details with no account get a code too: verifying it
 * starts sign-up (see completeOtp and completeSignup). The response is the
 * same either way, so it does not reveal which details are registered.
 * Admin accounts sign in through the admin portal and get no code.
 */
export async function requestLogin(input: LoginInput): Promise<OtpChallenge> {
  const target = targetOf(input);
  const user = await findByTarget(target);
  if (!user) return issueOtp(undefined, target, 'login');
  if (user.role !== 'creator' && user.role !== 'buyer') return silentChallenge(target, 'login');
  if (user.status === 'suspended') {
    throw new AppError(403, 'ACCOUNT_SUSPENDED', 'This account has been suspended. Please contact support.');
  }
  return issueOtp(user._id, target, 'login');
}

/** Proof that a phone/email was verified, used to finish sign-up. */
export interface SignupPass {
  signupToken: string;
  expiresInSeconds: number;
  channel: OtpTarget['channel'];
  destination: string;
}

const SIGNUP_TOKEN_ISSUER = 'influenzaa-api';
const SIGNUP_TOKEN_AUDIENCE = 'signup';
const SIGNUP_TOKEN_TTL_SECONDS = 30 * 60;

// Signed with OTP_SECRET, a different key from access tokens, so neither can stand in for the other.
function issueSignupPass(target: OtpTarget): SignupPass {
  const signupToken = jwt.sign({ ch: target.channel }, env.otpSecret, {
    algorithm: 'HS256',
    subject: target.identifier,
    audience: SIGNUP_TOKEN_AUDIENCE,
    issuer: SIGNUP_TOKEN_ISSUER,
    expiresIn: SIGNUP_TOKEN_TTL_SECONDS,
  });
  return {
    signupToken,
    expiresInSeconds: SIGNUP_TOKEN_TTL_SECONDS,
    channel: target.channel,
    destination: maskDestination(target),
  };
}

function readSignupPass(token: string): OtpTarget {
  try {
    const payload = jwt.verify(token, env.otpSecret, {
      algorithms: ['HS256'],
      audience: SIGNUP_TOKEN_AUDIENCE,
      issuer: SIGNUP_TOKEN_ISSUER,
    }) as jwt.JwtPayload;
    if (typeof payload.sub !== 'string' || (payload.ch !== 'sms' && payload.ch !== 'email')) throw new Error('Malformed');
    return { identifier: payload.sub, channel: payload.ch };
  } catch {
    throw new AppError(
      401,
      'SIGNUP_SESSION_INVALID',
      'Your sign-up session has expired. Please enter your details again to get a new code.',
    );
  }
}

export type OtpResult = { kind: 'session'; user: UserDocument } | { kind: 'signup'; signup: SignupPass };

/**
 * Verifies a register/login code. An existing user is signed in. A login code
 * for details with no account returns a sign-up pass instead, so the person
 * can choose a role and finish with completeSignup.
 */
export async function completeOtp(input: VerifyOtpInput): Promise<OtpResult> {
  const target = targetOf(input);
  const userId = await verifyOtp(target.identifier, input.purpose, input.code);

  // A code sent before an account existed: the account may have been created since.
  const user = userId ? await UserModel.findById(userId) : await findByTarget(target);
  if (!user) {
    if (userId) throw new AppError(400, 'OTP_INVALID', 'The code is incorrect or has expired');
    return { kind: 'signup', signup: issueSignupPass(target) };
  }
  if (user.role !== 'creator' && user.role !== 'buyer') {
    throw new AppError(400, 'OTP_INVALID', 'The code is incorrect or has expired');
  }
  if (user.status === 'suspended') {
    throw new AppError(403, 'ACCOUNT_SUSPENDED', 'This account has been suspended. Please contact support.');
  }

  const now = new Date();
  if (user.status === 'pending') user.status = 'active';
  if (target.channel === 'sms') user.phoneVerifiedAt ??= now;
  else user.emailVerifiedAt ??= now;
  user.lastLoginAt = now;
  await user.save();
  return { kind: 'session', user };
}

/** Saves the details a creator registered with. */
async function saveCreatorDetails(user: UserDocument, input: CompleteSignupInput): Promise<void> {
  if (input.role !== 'creator') return;
  const { gender, address, city, district, email } = input;
  const profile = await getOrCreateCreatorProfile(user._id);
  profile.set({ gender, address, city, district, ...(user.email ? {} : { contactEmail: email }) });
  await profile.save();
}

/**
 * Creates the account for a verified phone/email with the chosen role and
 * details, and returns the now-active user.
 */
export async function completeSignup(input: CompleteSignupInput): Promise<UserDocument> {
  const target = readSignupPass(input.signupToken);
  if (input.role === 'creator' && target.channel === 'sms' && !input.email) {
    const message = 'Enter your email address';
    throw new AppError(400, 'VALIDATION_ERROR', message, [{ path: 'email', message }]);
  }
  const now = new Date();
  const verified = target.channel === 'sms' ? { phoneVerifiedAt: now } : { emailVerifiedAt: now };
  const accountExists = () =>
    new AppError(
      409,
      'ACCOUNT_EXISTS',
      `An account with this ${target.channel === 'sms' ? 'mobile number' : 'email'} already exists. Please log in.`,
    );

  const existing = await findByTarget(target);
  if (existing) {
    // Only an unverified sign-up from the older register flow can be taken over: these details are now verified.
    if (existing.status !== 'pending') throw accountExists();
    existing.set({ role: input.role, name: input.name, status: 'active', lastLoginAt: now, ...verified });
    await existing.save();
    await saveCreatorDetails(existing, input);
    return existing;
  }

  let user: UserDocument;
  try {
    user = await UserModel.create({
      role: input.role,
      name: input.name,
      status: 'active',
      lastLoginAt: now,
      ...verified,
      ...(target.channel === 'sms' ? { phone: target.identifier } : { email: target.identifier }),
    });
  } catch (error) {
    if ((error as { code?: number }).code === 11000) throw accountExists();
    throw error;
  }
  await saveCreatorDetails(user, input);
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
