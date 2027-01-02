import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import app from '../../app';
import { clearDatabase, startTestDatabase, stopTestDatabase } from '../../test/helpers';
import { hashPassword } from '../auth/auth.service';
import { AuditLogModel } from '../audit/auditLog.model';
import { NicheModel, ServiceCategoryModel } from '../catalog/catalog.models';
import { ensureCatalogSeeded } from '../catalog/catalog.service';
import { CreatorServiceModel, MAX_SERVICES_PER_CREATOR } from '../services/creatorService.model';
import { UserModel } from '../users/user.model';
import { CreatorProfileModel } from './creatorProfile.model';
import { normalizeCity } from './creatorProfile.service';

const api = request(app);
let phoneCounter = 0;

before(startTestDatabase);
after(stopTestDatabase);
let reelId = '';
beforeEach(async () => {
  await clearDatabase();
  await ensureCatalogSeeded();
  reelId = String((await ServiceCategoryModel.findOne({ slug: 'reel' }))!._id);
});

async function signUp(role: 'creator' | 'buyer'): Promise<{ token: string; userId: string }> {
  const phone = `97${String(10000000 + ++phoneCounter).padStart(8, '0')}`;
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

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const BIO = 'I create honest fashion and travel reels for young Indian audiences, mostly in Hindi and English.';

async function ids() {
  const [fashion, travel, reel, story] = await Promise.all([
    NicheModel.findOne({ slug: 'fashion' }),
    NicheModel.findOne({ slug: 'travel' }),
    ServiceCategoryModel.findOne({ slug: 'reel' }),
    ServiceCategoryModel.findOne({ slug: 'story' }),
  ]);
  return { fashion: String(fashion!._id), travel: String(travel!._id), reel: String(reel!._id), story: String(story!._id) };
}

function addService(token: string, overrides: Record<string, unknown> = {}) {
  return api
    .post('/api/v1/creator-services')
    .set(bearer(token))
    .send({ categoryId: reelId, title: '30s Reel', pricePaise: 2_500_00, deliveryDays: 5, ...overrides });
}

const PNG = Buffer.from('not really a png');
const DETAILS = { email: 'test@example.com', gender: 'female', address: '12 Hill Road, Bandra West', district: 'Mumbai Suburban' };

/** Uploads a profile photo and returns its upload id. */
async function uploadPhoto(token: string): Promise<string> {
  const slot = await api
    .post('/api/v1/uploads/images')
    .set(bearer(token))
    .send({ purpose: 'creator_photo', fileName: 'me.png', contentType: 'image/png', sizeBytes: PNG.length })
    .expect(201);
  const url = new URL(slot.body.target.url);
  await api.put(url.pathname + url.search).set('Content-Type', 'image/png').send(PNG).expect(200);
  return slot.body.upload.id;
}

/** Fills every checklist item: profile fields, one service and a pending manual verification. */
async function completeProfile(token: string) {
  const { fashion } = await ids();
  await api
    .put('/api/v1/creators/me')
    .set(bearer(token))
    .send({ ...DETAILS, photoUploadId: await uploadPhoto(token), bio: BIO, nicheIds: [fashion], city: 'mumbai', state: 'Maharashtra', languages: ['Hindi', 'English'] })
    .expect(200);
  await addService(token).expect(201);
  await api.post('/api/v1/creators/me/manual-verification').set(bearer(token)).send({ instagramHandle: '@test.creator' }).expect(201);
}

async function approveVerification(admin: string, userId: string) {
  await api.patch(`/api/v1/admin/creators/${userId}/verification`).set(bearer(admin)).send({ decision: 'approve' }).expect(200);
}

describe('catalog', () => {
  test('public catalog lists seeded niches, categories, languages and states', async () => {
    const res = await api.get('/api/v1/catalog').expect(200);
    assert.ok(res.body.niches.some((n: { slug: string }) => n.slug === 'fashion'));
    const reel = res.body.serviceCategories.find((c: { slug: string }) => c.slug === 'reel');
    assert.equal(reel.minPricePaise, 500_00);
    assert.ok(res.body.languages.includes('Hindi'));
    assert.ok(res.body.states.includes('Karnataka'));
  });

  test('seeding is idempotent and keeps admin edits', async () => {
    await NicheModel.updateOne({ slug: 'fashion' }, { $set: { name: 'Fashion & Style', active: false } });
    await ensureCatalogSeeded();
    const fashion = await NicheModel.findOne({ slug: 'fashion' });
    assert.equal(fashion!.name, 'Fashion & Style');
    assert.equal(fashion!.active, false);
    assert.equal(await NicheModel.countDocuments({ slug: 'fashion' }), 1);
    const res = await api.get('/api/v1/catalog').expect(200);
    assert.ok(!res.body.niches.some((n: { slug: string }) => n.slug === 'fashion'), 'inactive niches are hidden');
  });

  test('admins manage niches and categories; others cannot', async () => {
    const admin = await adminToken();
    const creator = await signUp('creator');
    await api.post('/api/v1/admin/catalog/niches').set(bearer(creator.token)).send({ slug: 'x', name: 'X niche' }).expect(403);

    const created = await api.post('/api/v1/admin/catalog/niches').set(bearer(admin)).send({ slug: 'cricket', name: 'Cricket' }).expect(201);
    await api.post('/api/v1/admin/catalog/niches').set(bearer(admin)).send({ slug: 'cricket', name: 'Again' }).expect(409);
    await api.patch(`/api/v1/admin/catalog/niches/${created.body.niche.id}`).set(bearer(admin)).send({ active: false }).expect(200);

    const { story } = await ids();
    const bad = await api
      .patch(`/api/v1/admin/catalog/service-categories/${story}`)
      .set(bearer(admin))
      .send({ minPricePaise: 9_00_000_00 })
      .expect(400);
    assert.equal(bad.body.error.details[0].path, 'maxPricePaise');
    await api
      .post('/api/v1/admin/catalog/service-categories')
      .set(bearer(admin))
      .send({ slug: 'yt-short', name: 'Short video', minPricePaise: 100_00, maxPricePaise: 50_00, })
      .expect(400);
    assert.equal(await AuditLogModel.countDocuments({ action: /^catalog\./ }), 2);
  });
});

describe('creator profile', () => {
  test('a new creator gets an empty draft with a checklist and is not public', async () => {
    const { token } = await signUp('creator');
    const res = await api.get('/api/v1/creators/me').set(bearer(token)).expect(200);
    assert.equal(res.body.profile.review.status, 'draft');
    assert.equal(res.body.completion.percent, 0);
    assert.equal(res.body.completion.ready, false);
    assert.equal(res.body.visibility.public, false);
    assert.ok(res.body.visibility.reasons.length >= 3);
  });

  test('updates are validated and normalised', async () => {
    const { token } = await signUp('creator');
    const { fashion, travel } = await ids();
    const res = await api
      .put('/api/v1/creators/me')
      .set(bearer(token))
      .send({ bio: BIO, nicheIds: [fashion, travel, fashion], city: '  new   delhi ', state: 'Delhi', languages: ['Hindi', 'Hindi'] })
      .expect(200);
    assert.equal(res.body.profile.city, 'New Delhi');
    assert.deepEqual(res.body.profile.languages, ['Hindi']);
    assert.equal(res.body.profile.nicheIds.length, 2);
    assert.deepEqual(res.body.niches.map((n: { slug: string }) => n.slug).sort(), ['fashion', 'travel']);
    assert.equal(res.body.completion.items.find((i: { key: string }) => i.key === 'location').done, true);

    const invalid = [
      { state: 'Atlantis' },
      { languages: ['Klingon'] },
      { nicheIds: ['not-an-id'] },
      { nicheIds: [fashion, travel, String((await NicheModel.findOne({ slug: 'food' }))!._id), String((await NicheModel.findOne({ slug: 'tech' }))!._id)] },
      { city: '12345' },
      { bio: 'x'.repeat(1001) },
      { verification: { status: 'approved' } }, // not an editable field
      {},
    ];
    for (const body of invalid) {
      const bad = await api.put('/api/v1/creators/me').set(bearer(token)).send(body).expect(400);
      assert.equal(bad.body.error.code, 'VALIDATION_ERROR', JSON.stringify(body));
    }

    await NicheModel.updateOne({ slug: 'travel' }, { $set: { active: false } });
    const inactive = await api.put('/api/v1/creators/me').set(bearer(token)).send({ nicheIds: [travel] }).expect(400);
    assert.equal(inactive.body.error.details[0].path, 'nicheIds');
  });

  test('a profile photo is uploaded, replaced and removed; the storage key stays private', async () => {
    const { token } = await signUp('creator');
    const put = (body: object) => api.put('/api/v1/creators/me').set(bearer(token)).send(body);
    const fetchPhoto = (url: string) => api.get(new URL(url).pathname + new URL(url).search);

    const first = await uploadPhoto(token);
    const saved = await put({ photoUploadId: first }).expect(200);
    assert.equal(saved.body.profile.photo, undefined);
    await fetchPhoto(saved.body.profile.photoUrl).expect(200);
    await put({ photoUploadId: first }).expect(400);
    assert.ok((await put({ bio: BIO }).expect(200)).body.profile.photoUrl, 'kept when not mentioned');

    const replaced = await put({ photoUploadId: await uploadPhoto(token) }).expect(200);
    await fetchPhoto(saved.body.profile.photoUrl).expect(404);
    await fetchPhoto(replaced.body.profile.photoUrl).expect(200);
    assert.equal((await put({ photoUploadId: null }).expect(200)).body.profile.photoUrl, undefined);

    const buyer = await signUp('buyer');
    const slot = (t: string, purpose: string) =>
      api.post('/api/v1/uploads/images').set(bearer(t)).send({ purpose, fileName: 'a.png', contentType: 'image/png', sizeBytes: 5 });
    await slot(buyer.token, 'creator_photo').expect(403);
    await slot(token, 'brand_logo').expect(403);
    await put({ photoUploadId: 'nope' }).expect(400);
  });

  test('buyers and admins cannot use the creator profile endpoints', async () => {
    const buyer = await signUp('buyer');
    await api.get('/api/v1/creators/me').set(bearer(buyer.token)).expect(403);
    await api.put('/api/v1/creators/me').set(bearer(buyer.token)).send({ bio: BIO }).expect(403);
    const admin = await adminToken();
    await api.get('/api/v1/creators/me').set(bearer(admin)).expect(403);
  });

  test('submission requires a complete profile and cannot repeat', async () => {
    const { token } = await signUp('creator');
    const incomplete = await api.post('/api/v1/creators/me/submit').set(bearer(token)).expect(400);
    assert.equal(incomplete.body.error.code, 'PROFILE_INCOMPLETE');
    assert.deepEqual(
      incomplete.body.error.details.map((d: { path: string }) => d.path),
      ['details', 'bio', 'niches', 'location', 'languages', 'services', 'instagram'],
    );

    await completeProfile(token);
    const submitted = await api.post('/api/v1/creators/me/submit').set(bearer(token)).expect(200);
    assert.equal(submitted.body.profile.review.status, 'submitted');
    assert.equal(submitted.body.completion.percent, 100);
    await api.post('/api/v1/creators/me/submit').set(bearer(token)).expect(409);
    assert.equal(await AuditLogModel.countDocuments({ action: 'creator.profile.submitted' }), 1);
  });

  test('normalizeCity handles separators', () => {
    assert.equal(normalizeCity("  port   blair "), 'Port Blair');
    assert.equal(normalizeCity('THIRUVANANTHAPURAM'), 'Thiruvananthapuram');
    assert.equal(normalizeCity('navi-mumbai'), 'Navi-Mumbai');
  });
});

describe('creator services', () => {
  test('creates, lists, updates, pauses and archives services', async () => {
    const { token } = await signUp('creator');
    const created = await addService(token, { description: 'One 30 second reel', revisionsIncluded: 2 }).expect(201);
    const id = created.body.service.id;
    assert.equal(created.body.service.pricePaise, 2_500_00);
    assert.equal(created.body.service.status, 'active');

    const list = await api.get('/api/v1/creator-services/mine').set(bearer(token)).expect(200);
    assert.equal(list.body.data.length, 1);
    assert.equal(list.body.data[0].category.slug, 'reel');

    const updated = await api.put(`/api/v1/creator-services/${id}`).set(bearer(token)).send({ pricePaise: 3_000_00, deliveryDays: 7 }).expect(200);
    assert.equal(updated.body.service.pricePaise, 3_000_00);

    await api.patch(`/api/v1/creator-services/${id}/status`).set(bearer(token)).send({ status: 'paused' }).expect(200);
    const me = await api.get('/api/v1/creators/me').set(bearer(token)).expect(200);
    assert.equal(me.body.activeServices, 0);
    await api.patch(`/api/v1/creator-services/${id}/status`).set(bearer(token)).send({ status: 'archived' }).expect(400);

    await api.delete(`/api/v1/creator-services/${id}`).set(bearer(token)).expect(204);
    const after = await api.get('/api/v1/creator-services/mine').set(bearer(token)).expect(200);
    assert.equal(after.body.data.length, 0);
    assert.equal((await CreatorServiceModel.findById(id))!.status, 'archived', 'archived, not deleted');
    await api.put(`/api/v1/creator-services/${id}`).set(bearer(token)).send({ title: 'Back again' }).expect(404);
    assert.equal(await AuditLogModel.countDocuments({ action: /^creator\.service\./ }), 4);
  });

  test('validates prices, delivery times and category limits', async () => {
    const { token } = await signUp('creator');
    const { story } = await ids();
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ pricePaise: 2500.5 }, 'pricePaise'],
      [{ pricePaise: '2500' }, 'pricePaise'],
      [{ pricePaise: 99_00 }, 'pricePaise'], // below platform minimum
      [{ pricePaise: 400_00 }, 'pricePaise'], // below the Reel category minimum of ₹500
      [{ deliveryDays: 0 }, 'deliveryDays'],
      [{ deliveryDays: 61 }, 'deliveryDays'],
      [{ title: 'ab' }, 'title'],
      [{ categoryId: '000000000000000000000000' }, 'categoryId'],
      [{ categoryId: story, pricePaise: 6_00_000_00 }, 'pricePaise'], // above the Story maximum
    ];
    for (const [overrides, path] of cases) {
      const res = await addService(token, overrides).expect(400);
      assert.equal(res.body.error.details[0].path, path, JSON.stringify(overrides));
    }
    const reelCategory = await ServiceCategoryModel.findOne({ slug: 'reel' });
    reelCategory!.active = false;
    await reelCategory!.save();
    await addService(token).expect(400);
  });

  test('creators only see and change their own services; buyers are blocked', async () => {
    const a = await signUp('creator');
    const b = await signUp('creator');
    const buyer = await signUp('buyer');
    const created = await addService(a.token).expect(201);
    const id = created.body.service.id;

    await api.put(`/api/v1/creator-services/${id}`).set(bearer(b.token)).send({ title: 'Stolen' }).expect(404);
    await api.delete(`/api/v1/creator-services/${id}`).set(bearer(b.token)).expect(404);
    const bList = await api.get('/api/v1/creator-services/mine').set(bearer(b.token)).expect(200);
    assert.equal(bList.body.data.length, 0);
    await addService(buyer.token).expect(403);
    await api.get('/api/v1/creator-services/mine').expect(401);
  });

  test(`limits a creator to ${MAX_SERVICES_PER_CREATOR} services`, async () => {
    const { token, userId } = await signUp('creator');
    await CreatorServiceModel.insertMany(
      Array.from({ length: MAX_SERVICES_PER_CREATOR }, (_, i) => ({ creatorId: userId, categoryId: reelId, title: `Reel ${i}`, pricePaise: 1_000_00, deliveryDays: 3 })),
    );
    const res = await addService(token).expect(409);
    assert.equal(res.body.error.code, 'SERVICE_LIMIT_REACHED');
  });
});

describe('admin profile moderation', () => {
  test('approve needs verified Instagram; approved creators become public', async () => {
    const admin = await adminToken();
    const creator = await signUp('creator');
    await completeProfile(creator.token);
    await api.post('/api/v1/creators/me/submit').set(bearer(creator.token)).expect(200);

    const early = await api.patch(`/api/v1/admin/creators/${creator.userId}/status`).set(bearer(admin)).send({ action: 'approve' }).expect(409);
    assert.equal(early.body.error.code, 'VERIFICATION_NOT_APPROVED');

    await approveVerification(admin, creator.userId);
    const approved = await api.patch(`/api/v1/admin/creators/${creator.userId}/status`).set(bearer(admin)).send({ action: 'approve' }).expect(200);
    assert.equal(approved.body.profile.review.status, 'approved');

    const me = await api.get('/api/v1/creators/me').set(bearer(creator.token)).expect(200);
    assert.equal(me.body.visibility.public, true);
    assert.deepEqual(me.body.visibility.reasons, []);

    // Pausing the only service hides the creator again
    const services = await api.get('/api/v1/creator-services/mine').set(bearer(creator.token)).expect(200);
    await api.patch(`/api/v1/creator-services/${services.body.data[0].id}/status`).set(bearer(creator.token)).send({ status: 'paused' }).expect(200);
    const hidden = await api.get('/api/v1/creators/me').set(bearer(creator.token)).expect(200);
    assert.equal(hidden.body.visibility.public, false);

    const detail = await api.get(`/api/v1/admin/creators/${creator.userId}`).set(bearer(admin)).expect(200);
    assert.equal(detail.body.services.length, 1);
    assert.equal(detail.body.niches[0].slug, 'fashion');
    assert.equal(detail.body.visibility.public, false);
    assert.ok(detail.body.history.some((h: { action: string }) => h.action === 'creator.profile.approved'));
  });

  test('request changes and reject need a reason; the creator can resubmit', async () => {
    const admin = await adminToken();
    const creator = await signUp('creator');
    await completeProfile(creator.token);
    await api.post('/api/v1/creators/me/submit').set(bearer(creator.token)).expect(200);

    const noReason = await api.patch(`/api/v1/admin/creators/${creator.userId}/status`).set(bearer(admin)).send({ action: 'request_changes' }).expect(400);
    assert.equal(noReason.body.error.details[0].path, 'reason');
    await api.patch(`/api/v1/admin/creators/${creator.userId}/status`).set(bearer(admin)).send({ action: 'nope' }).expect(400);

    const changes = await api
      .patch(`/api/v1/admin/creators/${creator.userId}/status`)
      .set(bearer(admin))
      .send({ action: 'request_changes', reason: 'Please describe your audience in the bio' })
      .expect(200);
    assert.equal(changes.body.profile.review.status, 'changes_requested');
    const me = await api.get('/api/v1/creators/me').set(bearer(creator.token)).expect(200);
    assert.equal(me.body.profile.review.reason, 'Please describe your audience in the bio');

    const resubmitted = await api.post('/api/v1/creators/me/submit').set(bearer(creator.token)).expect(200);
    assert.equal(resubmitted.body.profile.review.status, 'submitted');
    assert.equal(resubmitted.body.profile.review.reason, undefined);

    await api.patch(`/api/v1/admin/creators/${creator.userId}/status`).set(bearer(admin)).send({ action: 'reject', reason: 'Not a fit for the platform' }).expect(200);
    // Cannot suspend or reject a rejected profile
    await api.patch(`/api/v1/admin/creators/${creator.userId}/status`).set(bearer(admin)).send({ action: 'suspend', reason: 'Policy breach' }).expect(409);
    await api.patch(`/api/v1/admin/creators/${creator.userId}/status`).set(bearer(admin)).send({ action: 'reject', reason: 'Again please' }).expect(409);

    const actions = (await AuditLogModel.find({ action: /^creator\.profile\.(changes_requested|rejected)$/ })).map((a) => a.action);
    assert.deepEqual(actions.sort(), ['creator.profile.changes_requested', 'creator.profile.rejected']);
  });

  test('edits after approval are flagged; suspend and reinstate work', async () => {
    const admin = await adminToken();
    const creator = await signUp('creator');
    await completeProfile(creator.token);
    await api.post('/api/v1/creators/me/submit').set(bearer(creator.token)).expect(200);
    await approveVerification(admin, creator.userId);
    await api.patch(`/api/v1/admin/creators/${creator.userId}/status`).set(bearer(admin)).send({ action: 'approve' }).expect(200);

    // Re-approving without changes is refused
    await api.patch(`/api/v1/admin/creators/${creator.userId}/status`).set(bearer(admin)).send({ action: 'approve' }).expect(409);

    const edited = await api.put('/api/v1/creators/me').set(bearer(creator.token)).send({ city: 'Pune' }).expect(200);
    assert.equal(edited.body.profile.review.status, 'approved');
    assert.equal(edited.body.profile.review.changedSinceApproval, true);

    const flagged = await api.get('/api/v1/admin/creators?changed=true').set(bearer(admin)).expect(200);
    assert.equal(flagged.body.data.length, 1);
    await api.patch(`/api/v1/admin/creators/${creator.userId}/status`).set(bearer(admin)).send({ action: 'approve' }).expect(200);
    const profile = await CreatorProfileModel.findOne({ userId: creator.userId });
    assert.equal(profile!.review!.changedSinceApproval, false);

    await api.patch(`/api/v1/admin/creators/${creator.userId}/status`).set(bearer(admin)).send({ action: 'suspend', reason: 'Fake engagement reported' }).expect(200);
    const suspended = await api.get('/api/v1/creators/me').set(bearer(creator.token)).expect(200);
    assert.equal(suspended.body.visibility.public, false);
    assert.ok(suspended.body.visibility.reasons.includes('Your profile is suspended'));
    await api.post('/api/v1/creators/me/submit').set(bearer(creator.token)).expect(403);

    await api.patch(`/api/v1/admin/creators/${creator.userId}/status`).set(bearer(admin)).send({ action: 'approve' }).expect(200);
    const back = await api.get('/api/v1/creators/me').set(bearer(creator.token)).expect(200);
    assert.equal(back.body.visibility.public, true);
  });

  test('cannot moderate a draft; list filters by profile status', async () => {
    const admin = await adminToken();
    const draft = await signUp('creator');
    const ready = await signUp('creator');
    await completeProfile(ready.token);
    await api.post('/api/v1/creators/me/submit').set(bearer(ready.token)).expect(200);

    await api.patch(`/api/v1/admin/creators/${draft.userId}/status`).set(bearer(admin)).send({ action: 'approve' }).expect(409);
    const creatorTry = await signUp('creator');
    await api.patch(`/api/v1/admin/creators/${ready.userId}/status`).set(bearer(creatorTry.token)).send({ action: 'approve' }).expect(403);

    const submitted = await api.get('/api/v1/admin/creators?profile=submitted').set(bearer(admin)).expect(200);
    assert.equal(submitted.body.data.length, 1);
    assert.equal(submitted.body.data[0].id, ready.userId);
    assert.equal(submitted.body.data[0].activeServices, 1);
    assert.equal(submitted.body.data[0].city, 'Mumbai');
    const all = await api.get('/api/v1/admin/creators').set(bearer(admin)).expect(200);
    assert.equal(all.body.data[0].id, ready.userId, 'waiting creators come first');
    const drafts = await api.get('/api/v1/admin/creators?profile=draft').set(bearer(admin)).expect(200);
    assert.equal(drafts.body.data.length, 2);
  });
});
