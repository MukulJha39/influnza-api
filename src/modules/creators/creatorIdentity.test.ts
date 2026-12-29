import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { Types } from 'mongoose';
import { MockPaymentGateway, setPaymentGateway } from '../../integrations/payments';
import { FakePaymentGateway } from '../../test/fakePaymentGateway';
import { clearDatabase, startTestDatabase, stopTestDatabase } from '../../test/helpers';
import { marketplace } from '../../test/marketplace';
import { CampaignApplicationModel, CampaignModel } from '../campaigns/campaign.models';
import { ServiceCategoryModel } from '../catalog/catalog.models';
import { ensureCatalogSeeded } from '../catalog/catalog.service';
import { InstagramConnectionModel } from '../instagram/instagramConnection.model';
import { InstagramMediaSnapshotModel } from '../instagram/instagramSnapshots.model';
import { CreatorServiceModel } from '../services/creatorService.model';
import { containsHandle, hasContactDetails, hasInstagramHandle, maskIdentity } from '../social/contactDetails';
import { CommentModel } from '../social/social.models';
import { CreatorProfileModel } from './creatorProfile.model';

let gateway: FakePaymentGateway;
const { api, bearer, signUp, adminToken, listedCreator, buy } = marketplace(() => gateway, '93');
const V1 = '/api/v1';
const HANDLE = 'zoya.shoots';

before(startTestDatabase);
after(async () => {
  setPaymentGateway(new MockPaymentGateway());
  await stopTestDatabase();
});
beforeEach(async () => {
  await clearDatabase();
  await ensureCatalogSeeded();
  gateway = new FakePaymentGateway();
  setPaymentGateway(gateway);
});

const get = async (path: string, token?: string) => (await api.get(`${V1}${path}`).set(token ? bearer(token) : {}).expect(200)).body;

/** A creator whose stored text and posts give the account away everywhere they can. */
async function leakyCreator() {
  const c = await listedCreator([{ slug: 'reel', pricePaise: 6_000_00 }], 'Zoya Khan');
  const leak = `Find me at @${HANDLE}, ${HANDLE} or call 98765 43210, zoya@mail.com`;
  await InstagramConnectionModel.updateOne({ userId: c.userId }, { $set: { username: HANDLE } });
  await CreatorProfileModel.updateOne({ userId: c.userId }, { $set: { bio: `I film honest looks. ${leak}` } });
  await CreatorServiceModel.updateMany({ creatorId: c.userId }, { $set: { title: `Reel by ${HANDLE}`, description: leak } });
  await InstagramMediaSnapshotModel.create({
    userId: c.userId, connectionId: new Types.ObjectId(), igUserId: `ig-${c.userId}`, igMediaId: 'ig-media-1', mediaType: 'IMAGE', mediaUrl: 'https://cdn/x.jpg',
    caption: `New drop ${leak}`, permalink: 'https://www.instagram.com/p/abc/', postedAt: new Date(), fetchedAt: new Date(),
  });
  await CommentModel.create({ targetType: 'creator', targetId: c.userId, authorId: c.userId, body: leak });
  return c;
}

function assertHidden(body: unknown, where: string) {
  const raw = JSON.stringify(body);
  for (const secret of [HANDLE, 'instagram.com', 'ig-media-1', '43210', 'mail.com', '+9193']) assert.ok(!raw.includes(secret), `${where} leaks ${secret}`);
}

async function application(buyerId: string, creatorId: string) {
  const reel = await ServiceCategoryModel.findOne({ slug: 'reel' });
  const campaign = await CampaignModel.create({
    buyerId, title: 'Launch reel', categoryId: reel!._id, description: 'A 30 second outdoor reel showing our new product.', nicheIds: [],
    applyBy: new Date(Date.now() + 7 * 86_400_000), status: 'open', submittedAt: new Date(), approvedAt: new Date(),
  });
  await CampaignApplicationModel.create({ campaignId: campaign._id, buyerId, creatorId, pricePaise: 6_000_00, deliveryDays: 5, revisionsIncluded: 1, pitch: `I would love this. See @${HANDLE} or 9876543210` });
  return String(campaign._id);
}

describe('a creator’s Instagram account', () => {
  test('is hidden from visitors and brands everywhere before a booking', async () => {
    const c = await leakyCreator();
    const brand = await signUp('buyer');
    const campaignId = await application(brand.userId, c.userId);
    await api.put(`${V1}/follows/${c.userId}`).set(bearer(brand.token)).expect(200);
    await api.post(`${V1}/cart/items`).set(bearer(brand.token)).send({ serviceId: c.serviceIds[0] }).expect(201);

    const profile = await get(`/discovery/creators/${c.userId}`);
    assertHidden(profile, 'public profile');
    assert.equal(profile.creator.instagram.followersCount, 50_000, 'numbers stay visible');
    assert.equal(profile.recentMedia[0].mediaUrl, 'https://cdn/x.jpg', 'posts stay visible');
    assert.match(profile.creator.bio, /^I film honest looks\./);
    assertHidden(await get('/discovery/creators'), 'search');
    const feed = await get('/feed', brand.token);
    assert.equal(feed.items[0].media.length, 1);
    assertHidden(feed, 'feed');
    assertHidden(await get('/feed/rail', brand.token), 'rail');
    assertHidden(await get('/cart', brand.token), 'cart');
    assertHidden(await get('/follows/following', brand.token), 'following');
    assertHidden(await get(`/campaigns/mine/${campaignId}`, brand.token), 'applications');
    assertHidden(await get(`/engagement/creator/${c.userId}/comments`, brand.token), 'comments');
    assert.deepEqual(await get(`/discovery/creators/${c.userId}/instagram`, brand.token), { instagram: { unlocked: false } });
    await api.get(`${V1}/discovery/creators/${c.userId}/instagram`).expect(401);
  });

  test('cannot be confirmed by searching for it', async () => {
    await leakyCreator();
    for (const q of [HANDLE, `@${HANDLE}`, 'zoya.sh']) assert.equal((await get(`/discovery/creators?q=${encodeURIComponent(q)}`)).data.length, 0, q);
    assert.equal((await get('/discovery/creators?q=zoya')).data.length, 1);
  });

  test('is not shown for an unpaid checkout, and unlocks once the booking amount is paid, only for that brand', async () => {
    const c = await leakyCreator();
    const brand = await signUp('buyer');
    const other = await signUp('buyer', 'Other brand');
    const reveal = (token: string) => get(`/discovery/creators/${c.userId}/instagram`, token);

    await api.post(`${V1}/cart/items`).set(bearer(brand.token)).send({ serviceId: c.serviceIds[0] }).expect(201);
    await api.post(`${V1}/checkout`).set(bearer(brand.token)).send({ brief: { requirements: 'Show our new monsoon jacket in a reel, outdoors.', links: [] } }).expect(201);
    assert.equal((await reveal(brand.token)).instagram.unlocked, false, 'checkout started but not paid');

    const { orders } = await buy(brand.token, c.serviceIds);
    assert.deepEqual((await reveal(brand.token)).instagram, { unlocked: true, username: HANDLE, profileUrl: `https://www.instagram.com/${HANDLE}/` });
    const { order } = await get(`/orders/${orders[0]!.id}`, brand.token);
    assert.equal(order.creator.username, HANDLE);
    assert.ok(!JSON.stringify(order).includes('+9193'), 'phone is never shared');
    assert.equal((await get('/orders', brand.token)).data[0].creator.username, HANDLE);
    assert.equal((await reveal(other.token)).instagram.unlocked, false);
    assertHidden(await get(`/discovery/creators/${c.userId}`), 'the cached public profile');

    await api.post(`${V1}/orders/${orders[0]!.id}/cancel`).set(bearer(brand.token)).send({}).expect(200);
    assert.equal((await reveal(brand.token)).instagram.unlocked, false, 'a cancelled, refunded booking locks it again');
    assert.equal((await get(`/orders/${orders[0]!.id}`, brand.token)).order.creator.username, undefined);
  });

  test('stays visible to the creator and admins, not to other creators', async () => {
    const c = await leakyCreator();
    const other = await listedCreator([{ slug: 'reel', pricePaise: 6_000_00 }], 'Other Creator');
    assert.equal((await get(`/discovery/creators/${c.userId}/instagram`, c.token)).instagram.username, HANDLE);
    assert.equal((await get(`/discovery/creators/${c.userId}/instagram`, other.token)).instagram.unlocked, false);
    assert.ok(JSON.stringify(await get('/admin/creators', await adminToken())).includes(HANDLE));
  });

  test('cannot be put in new public text', async () => {
    const c = await leakyCreator();
    const brand = await signUp('buyer');
    const campaignId = await application(brand.userId, (await listedCreator([{ slug: 'reel', pricePaise: 6_000_00 }], 'Someone Else')).userId);
    const as = bearer(c.token);
    const bad = `Honest reels every week. Look up ${HANDLE} for my work`;
    const bio = await api.put(`${V1}/creators/me`).set(as).send({ bio: bad }).expect(400);
    assert.equal(bio.body.error.details[0].path, 'bio');
    await api.put(`${V1}/creators/me`).set(as).send({ bio: 'Honest reels every week for young Indian audiences. 24 hours turnaround.' }).expect(200);
    await api.put(`${V1}/creator-services/${c.serviceIds[0]}`).set(as).send({ description: bad }).expect(400);
    await api.post(`${V1}/campaigns/open/${campaignId}/applications`).set(as).send({ pricePaise: 6_000_00, deliveryDays: 5, revisionsIncluded: 1, pitch: `${bad} and why I fit this brief` }).expect(400);
    await api.post(`${V1}/engagement/creator/${c.userId}/comments`).set(as).send({ body: 'I am zoya.shoots there' }).expect(400);
    await api.post(`${V1}/engagement/creator/${c.userId}/comments`).set(bearer(brand.token)).send({ body: 'Is this @someone?' }).expect(400);
    await api.post(`${V1}/auth/register`).send({ role: 'creator', name: '@zoya.shoots', phone: '9399999999' }).expect(400);
  });
});

test('text checks catch usernames without tripping on ordinary writing', () => {
  for (const bad of ['dm @zoya.k', 'insta id: zoyak', 'IG: zoya_k', 'instagram handle is zoyakhan']) assert.ok(hasInstagramHandle(bad), bad);
  for (const fine of ['Instagram: Reels. Stories too', 'Instagram: 10 reels', '2 reels @5000 each', 'My Instagram audience is young', 'Meet @ 5 pm']) {
    assert.ok(!hasInstagramHandle(fine) && !hasContactDetails(fine), fine);
    assert.equal(maskIdentity(fine), fine);
  }
  assert.ok(containsHandle('find Zoya.Shoots today', HANDLE));
  assert.ok(!containsHandle('I love travel', 'travel'), 'ordinary words are not treated as usernames');
  assert.equal(maskIdentity(undefined), undefined);
});
