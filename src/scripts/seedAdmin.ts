/**
 * Creates the first admin account (or resets its password with --reset).
 *
 *   ADMIN_SEED_EMAIL=ops@example.com ADMIN_SEED_PASSWORD='long passphrase' npm run seed:admin
 */
import mongoose from 'mongoose';
import { connectDatabase } from '../config/database';
import { emailSchema } from '../utils/validation';
import { hashPassword } from '../modules/auth/auth.service';
import { UserModel } from '../modules/users/user.model';
import { revokeAllSessions } from '../modules/auth/token.service';

async function main(): Promise<void> {
  const reset = process.argv.includes('--reset');
  const email = emailSchema.safeParse(process.env.ADMIN_SEED_EMAIL ?? '');
  const password = process.env.ADMIN_SEED_PASSWORD ?? '';
  const name = process.env.ADMIN_SEED_NAME || 'Influnza Admin';

  if (!email.success) throw new Error('Set ADMIN_SEED_EMAIL to a valid email address');
  if (password.length < 12) throw new Error('Set ADMIN_SEED_PASSWORD to at least 12 characters');

  await connectDatabase();
  await UserModel.syncIndexes();

  const existing = await UserModel.findOne({ email: email.data });
  if (existing && existing.role !== 'admin') {
    throw new Error(`${email.data} belongs to a ${existing.role} account; use a different email for the admin`);
  }
  if (existing && !reset) {
    console.log(`Admin ${email.data} already exists. Re-run with --reset to change its password.`);
    return;
  }

  const passwordHash = await hashPassword(password);
  if (existing) {
    existing.set({ passwordHash, status: 'active', name });
    await existing.save();
    await revokeAllSessions(existing._id, 'password_reset');
    console.log(`Password reset for admin ${email.data}; existing sessions revoked.`);
  } else {
    await UserModel.create({ role: 'admin', status: 'active', name, email: email.data, passwordHash, emailVerifiedAt: new Date() });
    console.log(`Created admin ${email.data}.`);
  }
}

main()
  .catch((error: Error) => {
    console.error(error.message);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
