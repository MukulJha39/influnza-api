import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import app from '../../app';
import { clearDatabase, getCookie, getSetCookieHeader, startTestDatabase, stopTestDatabase } from '../../test/helpers';
import { OtpModel } from './otp.model';
import { RefreshTokenModel } from './refreshToken.model';
import { UserModel } from '../users/user.model';
import { signAccessToken } from './token.service';

const api = request(app);
const PHONE = '9876543210';
const E164 = '+919876543210';

before(startTestDatabase);
after(stopTestDatabase);
beforeEach(clearDatabase);

async function registerAndVerify(body: Record<string, string>) {
  const reg = await api.post('/api/v1/auth/register').send(body).expect(201);
  const contact = body.phone ? { phone: body.phone } : { email: body.email };
  const res = await api
    .post('/api/v1/auth/verify-otp')
    .send({ ...contact, purpose: 'register', code: reg.body.otp.devCode })
    .expect(200);
  return res;
}

/** Makes the most recent OTP old enough to allow a resend. */
async function ageOtps() {
  // createdAt is immutable through Mongoose, so update the raw collection
  await OtpModel.collection.updateMany({}, { $set: { createdAt: new Date(Date.now() - 5 * 60 * 1000) } });
}

describe('registration', () => {
  test('creator registers with phone OTP and becomes active', async () => {
    const reg = await api
      .post('/api/v1/auth/register')
      .send({ role: 'creator', name: 'Asha Rao', phone: PHONE })
      .expect(201);

    assert.equal(reg.body.otp.channel, 'sms');
    assert.equal(reg.body.otp.destination, '+91******3210');
    assert.match(reg.body.otp.devCode, /^\d{6}$/);

    const pending = await UserModel.findOne({ phone: E164 });
    assert.equal(pending?.status, 'pending');

    const stored = await OtpModel.findOne({ identifier: E164 });
    assert.ok(stored);
    assert.notEqual(stored.codeHash, reg.body.otp.devCode, 'code must be stored hashed');

    const res = await api
      .post('/api/v1/auth/verify-otp')
      .send({ phone: PHONE, purpose: 'register', code: reg.body.otp.devCode })
      .expect(200);

    assert.equal(res.body.user.role, 'creator');
    assert.equal(res.body.user.status, 'active');
    assert.equal(res.body.user.phone, E164);
    assert.equal(res.body.user.passwordHash, undefined);
    assert.ok(res.body.accessToken);

    const cookie = getSetCookieHeader(res, 'inf_rt');
    assert.ok(cookie, 'refresh cookie set');
    assert.match(cookie, /HttpOnly/i);
    assert.match(cookie, /SameSite=Strict/i);
    assert.match(cookie, /Path=\/api\/v1\/auth/);
  });

  test('buyer can register with email', async () => {
    const res = await registerAndVerify({ role: 'buyer', name: 'Cafe Bliss', email: 'Owner@CafeBliss.in' });
    assert.equal(res.body.user.role, 'buyer');
    assert.equal(res.body.user.email, 'owner@cafebliss.in');
    assert.ok(res.body.user.emailVerifiedAt);
  });

  test('creator can register and log in with email', async () => {
    const res = await registerAndVerify({ role: 'creator', name: 'Asha Rao', email: 'Asha@Example.com' });
    assert.equal(res.body.user.role, 'creator');
    assert.equal(res.body.user.email, 'asha@example.com');
    assert.ok(res.body.user.emailVerifiedAt);
    assert.equal(res.body.user.phone, undefined);

    await ageOtps();
    const login = await api.post('/api/v1/auth/login').send({ email: 'asha@example.com' }).expect(200);
    assert.equal(login.body.otp.channel, 'email');
    assert.equal(login.body.otp.destination, 'a***@example.com');
    const verified = await api
      .post('/api/v1/auth/verify-otp')
      .send({ email: 'asha@example.com', purpose: 'login', code: login.body.otp.devCode })
      .expect(200);
    assert.equal(verified.body.user.role, 'creator');
  });

  test('registration needs exactly one of phone or email', async () => {
    const neither = await api.post('/api/v1/auth/register').send({ role: 'creator', name: 'Asha' }).expect(400);
    assert.equal(neither.body.error.code, 'VALIDATION_ERROR');
    await api
      .post('/api/v1/auth/register')
      .send({ role: 'creator', name: 'Asha', phone: PHONE, email: 'asha@example.com' })
      .expect(400);
  });

  test('cannot self-register as admin', async () => {
    await api.post('/api/v1/auth/register').send({ role: 'admin', name: 'Eve', phone: PHONE }).expect(400);
  });

  test('rejects invalid phone numbers', async () => {
    const res = await api.post('/api/v1/auth/register').send({ role: 'buyer', name: 'Bob', phone: '12345' }).expect(400);
    assert.equal(res.body.error.details[0].path, 'phone');
  });

  test('registering an existing active account returns 409', async () => {
    await registerAndVerify({ role: 'creator', name: 'Asha', phone: PHONE });
    const res = await api.post('/api/v1/auth/register').send({ role: 'buyer', name: 'Asha', phone: PHONE }).expect(409);
    assert.equal(res.body.error.code, 'ACCOUNT_EXISTS');
  });

  test('enforces resend cooldown', async () => {
    await api.post('/api/v1/auth/register').send({ role: 'creator', name: 'Asha', phone: PHONE }).expect(201);
    const res = await api.post('/api/v1/auth/register').send({ role: 'creator', name: 'Asha', phone: PHONE }).expect(429);
    assert.equal(res.body.error.code, 'OTP_RESEND_TOO_SOON');
    assert.ok(res.body.error.details.retryAfterSeconds > 0);
  });
});

describe('OTP verification', () => {
  test('wrong code counts attempts and locks after the limit', async () => {
    await api.post('/api/v1/auth/register').send({ role: 'creator', name: 'Asha', phone: PHONE }).expect(201);
    const wrong = { phone: PHONE, purpose: 'register', code: '000000' };
    // Make sure "000000" is not the real code
    await OtpModel.updateOne({}, { $set: { codeHash: 'ab'.repeat(32) } });

    for (let remaining = 4; remaining >= 1; remaining--) {
      const res = await api.post('/api/v1/auth/verify-otp').send(wrong).expect(400);
      assert.equal(res.body.error.code, 'OTP_INVALID');
      assert.equal(res.body.error.details.attemptsRemaining, remaining);
    }
    const locked = await api.post('/api/v1/auth/verify-otp').send(wrong).expect(429);
    assert.equal(locked.body.error.code, 'OTP_TOO_MANY_ATTEMPTS');
  });

  test('expired code is rejected', async () => {
    const reg = await api.post('/api/v1/auth/register').send({ role: 'creator', name: 'Asha', phone: PHONE }).expect(201);
    await OtpModel.updateMany({}, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    const res = await api
      .post('/api/v1/auth/verify-otp')
      .send({ phone: PHONE, purpose: 'register', code: reg.body.otp.devCode })
      .expect(400);
    assert.equal(res.body.error.code, 'OTP_EXPIRED');
  });

  test('a code can only be used once', async () => {
    const reg = await api.post('/api/v1/auth/register').send({ role: 'creator', name: 'Asha', phone: PHONE }).expect(201);
    const body = { phone: PHONE, purpose: 'register', code: reg.body.otp.devCode };
    await api.post('/api/v1/auth/verify-otp').send(body).expect(200);
    await api.post('/api/v1/auth/verify-otp').send(body).expect(400);
  });

  test('requesting a new code invalidates the previous one', async () => {
    const first = await api.post('/api/v1/auth/register').send({ role: 'creator', name: 'Asha', phone: PHONE }).expect(201);
    await ageOtps();
    const second = await api.post('/api/v1/auth/register').send({ role: 'creator', name: 'Asha', phone: PHONE }).expect(201);
    if (first.body.otp.devCode !== second.body.otp.devCode) {
      await api
        .post('/api/v1/auth/verify-otp')
        .send({ phone: PHONE, purpose: 'register', code: first.body.otp.devCode })
        .expect(400);
    }
    await api
      .post('/api/v1/auth/verify-otp')
      .send({ phone: PHONE, purpose: 'register', code: second.body.otp.devCode })
      .expect(200);
  });
});

describe('login', () => {
  test('registered user logs in with an OTP', async () => {
    await registerAndVerify({ role: 'creator', name: 'Asha', phone: PHONE });
    await ageOtps();
    const login = await api.post('/api/v1/auth/login').send({ phone: PHONE }).expect(200);
    assert.ok(login.body.otp.devCode);
    const res = await api
      .post('/api/v1/auth/verify-otp')
      .send({ phone: PHONE, purpose: 'login', code: login.body.otp.devCode })
      .expect(200);
    assert.equal(res.body.user.role, 'creator');
  });

  test('unknown numbers are asked to sign up first and get no code', async () => {
    const res = await api.post('/api/v1/auth/login').send({ phone: '9123456780' }).expect(404);
    assert.equal(res.body.error.code, 'ACCOUNT_NOT_FOUND');
    assert.match(res.body.error.message, /mobile number.*sign up first/i);
    assert.equal(await OtpModel.countDocuments(), 0);
  });

  test('unknown emails are asked to sign up first', async () => {
    const res = await api.post('/api/v1/auth/login').send({ email: 'nobody@example.com' }).expect(404);
    assert.equal(res.body.error.code, 'ACCOUNT_NOT_FOUND');
    assert.match(res.body.error.message, /email.*sign up first/i);
  });

  test('suspended users cannot log in', async () => {
    await registerAndVerify({ role: 'buyer', name: 'Bob', phone: PHONE });
    await UserModel.updateOne({ phone: E164 }, { status: 'suspended' });
    await ageOtps();
    const res = await api.post('/api/v1/auth/login').send({ phone: PHONE }).expect(403);
    assert.equal(res.body.error.code, 'ACCOUNT_SUSPENDED');
  });
});

describe('sessions', () => {
  test('refresh rotates the cookie and returns a new access token', async () => {
    const verified = await registerAndVerify({ role: 'buyer', name: 'Bob', phone: PHONE });
    const cookie1 = getCookie(verified, 'inf_rt')!;

    const refreshed = await api.post('/api/v1/auth/refresh').set('Cookie', cookie1).expect(200);
    assert.ok(refreshed.body.accessToken);
    assert.equal(refreshed.body.user.role, 'buyer');
    const cookie2 = getCookie(refreshed, 'inf_rt')!;
    assert.ok(cookie2);
    assert.notEqual(cookie1, cookie2);

    // The new token keeps working
    await api.post('/api/v1/auth/refresh').set('Cookie', cookie2).expect(200);
  });

  test('reusing a rotated refresh token revokes the whole session', async () => {
    const verified = await registerAndVerify({ role: 'buyer', name: 'Bob', phone: PHONE });
    const cookie1 = getCookie(verified, 'inf_rt')!;
    const refreshed = await api.post('/api/v1/auth/refresh').set('Cookie', cookie1).expect(200);
    const cookie2 = getCookie(refreshed, 'inf_rt')!;

    // Push the rotation outside the grace window
    await RefreshTokenModel.updateMany({ replacedAt: { $ne: null } }, { $set: { replacedAt: new Date(Date.now() - 60_000) } });

    const reuse = await api.post('/api/v1/auth/refresh').set('Cookie', cookie1).expect(401);
    assert.equal(reuse.body.error.code, 'REFRESH_REUSED');
    const after = await api.post('/api/v1/auth/refresh').set('Cookie', cookie2).expect(401);
    assert.equal(after.body.error.code, 'REFRESH_REVOKED');
  });

  test('concurrent refresh within the grace window does not log the user out', async () => {
    const verified = await registerAndVerify({ role: 'buyer', name: 'Bob', phone: PHONE });
    const cookie1 = getCookie(verified, 'inf_rt')!;
    const first = await api.post('/api/v1/auth/refresh').set('Cookie', cookie1).expect(200);
    const second = await api.post('/api/v1/auth/refresh').set('Cookie', cookie1).expect(200);
    assert.ok(second.body.accessToken);
    assert.equal(getCookie(second, 'inf_rt'), undefined, 'no new cookie issued in grace path');
    await api.post('/api/v1/auth/refresh').set('Cookie', getCookie(first, 'inf_rt')!).expect(200);
  });

  test('refresh without a cookie is rejected', async () => {
    const res = await api.post('/api/v1/auth/refresh').expect(401);
    assert.equal(res.body.error.code, 'REFRESH_MISSING');
  });

  test('logout revokes the refresh token', async () => {
    const verified = await registerAndVerify({ role: 'buyer', name: 'Bob', phone: PHONE });
    const cookie = getCookie(verified, 'inf_rt')!;
    await api.post('/api/v1/auth/logout').set('Cookie', cookie).expect(204);
    await api.post('/api/v1/auth/refresh').set('Cookie', cookie).expect(401);
  });

  test('refresh fails once the account is suspended', async () => {
    const verified = await registerAndVerify({ role: 'buyer', name: 'Bob', phone: PHONE });
    await UserModel.updateOne({ phone: E164 }, { status: 'suspended' });
    const res = await api.post('/api/v1/auth/refresh').set('Cookie', getCookie(verified, 'inf_rt')!).expect(401);
    assert.equal(res.body.error.code, 'ACCOUNT_INACTIVE');
  });
});

describe('GET /auth/me and access tokens', () => {
  test('returns the current user', async () => {
    const verified = await registerAndVerify({ role: 'creator', name: 'Asha', phone: PHONE });
    const res = await api.get('/api/v1/auth/me').set('Authorization', `Bearer ${verified.body.accessToken}`).expect(200);
    assert.equal(res.body.user.name, 'Asha');
  });

  test('rejects missing, malformed and tampered tokens', async () => {
    await api.get('/api/v1/auth/me').expect(401);
    await api.get('/api/v1/auth/me').set('Authorization', 'Bearer not-a-jwt').expect(401);
    const verified = await registerAndVerify({ role: 'creator', name: 'Asha', phone: PHONE });
    const tampered = verified.body.accessToken.slice(0, -2) + 'xx';
    await api.get('/api/v1/auth/me').set('Authorization', `Bearer ${tampered}`).expect(401);
  });

  test('a token claiming a different role than the account is rejected', async () => {
    const verified = await registerAndVerify({ role: 'buyer', name: 'Bob', phone: PHONE });
    const forged = signAccessToken(verified.body.user.id, 'admin', 'admin');
    await api.get('/api/v1/auth/me').set('Authorization', `Bearer ${forged}`).expect(401);
  });

  test('suspended account access tokens stop working immediately', async () => {
    const verified = await registerAndVerify({ role: 'buyer', name: 'Bob', phone: PHONE });
    await UserModel.updateOne({ phone: E164 }, { status: 'suspended' });
    const res = await api.get('/api/v1/auth/me').set('Authorization', `Bearer ${verified.body.accessToken}`).expect(401);
    assert.equal(res.body.error.code, 'ACCOUNT_INACTIVE');
  });
});
