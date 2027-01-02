import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { Types } from 'mongoose';
import app from '../../app';
import { clearDatabase, startTestDatabase, stopTestDatabase } from '../../test/helpers';
import { NicheModel, ServiceCategoryModel } from '../catalog/catalog.models';
import { ensureCatalogSeeded } from '../catalog/catalog.service';
import { CreatorProfileModel } from '../creators/creatorProfile.model';
import { getVisibility } from '../creators/creatorProfile.service';
import { InstagramConnectionModel, type ConnectionStatus } from '../instagram/instagramConnection.model';
import { InstagramMediaSnapshotModel } from '../instagram/instagramSnapshots.model';
import { CreatorServiceModel } from '../services/creatorService.model';
import { UserModel } from '../users/user.model';

const api = request(app);

before(startTestDatabase);
after(stopTestDatabase);

let catalog: { fashion: Types.ObjectId; travel: Types.ObjectId; food: Types.ObjectId; reel: Types.ObjectId; story: Types.ObjectId };
beforeEach(async () => {
  await clearDatabase();
  await ensureCatalogSeeded();
  const [fashion, travel, food, reel, story] = await Promise.all([
    NicheModel.findOne({ slug: 'fashion' }),
    NicheModel.findOne({ slug: 'travel' }),
    NicheModel.findOne({ slug: 'food' }),
    ServiceCategoryModel.findOne({ slug: 'reel' }),
    ServiceCategoryModel.findOne({ slug: 'story' }),
  ]);
  catalog = { fashion: fashion!._id, travel: travel!._id, food: food!._id, reel: reel!._id, story: story!._id };
});

let counter = 0;

interface CreatorOptions {
  name?: string;
  userStatus?: 'pending' | 'active' | 'suspended';
  review?: 'draft' | 'submitted' | 'approved' | 'changes_requested' | 'rejected' | 'suspended';
  verification?: 'unverified' | 'pending' | 'approved' | 'rejected';
  method?: 'instagram_oauth' | 'manual';
  /** Instagram connection status; null for none */
  connection?: ConnectionStatus | null;
  followers?: number;
  engagementRateBp?: number;
  city?: string;
  state?: string;
  languages?: string[];
  niches?: Types.ObjectId[];
  /** Active services as [category, price in paise] */
  services?: Array<[Types.ObjectId, number]>;
  pausedServices?: Array<[Types.ObjectId, number]>;
  username?: string;
}

/** Creates a creator directly in the database. Defaults produce a listed creator verified through Instagram. */
async function makeCreator(options: CreatorOptions = {}) {
  const n = ++counter;
  const method = options.method ?? 'instagram_oauth';
  const user = await UserModel.create({
    role: 'creator',
    status: options.userStatus ?? 'active',
    name: options.name ?? `Creator ${n}`,
    phone: `+9198${String(10000000 + n)}`,
    email: `creator${n}@example.test`,
  });
  const connection = options.connection === undefined ? (method === 'instagram_oauth' ? 'active' : null) : options.connection;
  const username = options.username ?? `creator.${n}`;
  await CreatorProfileModel.create({
    userId: user._id,
    bio: `Creator ${n} makes honest short videos about everyday life for Indian audiences.`,
    nicheIds: options.niches ?? [catalog.fashion],
    city: options.city ?? 'Mumbai',
    state: options.state ?? 'Maharashtra',
    languages: options.languages ?? ['Hindi', 'English'],
    review: { status: options.review ?? 'approved' },
    verification: { status: options.verification ?? 'approved', method, igUserId: connection ? `ig-${n}` : undefined },
    ...(method === 'manual'
      ? { manualVerification: { instagramHandle: username, followersClaimed: options.followers ?? 20_000, submittedAt: new Date() } }
      : {}),
  });
  if (connection) {
    await InstagramConnectionModel.create({
      userId: user._id,
      provider: 'mock',
      status: connection,
      igUserId: `ig-${n}`,
      username,
      followersCount: options.followers ?? 20_000,
      engagementRateBp: options.engagementRateBp ?? 300,
      accessTokenEnc: 'secret-token',
      lastSyncedAt: new Date(),
    });
  }
  const services = options.services ?? [[catalog.reel, 5_000_00]];
  await CreatorServiceModel.insertMany([
    ...services.map(([categoryId, pricePaise], i) => ({
      creatorId: user._id, categoryId, title: `Service ${i + 1}`, pricePaise, deliveryDays: 5, status: 'active',
    })),
    ...(options.pausedServices ?? []).map(([categoryId, pricePaise], i) => ({
      creatorId: user._id, categoryId, title: `Paused ${i + 1}`, pricePaise, deliveryDays: 5, status: 'paused',
    })),
  ]);
  return String(user._id);
}

async function listedIds(query: Record<string, string | number> = {}): Promise<string[]> {
  const res = await api.get('/api/v1/discovery/creators').query(query).expect(200);
  return res.body.data.map((c: { id: string }) => c.id);
}

/** What the creator dashboard says, for comparing with discovery. */
async function dashboardSaysPublic(userId: string): Promise<boolean> {
  const [profile, user, active, connection] = await Promise.all([
    CreatorProfileModel.findOne({ userId }),
    UserModel.findById(userId),
    CreatorServiceModel.countDocuments({ creatorId: userId, status: 'active' }),
    InstagramConnectionModel.findOne({ userId }),
  ]);
  return getVisibility(profile!, user!.status, active, connection?.status).public;
}

describe('who is listed', () => {
  const cases: Array<[string, CreatorOptions, boolean]> = [
    ['approved, verified through Instagram, connected', {}, true],
    ['approved, verified manually, never connected', { method: 'manual' }, true],
    ['account suspended', { userStatus: 'suspended' }, false],
    ['account pending', { userStatus: 'pending' }, false],
    ['profile submitted, not yet approved', { review: 'submitted' }, false],
    ['profile suspended', { review: 'suspended' }, false],
    ['profile changes requested', { review: 'changes_requested' }, false],
    ['Instagram verification pending', { verification: 'pending' }, false],
    ['Instagram verification rejected', { verification: 'rejected' }, false],
    ['Instagram connection revoked', { connection: 'revoked' }, false],
    ['Instagram connection expired', { connection: 'expired' }, false],
    ['Instagram disconnected by the creator', { connection: 'disconnected' }, false],
    // The paused service's category is filled in below, once the catalog exists
    ['no active services, only a paused one', { services: [], pausedServices: [] }, false],
  ];

  for (const [label, options, expected] of cases) {
    test(`${label}: ${expected ? 'listed' : 'hidden'}, and the dashboard agrees`, async () => {
      const id = await makeCreator(options.pausedServices ? { ...options, pausedServices: [[catalog.reel, 5_000_00]] } : options);
      assert.equal((await listedIds()).includes(id), expected);
      assert.equal(await dashboardSaysPublic(id), expected);
      await api.get(`/api/v1/discovery/creators/${id}`).expect(expected ? 200 : 404);
    });
  }

  test('the dashboard explains a broken Instagram connection', async () => {
    const id = await makeCreator({ connection: 'revoked' });
    const [profile, user] = await Promise.all([CreatorProfileModel.findOne({ userId: id }), UserModel.findById(id)]);
    const visibility = getVisibility(profile!, user!.status, 1, 'revoked');
    assert.deepEqual(visibility.reasons, ['Your Instagram connection has stopped working; reconnect it to appear to brands again']);
  });
});

describe('GET /discovery/creators', () => {
  test('needs no sign-in and never exposes contact details, ids or tokens', async () => {
    const id = await makeCreator({ name: 'Priya Sharma', username: 'priya.styles' });
    const res = await api.get('/api/v1/discovery/creators').expect(200);
    assert.equal(res.headers['cache-control'], 'public, max-age=30');
    assert.equal(res.body.data.length, 1);
    const card = res.body.data[0];
    assert.equal(card.id, id);
    assert.equal(card.name, 'Priya Sharma');
    assert.deepEqual(card.niches, [{ slug: 'fashion', name: 'Fashion' }]);
    assert.deepEqual(card.serviceCategories, [{ slug: 'reel', name: 'Instagram Reel' }]);
    // Listed price: ₹5,000 plus the 15% platform fee, shown as one price
    assert.equal(card.startingPricePaise, 5_750_00);
    assert.equal(card.activeServices, 1);
    assert.deepEqual(card.instagram, {
      source: 'instagram',
      followersCount: 20_000,
      engagementRateBp: 300,
    });
    const raw = JSON.stringify(res.body);
    for (const secret of ['priya.styles', 'instagram.com', '+9198', '@example.test', 'secret-token', 'ig-', 'igUserId', 'userId', 'review', 'verification', 'fee']) {
      assert.ok(!raw.includes(secret), `response leaks ${secret}`);
    }
    assert.deepEqual(res.body.pagination, { page: 1, limit: 24, total: 1, totalPages: 1 });
  });

  test('shows the uploaded photo but never the private registration details', async () => {
    const id = await makeCreator();
    await CreatorProfileModel.updateOne({ userId: id }, {
      $set: {
        photo: { key: `images/creator_photo/${id}/a.png`, name: 'me.png', contentType: 'image/png' },
        gender: 'female', address: '12 Hill Road', district: 'Thane District', contactEmail: 'private@example.org',
      },
    });
    const [list, one] = await Promise.all([api.get('/api/v1/discovery/creators').expect(200), api.get(`/api/v1/discovery/creators/${id}`).expect(200)]);
    assert.match(list.body.data[0].instagram.profilePictureUrl, /creator_photo/);
    assert.match(one.body.creator.instagram.profilePictureUrl, /creator_photo/);
    for (const raw of [JSON.stringify(list.body), JSON.stringify(one.body)]) {
      for (const secret of ['female', '12 Hill Road', 'Thane District', 'private@example.org']) assert.ok(!raw.includes(secret), `response leaks ${secret}`);
    }
  });

  test('manually verified creators show the checked follower count', async () => {
    await makeCreator({ method: 'manual', username: 'manual.maya', followers: 45_000 });
    const [card] = (await api.get('/api/v1/discovery/creators').expect(200)).body.data;
    assert.deepEqual(card.instagram, {
      source: 'manual',
      followersCount: 45_000,
    });
  });

  test('filters by niche, city, state and language', async () => {
    const travelDelhi = await makeCreator({ niches: [catalog.travel], city: 'New Delhi', state: 'Delhi', languages: ['Hindi'] });
    const fashionMumbai = await makeCreator({ niches: [catalog.fashion, catalog.food], languages: ['Marathi', 'English'] });

    assert.deepEqual(await listedIds({ niche: 'travel' }), [travelDelhi]);
    assert.deepEqual(await listedIds({ niche: 'food' }), [fashionMumbai]);
    assert.deepEqual(await listedIds({ niche: 'no-such-niche' }), []);
    assert.deepEqual(await listedIds({ city: 'new delhi' }), [travelDelhi]);
    assert.deepEqual(await listedIds({ city: 'Delhi' }), [], 'city matches whole names only');
    assert.deepEqual(await listedIds({ state: 'Maharashtra' }), [fashionMumbai]);
    assert.deepEqual(await listedIds({ language: 'Marathi' }), [fashionMumbai]);
  });

  test('a deactivated niche matches nothing and is left off cards', async () => {
    await makeCreator({ niches: [catalog.travel, catalog.fashion] });
    await NicheModel.updateOne({ _id: catalog.travel }, { active: false });
    assert.deepEqual(await listedIds({ niche: 'travel' }), []);
    const [card] = (await api.get('/api/v1/discovery/creators').expect(200)).body.data;
    assert.deepEqual(card.niches, [{ slug: 'fashion', name: 'Fashion' }]);
  });

  test('category and price filters apply to the same service, and set the starting price', async () => {
    // Reel ₹8,000 and story ₹1,500
    const both = await makeCreator({ services: [[catalog.reel, 8_000_00], [catalog.story, 1_500_00]] });
    // Reel only, ₹3,000
    const cheapReel = await makeCreator({ services: [[catalog.reel, 3_000_00]] });

    assert.deepEqual((await listedIds({ category: 'story' })).sort(), [both]);
    // A reel under ₹5,000: the story is cheap but is not a reel
    assert.deepEqual(await listedIds({ category: 'reel', maxPricePaise: 5_000_00 }), [cheapReel]);
    assert.deepEqual((await listedIds({ minPricePaise: 5_000_00 })), [both]);

    // Prices are listed with the 15% fee included, and filters use listed prices
    const res = await api.get('/api/v1/discovery/creators').query({ category: 'reel', sort: 'price_asc' }).expect(200);
    assert.deepEqual(
      res.body.data.map((c: { id: string; startingPricePaise: number }) => [c.id, c.startingPricePaise]),
      [[cheapReel, 3_450_00], [both, 9_200_00]],
    );
    const unfiltered = (await api.get('/api/v1/discovery/creators').query({ sort: 'price_asc' }).expect(200)).body.data;
    assert.deepEqual(unfiltered.map((c: { startingPricePaise: number }) => c.startingPricePaise), [1_725_00, 3_450_00]);
    assert.deepEqual(await listedIds({ category: 'reel', maxPricePaise: 3_450_00 }), [cheapReel]);
    assert.deepEqual(await listedIds({ category: 'reel', maxPricePaise: 3_449_99 }), []);
    assert.deepEqual(await listedIds({ category: 'reel', minPricePaise: 3_450_01 }), [both]);
  });

  test('paused services neither list a creator nor set the price', async () => {
    const id = await makeCreator({ services: [[catalog.reel, 9_000_00]], pausedServices: [[catalog.story, 1_000_00]] });
    assert.deepEqual(await listedIds({ category: 'story' }), []);
    const [card] = (await api.get('/api/v1/discovery/creators').expect(200)).body.data;
    assert.equal(card.id, id);
    assert.equal(card.startingPricePaise, 10_350_00);
    assert.equal(card.activeServices, 1);
  });

  test('filters by followers, using the synced or checked count', async () => {
    const big = await makeCreator({ followers: 250_000 });
    const manualMid = await makeCreator({ method: 'manual', followers: 60_000 });
    await makeCreator({ followers: 5_000 });

    assert.deepEqual(await listedIds({ minFollowers: 100_000 }), [big]);
    assert.deepEqual(await listedIds({ minFollowers: 10_000, maxFollowers: 100_000 }), [manualMid]);
  });

  test('searches name, city and niche name, but never the Instagram username', async () => {
    const priya = await makeCreator({ name: 'Priya Sharma', username: 'priya.styles' });
    const rohan = await makeCreator({ name: 'Rohan Mehta', username: 'rohan.eats', niches: [catalog.food], city: 'Pune' });
    const manual = await makeCreator({ name: 'Asha', method: 'manual', username: 'asha.travels', niches: [catalog.travel] });

    assert.deepEqual(await listedIds({ q: 'sharma' }), [priya]);
    assert.deepEqual(await listedIds({ q: '@rohan.eats' }), []);
    assert.deepEqual(await listedIds({ q: 'asha.trav' }), []);
    assert.deepEqual(await listedIds({ q: 'asha' }), [manual]);
    assert.deepEqual(await listedIds({ q: 'pune' }), [rohan]);
    assert.deepEqual(await listedIds({ q: 'Food' }), [rohan]);
    assert.deepEqual(await listedIds({ q: '.*' }), [], 'the search text is not a regular expression');
  });

  test('sorts by followers (default), engagement, price and newest, with stable pages', async () => {
    const a = await makeCreator({ followers: 10_000, engagementRateBp: 900, services: [[catalog.reel, 7_000_00]] });
    const b = await makeCreator({ followers: 90_000, engagementRateBp: 200, services: [[catalog.reel, 2_000_00]] });
    const c = await makeCreator({ method: 'manual', followers: 50_000, services: [[catalog.reel, 4_000_00]] });

    assert.deepEqual(await listedIds(), [b, c, a]);
    assert.deepEqual(await listedIds({ sort: 'engagement' }), [a, b, c], 'creators without engagement data come last');
    assert.deepEqual(await listedIds({ sort: 'price_asc' }), [b, c, a]);
    assert.deepEqual(await listedIds({ sort: 'price_desc' }), [a, c, b]);
    assert.deepEqual(await listedIds({ sort: 'newest' }), [c, b, a]);

    const page2 = await api.get('/api/v1/discovery/creators').query({ limit: 2, page: 2 }).expect(200);
    assert.deepEqual(page2.body.data.map((x: { id: string }) => x.id), [a]);
    assert.deepEqual(page2.body.pagination, { page: 2, limit: 2, total: 3, totalPages: 2 });
  });

  test('ignores empty parameters and rejects invalid ones', async () => {
    const id = await makeCreator();
    assert.deepEqual(await listedIds({ q: '', city: '', niche: '', minPricePaise: '' }), [id]);

    for (const query of [
      { sort: 'random' },
      { limit: 500 },
      { minPricePaise: 'cheap' },
      { minPricePaise: 5_000_00, maxPricePaise: 1_000_00 },
      { minFollowers: 10, maxFollowers: 5 },
      { state: 'Atlantis' },
      { language: 'Klingon' },
    ]) {
      const res = await api.get('/api/v1/discovery/creators').query(query).expect(400);
      assert.equal(res.body.error.code, 'VALIDATION_ERROR', JSON.stringify(query));
    }
  });
});

describe('GET /discovery/creators/:id', () => {
  test('returns the public profile, active services cheapest first and recent posts', async () => {
    const id = await makeCreator({
      name: 'Priya Sharma',
      username: 'priya.styles',
      services: [[catalog.reel, 8_000_00], [catalog.story, 1_500_00]],
      pausedServices: [[catalog.reel, 100_00]],
    });
    const connection = (await InstagramConnectionModel.findOne({ userId: id }))!;
    await InstagramMediaSnapshotModel.create({
      userId: id,
      connectionId: connection._id,
      igUserId: connection.igUserId!,
      igMediaId: 'm1',
      caption: 'Monsoon looks',
      mediaType: 'IMAGE',
      permalink: 'https://www.instagram.com/p/m1/',
      likeCount: 900,
      commentsCount: 40,
      postedAt: new Date(),
      fetchedAt: new Date(),
    });

    const res = await api.get(`/api/v1/discovery/creators/${id}`).expect(200);
    assert.equal(res.headers['cache-control'], 'public, max-age=60');
    assert.equal(res.body.creator.name, 'Priya Sharma');
    assert.match(res.body.creator.bio, /honest short videos/);
    assert.equal(res.body.creator.instagram.source, 'instagram');
    assert.equal(res.body.creator.instagram.followersCount, 20_000);
    assert.deepEqual(
      res.body.services.map((s: { title: string; pricePaise: number; category: { slug: string } }) => [s.category.slug, s.pricePaise]),
      [['story', 1_725_00], ['reel', 9_200_00]],
    );
    assert.equal(res.body.recentMedia.length, 1);
    assert.equal(res.body.recentMedia[0].caption, 'Monsoon looks');

    const raw = JSON.stringify(res.body);
    for (const secret of ['priya.styles', 'instagram.com', '+9198', '@example.test', 'secret-token', 'igUserId', 'connectionId', 'userId']) {
      assert.ok(!raw.includes(secret), `response leaks ${secret}`);
    }
  });

  test('manually verified creators have no synced posts', async () => {
    const id = await makeCreator({ method: 'manual' });
    const res = await api.get(`/api/v1/discovery/creators/${id}`).expect(200);
    assert.equal(res.body.creator.instagram.source, 'manual');
    assert.deepEqual(res.body.recentMedia, []);
  });

  test('unknown, malformed and non-creator ids are 404', async () => {
    await api.get(`/api/v1/discovery/creators/${new Types.ObjectId()}`).expect(404);
    await api.get('/api/v1/discovery/creators/not-an-id').expect(404);
    const buyer = await UserModel.create({ role: 'buyer', status: 'active', name: 'Buyer', phone: '+919811111111' });
    await api.get(`/api/v1/discovery/creators/${buyer._id}`).expect(404);
  });
});

describe('GET /discovery/filters', () => {
  test('lists cities of listed creators only, most creators first', async () => {
    await makeCreator({ city: 'Pune' });
    await makeCreator({ city: 'Mumbai' });
    await makeCreator({ city: 'Mumbai' });
    await makeCreator({ city: 'Chennai', state: 'Tamil Nadu', review: 'submitted' });

    const res = await api.get('/api/v1/discovery/filters').expect(200);
    assert.deepEqual(res.body.cities, [
      { city: 'Mumbai', state: 'Maharashtra', creators: 2 },
      { city: 'Pune', state: 'Maharashtra', creators: 1 },
    ]);
  });
});
