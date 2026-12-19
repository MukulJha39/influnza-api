import '../../test/instagramEnv';
import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import app from '../../app';
import { buildSignedRequest, setInstagramClient } from '../../integrations/instagram';
import { FakeInstagramClient, InstagramApiError } from '../../test/fakeInstagramClient';
import { clearDatabase, getCookie, startTestDatabase, stopTestDatabase } from '../../test/helpers';
import { decrypt, encrypt } from '../../utils/encryption';
import { hashPassword } from '../auth/auth.service';
import { CreatorProfileModel } from '../creators/creatorProfile.model';
import { UserModel } from '../users/user.model';
import { InstagramConnectionModel } from './instagramConnection.model';
import { findConnectionsDueForSync } from './instagram.service';
import { InstagramInsightModel, InstagramMediaSnapshotModel } from './instagramSnapshots.model';
import { OAuthStateModel } from './oauthState.model';

const api = request(app);
let fake: FakeInstagramClient;
let phoneCounter = 0;

before(startTestDatabase);
after(stopTestDatabase);
beforeEach(async () => {
  await clearDatabase();
  fake = new FakeInstagramClient();
  setInstagramClient(fake);
});

async function signUp(role: 'creator' | 'buyer'): Promise<{ token: string; userId: string }> {
  const phone = `98${String(76543210 + ++phoneCounter).padStart(8, '0')}`;
  const reg = await api.post('/api/v1/auth/register').send({ role, name: `Test ${role}`, phone }).expect(201);
  const res = await api
    .post('/api/v1/auth/verify-otp')
    .send({ phone, purpose: 'register', code: reg.body.otp.devCode })
    .expect(200);
  return { token: res.body.accessToken, userId: res.body.user.id };
}

async function adminToken(): Promise<string> {
  await UserModel.create({
    role: 'admin',
    status: 'active',
    name: 'Ops',
    email: 'ops@influenzaa.test',
    passwordHash: await hashPassword('admin password 123'),
  });
  const res = await api
    .post('/api/v1/admin/auth/login')
    .send({ email: 'ops@influenzaa.test', password: 'admin password 123' })
    .expect(200);
  return res.body.accessToken;
}

async function startConnect(token: string) {
  const res = await api.get('/api/v1/instagram/connect').set('Authorization', `Bearer ${token}`).expect(200);
  const state = new URL(res.body.authorizeUrl).searchParams.get('state')!;
  const nonce = getCookie(res, 'inf_ig_nonce')!;
  assert.ok(state && nonce);
  return { state, nonce };
}

async function callback(params: Record<string, string>, cookie?: string) {
  const req = api.get(`/api/v1/instagram/callback?${new URLSearchParams(params)}`);
  if (cookie) req.set('Cookie', cookie);
  const res = await req.expect(302);
  return new URL(res.headers.location);
}

async function connect(token: string, code = 'acct-1001') {
  const { state, nonce } = await startConnect(token);
  return callback({ code, state }, nonce);
}

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

describe('token encryption', () => {
  test('round-trips and rejects tampering', () => {
    const sealed = encrypt('secret-token');
    assert.notEqual(sealed, 'secret-token');
    assert.equal(decrypt(sealed), 'secret-token');
    const parts = sealed.split('.');
    parts[3] = Buffer.from('tampered').toString('base64url');
    assert.throws(() => decrypt(parts.join('.')));
  });
});

describe('connect flow', () => {
  test('only creators can start a connection', async () => {
    const buyer = await signUp('buyer');
    await api.get('/api/v1/instagram/connect').set(bearer(buyer.token)).expect(403);
    await api.get('/api/v1/instagram/connect').expect(401);
  });

  test('a creator connects and the account maps to that creator', async () => {
    const creator = await signUp('creator');
    const location = await connect(creator.token);
    assert.equal(location.pathname, '/dashboard/instagram');
    assert.equal(location.searchParams.get('result'), 'connected');

    const stored = await InstagramConnectionModel.findOne({ userId: creator.userId }).select('+accessTokenEnc').lean();
    assert.ok(stored);
    assert.equal(stored.igUserId, '1001');
    assert.equal(stored.status, 'active');
    assert.ok(stored.accessTokenEnc && !stored.accessTokenEnc.includes('long.acct.1001'), 'token encrypted at rest');
    assert.equal(decrypt(stored.accessTokenEnc), 'long.acct.1001');
    assert.equal(stored.engagementRateBp, 260);
    assert.equal(await InstagramMediaSnapshotModel.countDocuments({ igUserId: '1001' }), 4);
    assert.equal(await InstagramInsightModel.countDocuments({ igUserId: '1001' }), 1);

    const status = await api.get('/api/v1/instagram/status').set(bearer(creator.token)).expect(200);
    assert.equal(status.body.connection.username, 'creator_1001');
    assert.equal(status.body.connection.accessTokenEnc, undefined);
    assert.ok(!JSON.stringify(status.body).includes('long.acct'), 'no token in API responses');
    assert.equal(status.body.verification.status, 'pending');
    assert.equal(status.body.verification.method, 'instagram_oauth');
    assert.equal(status.body.recentMedia.length, 4);
    assert.equal(status.body.insights.insights.reach, 5000);
  });

  test('rejects unknown, reused and expired states and a missing browser cookie', async () => {
    const creator = await signUp('creator');
    assert.equal((await callback({ code: 'acct-1', state: 'not-a-real-state' })).searchParams.get('reason'), 'invalid_state');

    const first = await startConnect(creator.token);
    assert.equal((await callback({ code: 'acct-1', state: first.state })).searchParams.get('reason'), 'invalid_state');
    // Same state again, now with the cookie: already used
    assert.equal(
      (await callback({ code: 'acct-1', state: first.state }, first.nonce)).searchParams.get('reason'),
      'invalid_state',
    );

    const second = await startConnect(creator.token);
    await OAuthStateModel.updateMany({ usedAt: null }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    assert.equal(
      (await callback({ code: 'acct-1', state: second.state }, second.nonce)).searchParams.get('reason'),
      'expired_state',
    );
    assert.equal(await InstagramConnectionModel.countDocuments(), 0);
  });

  test('creator declining on Instagram is reported', async () => {
    const creator = await signUp('creator');
    const { state, nonce } = await startConnect(creator.token);
    const location = await callback({ error: 'access_denied', error_reason: 'user_denied', state }, nonce);
    assert.equal(location.searchParams.get('reason'), 'access_denied');
  });

  test('personal accounts are rejected', async () => {
    const creator = await signUp('creator');
    const location = await connect(creator.token, 'personal-2002');
    assert.equal(location.searchParams.get('reason'), 'not_professional');
    assert.equal(await InstagramConnectionModel.countDocuments(), 0);
  });

  test('a failed code exchange is reported', async () => {
    const creator = await signUp('creator');
    fake.exchangeError = new InstagramApiError('invalid_request', 'Code already used');
    assert.equal((await connect(creator.token)).searchParams.get('reason'), 'code_exchange_failed');
  });

  test('one Instagram account cannot be linked to two creators', async () => {
    const a = await signUp('creator');
    const b = await signUp('creator');
    assert.equal((await connect(a.token, 'acct-3003')).searchParams.get('result'), 'connected');
    assert.equal((await connect(b.token, 'acct-3003')).searchParams.get('reason'), 'account_in_use');

    // After A disconnects, B may link it
    await api.post('/api/v1/instagram/disconnect').set(bearer(a.token)).expect(204);
    assert.equal((await connect(b.token, 'acct-3003')).searchParams.get('result'), 'connected');
  });
});

describe('disconnect, sync and token lifecycle', () => {
  test('disconnect removes the token and media; reconnect works', async () => {
    const creator = await signUp('creator');
    await connect(creator.token);
    await api.post('/api/v1/instagram/disconnect').set(bearer(creator.token)).expect(204);

    const stored = await InstagramConnectionModel.findOne({ userId: creator.userId }).select('+accessTokenEnc').lean();
    assert.equal(stored?.status, 'disconnected');
    assert.equal(stored?.accessTokenEnc, undefined);
    assert.equal(stored?.igUserId, undefined);
    assert.equal(stored?.previousIgUserId, '1001');
    assert.equal(await InstagramMediaSnapshotModel.countDocuments(), 0);

    const status = await api.get('/api/v1/instagram/status').set(bearer(creator.token)).expect(200);
    assert.equal(status.body.connection, null);
    await api.post('/api/v1/instagram/disconnect').set(bearer(creator.token)).expect(409);

    assert.equal((await connect(creator.token)).searchParams.get('result'), 'connected');
  });

  test('a rejected token flags the connection as revoked', async () => {
    const creator = await signUp('creator');
    await connect(creator.token);
    fake.failWith = new InstagramApiError('auth', 'Error validating access token', 190);
    await api.post('/api/v1/instagram/sync').set(bearer(creator.token)).expect(202);

    const stored = await InstagramConnectionModel.findOne({ userId: creator.userId }).select('+accessTokenEnc').lean();
    assert.equal(stored?.status, 'revoked');
    assert.equal(stored?.revokedReason, 'token_rejected');
    assert.equal(stored?.accessTokenEnc, undefined);
  });

  test('temporary Instagram errors are reported and do not revoke', async () => {
    const creator = await signUp('creator');
    await connect(creator.token);
    fake.failWith = new InstagramApiError('unavailable', 'Service temporarily unavailable');
    const res = await api.post('/api/v1/instagram/sync').set(bearer(creator.token)).expect(502);
    assert.equal(res.body.error.code, 'INSTAGRAM_UNAVAILABLE');
    const stored = await InstagramConnectionModel.findOne({ userId: creator.userId }).lean();
    assert.equal(stored?.status, 'active');
    assert.match(stored?.lastSyncError ?? '', /temporarily/);
  });

  test('manual sync is throttled', async () => {
    const creator = await signUp('creator');
    await connect(creator.token);
    await api.post('/api/v1/instagram/sync').set(bearer(creator.token)).expect(202);
    const res = await api.post('/api/v1/instagram/sync').set(bearer(creator.token)).expect(429);
    assert.equal(res.body.error.code, 'SYNC_TOO_SOON');
  });

  test('tokens close to expiry are refreshed', async () => {
    const creator = await signUp('creator');
    await connect(creator.token);
    await InstagramConnectionModel.updateOne(
      { userId: creator.userId },
      { $set: { tokenExpiresAt: new Date(Date.now() + 5 * 86_400_000), tokenRefreshedAt: new Date(Date.now() - 2 * 86_400_000) } },
    );
    await api.post('/api/v1/instagram/sync').set(bearer(creator.token)).expect(202);
    assert.equal(fake.refreshCalls, 1);
    const stored = await InstagramConnectionModel.findOne({ userId: creator.userId }).select('+accessTokenEnc').lean();
    assert.ok(stored!.tokenExpiresAt!.getTime() > Date.now() + 50 * 86_400_000);
    assert.equal(decrypt(stored!.accessTokenEnc!), 'long.acct.1001.r1');
  });

  test('tokens are not refreshed within a day of the last refresh', async () => {
    const creator = await signUp('creator');
    await connect(creator.token);
    await InstagramConnectionModel.updateOne(
      { userId: creator.userId },
      { $set: { tokenExpiresAt: new Date(Date.now() + 5 * 86_400_000) } },
    );
    await api.post('/api/v1/instagram/sync').set(bearer(creator.token)).expect(202);
    assert.equal(fake.refreshCalls, 0);
  });

  test('the scheduled scan marks expired tokens and finds stale connections', async () => {
    const a = await signUp('creator');
    const b = await signUp('creator');
    await connect(a.token, 'acct-4004');
    await connect(b.token, 'acct-5005');
    await InstagramConnectionModel.updateOne({ userId: a.userId }, { $set: { tokenExpiresAt: new Date(Date.now() - 1000) } });
    await InstagramConnectionModel.updateOne({ userId: b.userId }, { $set: { lastSyncedAt: new Date(Date.now() - 3 * 86_400_000) } });

    const due = await findConnectionsDueForSync();
    const bConnection = await InstagramConnectionModel.findOne({ userId: b.userId }).lean();
    assert.deepEqual(due, [String(bConnection!._id)]);
    const aConnection = await InstagramConnectionModel.findOne({ userId: a.userId }).select('+accessTokenEnc').lean();
    assert.equal(aConnection?.status, 'expired');
    assert.equal(aConnection?.accessTokenEnc, undefined);
  });

  test('missing insights permission still syncs profile data', async () => {
    const creator = await signUp('creator');
    fake.insightsError = new InstagramApiError('permission', 'Permission not granted', 10);
    await connect(creator.token);
    const stored = await InstagramConnectionModel.findOne({ userId: creator.userId }).lean();
    assert.equal(stored?.insightsUnavailable, true);
    assert.equal(stored?.followersCount, 10_000);
  });
});

describe('Meta callbacks', () => {
  test('deauthorize flags the connection; bad signatures are rejected', async () => {
    const creator = await signUp('creator');
    await connect(creator.token);
    await api.post('/api/v1/instagram/meta/deauthorize').type('form').send({ signed_request: 'bad.payload' }).expect(400);
    const forged = buildSignedRequest({ user_id: '1001' }, 'wrong-secret');
    await api.post('/api/v1/instagram/meta/deauthorize').type('form').send({ signed_request: forged }).expect(400);

    const signed = buildSignedRequest({ user_id: '1001' }, 'test-meta-app-secret');
    await api.post('/api/v1/instagram/meta/deauthorize').type('form').send({ signed_request: signed }).expect(200);
    const stored = await InstagramConnectionModel.findOne({ userId: creator.userId }).lean();
    assert.equal(stored?.status, 'revoked');
    assert.equal(stored?.revokedReason, 'deauthorized');
  });

  test('data deletion removes Instagram data and returns a status URL', async () => {
    const creator = await signUp('creator');
    await connect(creator.token);
    const signed = buildSignedRequest({ user_id: '1001' }, 'test-meta-app-secret');
    const res = await api.post('/api/v1/instagram/meta/data-deletion').type('form').send({ signed_request: signed }).expect(200);
    assert.match(res.body.confirmation_code, /^[a-f0-9]{16}$/);
    assert.ok(res.body.url.endsWith(`/instagram/data-deletion/${res.body.confirmation_code}`));

    assert.equal(await InstagramMediaSnapshotModel.countDocuments(), 0);
    assert.equal(await InstagramInsightModel.countDocuments(), 0);
    const stored = await InstagramConnectionModel.findOne({ userId: creator.userId }).select('+accessTokenEnc').lean();
    assert.equal(stored?.username, undefined);
    assert.equal(stored?.accessTokenEnc, undefined);

    const status = await api.get(`/api/v1/instagram/data-deletion/${res.body.confirmation_code}`).expect(200);
    assert.equal(status.body.status, 'completed');
  });
});

describe('verification', () => {
  test('admin approves and rejects with a reason; decisions are audited', async () => {
    const admin = await adminToken();
    const creator = await signUp('creator');
    await connect(creator.token);

    const list = await api.get('/api/v1/admin/creators?verification=pending').set(bearer(admin)).expect(200);
    assert.equal(list.body.pagination.total, 1);
    assert.equal(list.body.data[0].instagram.username, 'creator_1001');
    assert.equal(list.body.data[0].instagram.accessTokenEnc, undefined);

    const detail = await api.get(`/api/v1/admin/creators/${creator.userId}`).set(bearer(admin)).expect(200);
    assert.equal(detail.body.recentMedia.length, 4);
    assert.ok(!JSON.stringify(detail.body).includes('accessTokenEnc'));

    const noReason = await api
      .patch(`/api/v1/admin/creators/${creator.userId}/verification`)
      .set(bearer(admin))
      .send({ decision: 'reject' })
      .expect(400);
    assert.equal(noReason.body.error.details[0].path, 'reason');

    await api
      .patch(`/api/v1/admin/creators/${creator.userId}/verification`)
      .set(bearer(admin))
      .send({ decision: 'reject', reason: 'Follower count below the minimum' })
      .expect(200);
    const status = await api.get('/api/v1/instagram/status').set(bearer(creator.token)).expect(200);
    assert.equal(status.body.verification.status, 'rejected');
    assert.equal(status.body.verification.reason, 'Follower count below the minimum');

    const approved = await api
      .patch(`/api/v1/admin/creators/${creator.userId}/verification`)
      .set(bearer(admin))
      .send({ decision: 'approve' })
      .expect(200);
    assert.equal(approved.body.profile.verification.status, 'approved');

    const history = await api.get(`/api/v1/admin/creators/${creator.userId}`).set(bearer(admin)).expect(200);
    assert.deepEqual(
      history.body.history.map((h: { action: string }) => h.action),
      ['creator.verification.approved', 'creator.verification.rejected'],
    );
  });

  test('non-admins cannot use verification endpoints', async () => {
    const creator = await signUp('creator');
    await api.get('/api/v1/admin/creators').set(bearer(creator.token)).expect(403);
    await api
      .patch(`/api/v1/admin/creators/${creator.userId}/verification`)
      .set(bearer(creator.token))
      .send({ decision: 'approve' })
      .expect(403);
  });

  test('cannot approve a revoked connection; revoked connections are flagged in the list', async () => {
    const admin = await adminToken();
    const creator = await signUp('creator');
    await connect(creator.token);
    await InstagramConnectionModel.updateOne({ userId: creator.userId }, { $set: { status: 'revoked' } });

    const res = await api
      .patch(`/api/v1/admin/creators/${creator.userId}/verification`)
      .set(bearer(admin))
      .send({ decision: 'approve' })
      .expect(409);
    assert.equal(res.body.error.code, 'INSTAGRAM_NOT_ACTIVE');

    const flagged = await api.get('/api/v1/admin/creators?instagram=revoked').set(bearer(admin)).expect(200);
    assert.equal(flagged.body.pagination.total, 1);
  });

  test('reconnecting keeps approval for the same account but resets it for a different one', async () => {
    const admin = await adminToken();
    const creator = await signUp('creator');
    await connect(creator.token, 'acct-6006');
    await api
      .patch(`/api/v1/admin/creators/${creator.userId}/verification`)
      .set(bearer(admin))
      .send({ decision: 'approve' })
      .expect(200);

    await api.post('/api/v1/instagram/disconnect').set(bearer(creator.token)).expect(204);
    await connect(creator.token, 'acct-6006');
    let profile = await CreatorProfileModel.findOne({ userId: creator.userId }).lean();
    assert.equal(profile?.verification?.status, 'approved');

    await api.post('/api/v1/instagram/disconnect').set(bearer(creator.token)).expect(204);
    await connect(creator.token, 'acct-7007');
    profile = await CreatorProfileModel.findOne({ userId: creator.userId }).lean();
    assert.equal(profile?.verification?.status, 'pending');
  });

  test('manual verification fallback', async () => {
    const admin = await adminToken();
    const creator = await signUp('creator');
    await api
      .post('/api/v1/creators/me/manual-verification')
      .set(bearer(creator.token))
      .send({ instagramHandle: 'not a handle!' })
      .expect(400);

    const res = await api
      .post('/api/v1/creators/me/manual-verification')
      .set(bearer(creator.token))
      .send({ instagramHandle: 'https://www.instagram.com/Asha.Rao/', followersClaimed: 12000 })
      .expect(201);
    assert.equal(res.body.profile.manualVerification.instagramHandle, 'asha.rao');
    assert.equal(res.body.profile.verification.status, 'pending');
    assert.equal(res.body.profile.verification.method, 'manual');

    const search = await api.get('/api/v1/admin/creators?q=asha.rao').set(bearer(admin)).expect(200);
    assert.equal(search.body.pagination.total, 1);

    await api
      .patch(`/api/v1/admin/creators/${creator.userId}/verification`)
      .set(bearer(admin))
      .send({ decision: 'approve' })
      .expect(200);
    const me = await api.get('/api/v1/creators/me').set(bearer(creator.token)).expect(200);
    assert.equal(me.body.profile.verification.status, 'approved');
  });

  test('manual verification is refused once Instagram is connected', async () => {
    const creator = await signUp('creator');
    await connect(creator.token);
    const res = await api
      .post('/api/v1/creators/me/manual-verification')
      .set(bearer(creator.token))
      .send({ instagramHandle: 'asha' })
      .expect(409);
    assert.equal(res.body.error.code, 'INSTAGRAM_ALREADY_CONNECTED');
  });

  test('approving an unverified creator is refused', async () => {
    const admin = await adminToken();
    const creator = await signUp('creator');
    const res = await api
      .patch(`/api/v1/admin/creators/${creator.userId}/verification`)
      .set(bearer(admin))
      .send({ decision: 'approve' })
      .expect(409);
    assert.equal(res.body.error.code, 'NOTHING_TO_REVIEW');
  });
});
