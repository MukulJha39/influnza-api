import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { Types } from 'mongoose';
import { FakePaymentGateway } from '../../test/fakePaymentGateway';
import { clearDatabase, startTestDatabase, stopTestDatabase } from '../../test/helpers';
import { marketplace } from '../../test/marketplace';
import { CampaignModel } from '../campaigns/campaign.models';
import { NicheModel, ServiceCategoryModel } from '../catalog/catalog.models';
import { ensureCatalogSeeded } from '../catalog/catalog.service';
import { CreatorProfileModel } from '../creators/creatorProfile.model';
import { InstagramMediaSnapshotModel } from '../instagram/instagramSnapshots.model';
import { NotificationModel } from '../notifications/notification.model';
import { hasContactDetails } from '../social/contactDetails';
import { UserModel } from '../users/user.model';

const { api, bearer, signUp, adminToken, listedCreator } = marketplace(() => new FakePaymentGateway(), '94');
const DAY = 24 * 60 * 60 * 1000;
const V1 = '/api/v1';

before(startTestDatabase);
after(stopTestDatabase);
beforeEach(async () => {
  await clearDatabase();
  await ensureCatalogSeeded();
});

const nicheId = async (slug: string) => String((await NicheModel.findOne({ slug }))!._id);
const get = (token: string, path: string) => api.get(`${V1}${path}`).set(bearer(token));

async function brandWith(niches: string[], name = 'Acme Rainwear') {
  const brand = await signUp('buyer', name);
  await api.put(`${V1}/brands/me`).set(bearer(brand.token)).send({ nicheIds: await Promise.all(niches.map(nicheId)) }).expect(200);
  return brand;
}

async function creatorIn(niches: string[], name: string) {
  const creator = await listedCreator([{ slug: 'reel', pricePaise: 6_000_00 }], name);
  await CreatorProfileModel.updateOne({ userId: creator.userId }, { $set: { nicheIds: await Promise.all(niches.map(nicheId)) } });
  return creator;
}

async function post(buyerId: string, title: string, niches: string[], ageDays = 0, extra: Record<string, unknown> = {}) {
  const reel = await ServiceCategoryModel.findOne({ slug: 'reel' });
  const at = new Date(Date.now() - ageDays * DAY - 1000);
  const doc = await CampaignModel.create({
    buyerId, title, categoryId: reel!._id, description: 'A 30 second outdoor reel showing our new product.', nicheIds: await Promise.all(niches.map(nicheId)),
    applyBy: new Date(Date.now() + 7 * DAY), status: 'open', submittedAt: at, approvedAt: at, ...extra,
  });
  return String(doc._id);
}

const titles = (body: { items: Array<{ campaign: { title: string } }> }) => body.items.map((i) => i.campaign.title);
const names = (body: { items: Array<{ creator: { name: string } }> }) => body.items.map((i) => i.creator.name);

describe('brand feed', () => {
  test('creators in the brand’s niches come first, then suggestions; unlisted creators never show', async () => {
    const travel = await creatorIn(['travel'], 'Tara Travel');
    await creatorIn(['fashion'], 'Farah Fashion');
    const hidden = await creatorIn(['fashion'], 'Hidden Person');
    await UserModel.updateOne({ _id: hidden.userId }, { $set: { status: 'suspended' } });
    // Even a followed, five-star creator in another niche stays below a niche match
    await CreatorProfileModel.updateOne({ userId: travel.userId }, { $set: { rating: { average: 5, count: 9 } } });
    const brand = await brandWith(['fashion']);
    await api.put(`${V1}/follows/${travel.userId}`).set(bearer(brand.token)).expect(200);

    const feed = (await get(brand.token, '/feed').expect(200)).body;
    assert.deepEqual(names(feed), ['Farah Fashion', 'Tara Travel']);
    assert.deepEqual(feed.items.map((i: { reason: string }) => i.reason), ['niche', 'suggested']);
    assert.deepEqual(feed.items.map((i: { following: boolean }) => i.following), [false, true]);
    assert.equal(feed.needsNiches, false);
    assert.ok(!JSON.stringify(feed).includes('+9194'), 'no phone numbers');
  });

  test('shows recent media only from the connected account, and asks for niches when there are none', async () => {
    const c = await creatorIn(['fashion'], 'Farah Fashion');
    const media = (igMediaId: string, igUserId: string, more: object) =>
      InstagramMediaSnapshotModel.create({ userId: c.userId, connectionId: new Types.ObjectId(), igUserId, igMediaId, postedAt: new Date(), fetchedAt: new Date(), ...more });
    await media('m1', `ig-${c.userId}`, { mediaType: 'VIDEO', mediaUrl: 'https://cdn/x.mp4', thumbnailUrl: 'https://cdn/x.jpg' });
    await media('m2', 'an-old-account', { mediaType: 'IMAGE', mediaUrl: 'https://cdn/old.jpg' });
    const brand = await signUp('buyer');
    const feed = (await get(brand.token, '/feed').expect(200)).body;
    assert.equal(feed.needsNiches, true);
    assert.equal(feed.items[0].media.length, 1);
    assert.equal(feed.items[0].media[0].kind, 'video');
    assert.equal(feed.items[0].media[0].posterUrl, 'https://cdn/x.jpg');
  });
});

describe('creator feed', () => {
  test('orders niche matches, then posts open to all, then the rest; leaves out closed, expired and unapproved posts', async () => {
    const brand = await brandWith(['fashion']);
    const other = await brandWith(['food'], 'Foodies');
    await post(other.userId, 'Food only', ['food']);
    await post(brand.userId, 'Open to all', []);
    await post(brand.userId, 'Fashion, older', ['fashion'], 6);
    await post(other.userId, 'Closed', ['fashion'], 0, { status: 'closed' });
    await post(other.userId, 'Expired', ['fashion'], 0, { applyBy: new Date(Date.now() - 1000) });
    await post(other.userId, 'Waiting', ['fashion'], 0, { status: 'pending_review', approvedAt: undefined });
    const creator = await creatorIn(['fashion'], 'Farah');
    const feed = (await get(creator.token, '/feed').expect(200)).body;
    assert.deepEqual(titles(feed), ['Fashion, older', 'Open to all', 'Food only']);
    assert.deepEqual(feed.items.map((i: { reason: string }) => i.reason), ['niche', 'open', 'suggested']);
    assert.equal(feed.items[0].campaign.brand.id, brand.userId);
    assert.ok(!JSON.stringify(feed).includes('fee'), 'creators never see the platform fee');
  });

  test('one brand with many posts does not push another brand out of the top', async () => {
    const busy = await brandWith(['fashion'], 'Busy');
    const quiet = await brandWith(['fashion'], 'Quiet');
    for (let i = 0; i < 5; i++) await post(busy.userId, `Busy ${i}`, ['fashion']);
    await post(quiet.userId, 'Quiet one', ['fashion'], 1);
    const creator = await creatorIn(['fashion'], 'Farah');
    const order = titles((await get(creator.token, '/feed').expect(200)).body);
    assert.ok(order.indexOf('Quiet one') <= 1, order.join(', '));
  });

  test('paging returns every post once, even when posts and follows arrive in between', async () => {
    const brands = await Promise.all([0, 1, 2].map((i) => brandWith(['fashion'], `Brand ${i}`)));
    const expected = new Set<string>();
    for (let i = 0; i < 11; i++) expected.add(await post(brands[i % 3]!.userId, `Post ${i}`, i % 4 ? ['fashion'] : [], i % 5));
    const creator = await creatorIn(['fashion'], 'Farah');
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const body: { items: Array<{ id: string }>; nextCursor: string | null } = (await get(creator.token, `/feed?limit=3${cursor ? `&cursor=${cursor}` : ''}`).expect(200)).body;
      seen.push(...body.items.map((i) => i.id));
      cursor = body.nextCursor;
      if (seen.length === 3) {
        await new Promise((r) => setTimeout(r, 5));
        await CampaignModel.updateOne({ _id: await post(brands[0]!.userId, 'Brand new', ['fashion']) }, { $set: { approvedAt: new Date() } });
        await api.put(`${V1}/follows/${brands[2]!.userId}`).set(bearer(creator.token)).expect(200);
      }
    } while (cursor);
    assert.equal(seen.length, expected.size);
    assert.deepEqual(new Set(seen), expected);
    await get(creator.token, '/feed?cursor=garbage').expect(400);
  });

  test('is only for approved creators and signed-in people', async () => {
    const fresh = await signUp('creator');
    assert.equal((await get(fresh.token, '/feed').expect(403)).body.error.code, 'CREATOR_NOT_LISTED');
    assert.equal((await get(fresh.token, '/feed/rail').expect(403)).body.error.code, 'CREATOR_NOT_LISTED');
    await api.get(`${V1}/feed`).expect(401);
    await get(await adminToken(), '/feed').expect(403);
  });
});

describe('follows', () => {
  test('work both ways and show on both profiles, tabs and rail', async () => {
    const creator = await creatorIn(['fashion'], 'Farah');
    const brand = await brandWith(['fashion']);
    await post(brand.userId, 'Launch', ['fashion']);

    const first = (await api.put(`${V1}/follows/${creator.userId}`).set(bearer(brand.token)).expect(200)).body;
    assert.deepEqual(first, { following: true, counts: { followers: 1, following: 0 } });
    await api.put(`${V1}/follows/${creator.userId}`).set(bearer(brand.token)).expect(200); // repeat is harmless
    await api.put(`${V1}/follows/${brand.userId}`).set(bearer(creator.token)).expect(200);

    const page = (await api.get(`${V1}/discovery/creators/${creator.userId}`).expect(200)).body.creator;
    assert.deepEqual(page.community, { followers: 1, following: 1 });
    const brandPage = (await api.get(`${V1}/brands/${brand.userId}`).expect(200)).body.brand;
    assert.equal(brandPage.followers, 1);
    assert.equal(brandPage.following, 1);
    assert.equal(brandPage.openCampaigns, 1);
    assert.equal(brandPage.phone, undefined);

    const followers = (await get(creator.token, '/follows/followers').expect(200)).body;
    assert.equal(followers.data[0].name, 'Acme Rainwear');
    assert.equal(followers.data[0].following, true);
    assert.deepEqual(titles((await get(creator.token, '/feed?tab=following').expect(200)).body), ['Launch']);
    assert.deepEqual(names((await get(brand.token, '/feed?tab=following').expect(200)).body), ['Farah']);
    const rail = (await get(creator.token, '/feed/rail').expect(200)).body;
    assert.equal(rail.stories[0].hasNew, true);
    assert.equal(rail.suggestions.length, 0);
    assert.equal(await NotificationModel.countDocuments({ userId: creator.userId, type: 'social.followed' }), 1);

    const gone = (await api.delete(`${V1}/follows/${creator.userId}`).set(bearer(brand.token)).expect(200)).body;
    assert.deepEqual(gone, { following: false, counts: { followers: 0, following: 1 } });
    // Following again the same day does not notify again
    await api.put(`${V1}/follows/${creator.userId}`).set(bearer(brand.token)).expect(200);
    assert.equal(await NotificationModel.countDocuments({ userId: creator.userId, type: 'social.followed' }), 1);
  });

  test('only connect brands with creators that are visible', async () => {
    const a = await creatorIn(['fashion'], 'Asha');
    const b = await creatorIn(['fashion'], 'Bina');
    const private_ = await signUp('buyer', 'Just Browsing');
    const unlisted = await signUp('creator');
    const brand = await brandWith(['fashion']);
    await api.put(`${V1}/follows/${b.userId}`).set(bearer(a.token)).expect(404);
    await api.put(`${V1}/follows/${private_.userId}`).set(bearer(a.token)).expect(404);
    await api.get(`${V1}/brands/${private_.userId}`).expect(404);
    await api.put(`${V1}/follows/${unlisted.userId}`).set(bearer(brand.token)).expect(404);
    await api.put(`${V1}/follows/${brand.userId}`).set(bearer(unlisted.token)).expect(403);
    await api.put(`${V1}/follows/nope`).set(bearer(brand.token)).expect(404);
  });
});

describe('likes, saves and comments', () => {
  test('likes and saves count once, can be undone, and saved items have their own tab', async () => {
    const brand = await brandWith(['fashion']);
    const id = await post(brand.userId, 'Launch', ['fashion']);
    const creator = await creatorIn(['fashion'], 'Farah');
    const url = `${V1}/engagement/campaign/${id}`;
    await Promise.all([1, 2, 3].map(() => api.put(`${url}/like`).set(bearer(creator.token))));
    await api.put(`${url}/save`).set(bearer(creator.token)).expect(200);
    const item = (await get(creator.token, '/feed').expect(200)).body.items[0];
    assert.deepEqual(item.engagement, { likes: 1, comments: 0, liked: true, saved: true });
    assert.deepEqual(titles((await get(creator.token, '/feed?tab=saved').expect(200)).body), ['Launch']);
    assert.equal(await NotificationModel.countDocuments({ userId: brand.userId, type: 'social.liked' }), 1);
    assert.equal((await api.delete(`${url}/like`).set(bearer(creator.token)).expect(200)).body.engagement.likes, 0);
    await api.delete(`${url}/save`).set(bearer(creator.token)).expect(200);
    assert.equal((await get(creator.token, '/feed?tab=saved').expect(200)).body.items.length, 0);
    await api.put(`${url}/like`).set(bearer(brand.token)).expect(403);
  });

  test('comments: owner replies, contact details are blocked, and strangers cannot read or delete', async () => {
    const brand = await brandWith(['fashion']);
    const stranger = await brandWith(['fashion'], 'Stranger');
    const id = await post(brand.userId, 'Launch', ['fashion']);
    const creator = await creatorIn(['fashion'], 'Farah');
    const url = `${V1}/engagement/campaign/${id}/comments`;
    const said = (await api.post(url).set(bearer(creator.token)).send({ body: 'Is travel covered?' }).expect(201)).body.comment;
    await api.post(url).set(bearer(creator.token)).send({ body: 'Is travel covered?' }).expect(409);
    assert.equal((await api.post(url).set(bearer(creator.token)).send({ body: 'Call me 98765 43210' }).expect(400)).body.error.code, 'CONTACT_DETAILS_NOT_ALLOWED');
    await api.post(url).set(bearer(creator.token)).send({ body: '   ' }).expect(400);
    await api.post(url).set(bearer(brand.token)).send({ body: 'Yes, within Mumbai.' }).expect(201);

    const list = (await api.get(`${url}?limit=1`).set(bearer(creator.token)).expect(200)).body;
    assert.equal(list.total, 2);
    assert.equal(list.data[0].author.isOwner, true);
    assert.equal(list.data[0].canDelete, false);
    const older = (await api.get(`${url}?limit=1&before=${list.nextBefore}`).set(bearer(creator.token)).expect(200)).body;
    assert.equal(older.data[0].id, said.id);
    assert.equal(older.nextBefore, null);

    await api.get(url).set(bearer(stranger.token)).expect(404);
    await api.delete(`${V1}/engagement/comments/${said.id}`).set(bearer(stranger.token)).expect(404);
    await api.delete(`${V1}/engagement/comments/${said.id}`).set(bearer(brand.token)).expect(204); // the post's owner may
    assert.equal((await api.get(url).set(bearer(creator.token)).expect(200)).body.total, 1);
  });

  test('a report reaches admins, who can hide and restore the comment', async () => {
    const creator = await creatorIn(['fashion'], 'Farah');
    const brand = await brandWith(['fashion']);
    const url = `${V1}/engagement/creator/${creator.userId}/comments`;
    const id = (await api.post(url).set(bearer(brand.token)).send({ body: 'Rude words' }).expect(201)).body.comment.id;
    const report = `${V1}/engagement/comments/${id}/report`;
    await api.post(report).set(bearer(brand.token)).send({ reason: 'abuse' }).expect(403);
    await api.post(report).set(bearer(creator.token)).send({ reason: 'abuse' }).expect(200);
    await api.post(report).set(bearer(creator.token)).send({ reason: 'spam' }).expect(200);

    const admin = await adminToken();
    const queue = (await get(admin, '/admin/comments?filter=reported').expect(200)).body;
    assert.equal(queue.counts.reported, 1);
    assert.equal(queue.data[0].openReports, 1);
    assert.deepEqual(queue.data[0].reportReasons, ['abuse']);
    await api.patch(`${V1}/admin/comments/${id}`).set(bearer(admin)).send({ hidden: true }).expect(400);
    await api.patch(`${V1}/admin/comments/${id}`).set(bearer(admin)).send({ hidden: true, reason: 'Abusive language' }).expect(200);
    assert.equal((await api.get(url).set(bearer(brand.token)).expect(200)).body.total, 0);
    assert.equal((await get(admin, '/admin/comments?filter=reported').expect(200)).body.data.length, 0);
    await api.patch(`${V1}/admin/comments/${id}`).set(bearer(admin)).send({ hidden: false }).expect(200);
    assert.equal((await api.get(url).set(bearer(brand.token)).expect(200)).body.total, 1);
    await get(brand.token, '/admin/comments').expect(403);
  });

  test('the contact filter catches details without blocking normal talk', () => {
    for (const bad of ['98765 43210', '+91-98765-43210', 'me@mail.com', 'me (at) mail (dot) com', 'https://x.y/z', 'see mysite.in', 'ping me on WhatsApp', 'wa.me/919876543210']) {
      assert.ok(hasContactDetails(bad), bad);
    }
    for (const fine of ['Love it! 50k views in 3 days', 'Budget ₹5,000 – ₹10,00,000?', 'Free on 24-12-2026.', 'Great work...so good', '#ad @acme looks nice', '2.5 lakh reach']) {
      assert.ok(!hasContactDetails(fine), fine);
    }
  });
});

describe('images', () => {
  const PNG = Buffer.from('89504e470d0a1a0a', 'hex');
  async function upload(token: string, purpose: string) {
    const slot = (await api.post(`${V1}/uploads/images`).set(bearer(token)).send({ purpose, fileName: 'a.png', contentType: 'image/png', sizeBytes: PNG.length }).expect(201)).body;
    const url = new URL(slot.target.url);
    return { id: slot.upload.id as string, put: () => api.put(url.pathname + url.search).set('Content-Type', 'image/png').send(PNG).expect(200) };
  }

  test('a campaign cover shows to creators, is single use, and can be removed', async () => {
    const brand = await brandWith(['fashion']);
    const reel = await ServiceCategoryModel.findOne({ slug: 'reel' });
    const body = { title: 'Launch reel', categoryId: String(reel!._id), description: 'A 30 second outdoor reel showing our new product.', applyBy: new Date(Date.now() + 5 * DAY).toISOString() };
    const create = (more: object) => api.post(`${V1}/campaigns`).set(bearer(brand.token)).send({ ...body, ...more });
    const cover = await upload(brand.token, 'campaign_cover');
    assert.equal((await create({ coverUploadId: cover.id }).expect(400)).body.error.code, 'UPLOAD_INCOMPLETE');
    await cover.put();
    const made = (await create({ coverUploadId: cover.id }).expect(201)).body.campaign;
    assert.ok(made.coverUrl);
    await create({ coverUploadId: cover.id }).expect(400);
    const link = new URL(made.coverUrl);
    await api.get(link.pathname + link.search).expect(200);

    const edit = (more: object) => api.put(`${V1}/campaigns/mine/${made.id}`).set(bearer(brand.token)).send({ ...body, ...more }).expect(200);
    assert.ok((await edit({})).body.campaign.coverUrl, 'kept when not mentioned');
    assert.equal((await edit({ coverUploadId: null })).body.campaign.coverUrl, undefined);
    await api.get(link.pathname + link.search).expect(404);
  });

  test('logos: only the owner’s own upload, only images', async () => {
    const brand = await brandWith(['fashion']);
    const other = await brandWith(['fashion'], 'Other');
    const logo = await upload(brand.token, 'brand_logo');
    await logo.put();
    const save = (token: string) => api.put(`${V1}/brands/me`).set(bearer(token)).send({ nicheIds: [], logoUploadId: logo.id });
    await save(other.token).expect(400);
    const nicheIds = [await nicheId('fashion')];
    await api.put(`${V1}/brands/me`).set(bearer(other.token)).send({ nicheIds, logoUploadId: logo.id }).expect(400);
    const saved = (await api.put(`${V1}/brands/me`).set(bearer(brand.token)).send({ nicheIds, logoUploadId: logo.id, about: 'Rainwear for city life', website: 'https://acme.example' }).expect(200)).body;
    assert.ok(saved.brand.logoUrl);
    assert.equal(saved.complete, true);
    const renamed = (await api.put(`${V1}/brands/me`).set(bearer(brand.token)).send({ nicheIds, name: ' Acme Rainwear ' }).expect(200)).body;
    assert.equal(renamed.brand.name, 'Acme Rainwear');
    assert.ok(renamed.brand.logoUrl);
    assert.equal((await api.get(`${V1}/brands/${brand.userId}`).expect(200)).body.brand.name, 'Acme Rainwear');
    assert.equal((await api.put(`${V1}/brands/me`).set(bearer(brand.token)).send({ nicheIds }).expect(200)).body.brand.name, 'Acme Rainwear');
    await api.put(`${V1}/brands/me`).set(bearer(brand.token)).send({ nicheIds, name: 'Call 9876543210' }).expect(400);
    await api.put(`${V1}/brands/me`).set(bearer(brand.token)).send({ nicheIds, about: 'Call 9876543210' }).expect(400);
    await api.put(`${V1}/brands/me`).set(bearer(brand.token)).send({ nicheIds, website: 'javascript:alert(1)' }).expect(400);
    await api.post(`${V1}/uploads/images`).set(bearer(brand.token)).send({ purpose: 'brand_logo', fileName: 'a.mp4', contentType: 'video/mp4', sizeBytes: 10 }).expect(400);
  });
});
