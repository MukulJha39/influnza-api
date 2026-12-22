import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import app from '../app';
import { startTestDatabase, stopTestDatabase } from '../test/helpers';

before(async () => {
  process.env.ENABLE_RATE_LIMITS_IN_TESTS = '1';
  await startTestDatabase();
});
after(stopTestDatabase);

test('admin login is rate limited per IP', async () => {
  const body = { email: 'nobody@influenzaa.test', password: 'wrong-password' };
  for (let i = 0; i < 10; i++) {
    await request(app).post('/api/v1/admin/auth/login').send(body).expect(401);
  }
  const limited = await request(app).post('/api/v1/admin/auth/login').send(body).expect(429);
  assert.equal(limited.body.error.code, 'RATE_LIMITED');
});

test('OTP sending is rate limited per IP', async () => {
  // Unknown numbers send nothing (404) but still count, so the limit also slows account lookups
  for (let i = 0; i < 10; i++) {
    await request(app).post('/api/v1/auth/login').send({ phone: `91234567${String(i).padStart(2, '0')}` }).expect(404);
  }
  const limited = await request(app).post('/api/v1/auth/login').send({ phone: '9123456799' }).expect(429);
  assert.equal(limited.body.error.code, 'RATE_LIMITED');
});
