import { z } from 'zod';
import { emailSchema, nameSchema, phoneSchema } from '../../utils/validation';

const otpCode = z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code');

/** Exactly one of phone or email. */
const contact = z
  .object({ phone: phoneSchema.optional(), email: emailSchema.optional() })
  .refine((v) => Boolean(v.phone) !== Boolean(v.email), {
    message: 'Provide either a phone number or an email address',
    path: ['phone'],
  });

export const registerSchema = z
  .object({
    role: z.enum(['creator', 'buyer']),
    name: nameSchema,
    phone: phoneSchema.optional(),
    email: emailSchema.optional(),
  })
  // Creators and buyers both sign up with exactly one of phone or email
  .refine((v) => Boolean(v.phone) !== Boolean(v.email), {
    message: 'Provide either a phone number or an email address',
    path: ['phone'],
  });

export const loginSchema = contact;

export const verifyOtpSchema = z
  .object({
    phone: phoneSchema.optional(),
    email: emailSchema.optional(),
    purpose: z.enum(['register', 'login']),
    code: otpCode,
  })
  .refine((v) => Boolean(v.phone) !== Boolean(v.email), {
    message: 'Provide either a phone number or an email address',
    path: ['phone'],
  });

/** Finishes sign-up after a login code was verified for details with no account. */
export const completeSignupSchema = z.object({
  signupToken: z.string().trim().min(1, 'The sign-up session is missing').max(2000),
  role: z.enum(['creator', 'buyer']),
  name: nameSchema,
});

export const adminLoginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, 'Enter your password').max(200),
});

export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type VerifyOtpInput = z.infer<typeof verifyOtpSchema>;
export type CompleteSignupInput = z.infer<typeof completeSignupSchema>;
