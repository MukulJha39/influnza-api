import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import app from '../../app';
import { clearDatabase, getCookie, getSetCookieHeader, startTestDatabase, stopTestDatabase } from '../../test/helpers';
import { hashPassword } from '../auth/auth.service';
import { AuditLogModel } from '../audit/auditLog.model';
import { UserModel } from '../users/user.model';

const api = request(app);
const ADMIN_EMAIL = 'ops@influenzaa.test';
const ADMIN_PASSWORD = 'correct horse battery staple';

before(startTestDatabase);
after(stopTestDatabase);
beforeEach(async () => {
  await clearDatabase();
  await UserModel.create({
    role: 'admin',
    status: 'active',
    name: 'Ops',
    email: ADMIN_EMAIL,
    passwordHash: await hashPassword(ADMIN_PASSWORD),
  });
});

async function adminLogin() {
  return api.post('/api/v1/admin/auth/login').send({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }).expect(200);
}

async function marketplaceUser(role: 'creator' | 'buyer', phone: string) {
  const reg = await api.post('/api/v1/auth/register').send({ role, name: `${role} user`, phone }).expect(201);
  const res = await api
    .post('/api/v1/auth/verify-otp')
    .send({ phone, purpose: 'register', code: reg.body.otp.devCode })
    .expect(200);
  return res.body.accessToken as string;
}

describe('admin auth', () => {
  test('admin logs in with email and password', async () => {
    const res = await adminLogin();
    assert.equal(res.body.user.role, 'admin');
    assert.equal(res.body.user.passwordHash, undefined);
    const cookie = getSetCookieHeader(res, 'inf_admin_rt');
    assert.ok(cookie);
    assert.match(cookie, /Path=\/api\/v1\/admin\/auth/);
    assert.equal(await AuditLogModel.countDocuments({ action: 'admin.login', outcome: 'success' }), 1);
  });

  test('wrong password and unknown email return the same error and are audited', async () => {
    const wrong = await api.post('/api/v1/admin/auth/login').send({ email: ADMIN_EMAIL, password: 'nope' }).expect(401);
    const unknown = await api.post('/api/v1/admin/auth/login').send({ email: 'nobody@example.com', password: 'nope' }).expect(401);
    assert.equal(wrong.body.error.code, 'INVALID_CREDENTIALS');
    assert.deepEqual(wrong.body, unknown.body);
    assert.equal(await AuditLogModel.countDocuments({ action: 'admin.login', outcome: 'failure' }), 2);
  });

  test('non-admin accounts cannot use admin login', async () => {
    await UserModel.create({ role: 'buyer', status: 'active', name: 'B', email: 'buyer@x.in', passwordHash: await hashPassword('password-1234') });
    await api.post('/api/v1/admin/auth/login').send({ email: 'buyer@x.in', password: 'password-1234' }).expect(401);
  });

  test('admin refresh rotates and logout revokes', async () => {
    const login = await adminLogin();
    const cookie = getCookie(login, 'inf_admin_rt')!;
    const refreshed = await api.post('/api/v1/admin/auth/refresh').set('Cookie', cookie).expect(200);
    const next = getCookie(refreshed, 'inf_admin_rt')!;
    await api.post('/api/v1/admin/auth/logout').set('Cookie', next).expect(204);
    await api.post('/api/v1/admin/auth/refresh').set('Cookie', next).expect(401);
  });

  test('a website refresh cookie cannot be used on the admin refresh endpoint', async () => {
    const reg = await api.post('/api/v1/auth/register').send({ role: 'buyer', name: 'Bo', phone: '9876543210' }).expect(201);
    const res = await api
      .post('/api/v1/auth/verify-otp')
      .send({ phone: '9876543210', purpose: 'register', code: reg.body.otp.devCode })
      .expect(200);
    const webValue = getCookie(res, 'inf_rt')!.split('=')[1];
    await api.post('/api/v1/admin/auth/refresh').set('Cookie', `inf_admin_rt=${webValue}`).expect(401);
  });
});

describe('admin users list', () => {
  test('lists users with pagination, filters and search', async () => {
    const login = await adminLogin();
    const auth = `Bearer ${login.body.accessToken}`;
    await marketplaceUser('creator', '9876543210');
    await marketplaceUser('buyer', '9876543211');
    await marketplaceUser('buyer', '9876543212');

    const all = await api.get('/api/v1/admin/users').set('Authorization', auth).expect(200);
    assert.equal(all.body.pagination.total, 4); // 3 + admin

    const buyers = await api.get('/api/v1/admin/users?role=buyer&limit=1').set('Authorization', auth).expect(200);
    assert.equal(buyers.body.data.length, 1);
    assert.equal(buyers.body.pagination.total, 2);
    assert.equal(buyers.body.pagination.totalPages, 2);

    const search = await api.get('/api/v1/admin/users?q=3210').set('Authorization', auth).expect(200);
    assert.equal(search.body.data.length, 1);
    assert.equal(search.body.data[0].role, 'creator');

    await api.get('/api/v1/admin/users?role=superuser').set('Authorization', auth).expect(400);
  });

  test('creator and buyer tokens are rejected on admin endpoints', async () => {
    const creator = await marketplaceUser('creator', '9876543210');
    const buyer = await marketplaceUser('buyer', '9876543211');
    const c = await api.get('/api/v1/admin/users').set('Authorization', `Bearer ${creator}`).expect(403);
    assert.equal(c.body.error.code, 'FORBIDDEN');
    await api.get('/api/v1/admin/users').set('Authorization', `Bearer ${buyer}`).expect(403);
    await api.get('/api/v1/admin/users').expect(401);
  });
});
