import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { MockPaymentGateway, setPaymentGateway } from '../../integrations/payments';
import { FakePaymentGateway } from '../../test/fakePaymentGateway';
import { clearDatabase, startTestDatabase, stopTestDatabase } from '../../test/helpers';
import { marketplace } from '../../test/marketplace';
import { ServiceCategoryModel } from '../catalog/catalog.models';
import { ensureCatalogSeeded } from '../catalog/catalog.service';
import { CreatorProfileModel } from '../creators/creatorProfile.model';
import { NotificationModel } from '../notifications/notification.model';
import { OrderModel } from '../orders/orders.models';
import { CampaignApplicationModel, CampaignModel } from './campaign.models';

let gateway: FakePaymentGateway;
const { api, bearer, signUp, adminToken, listedCreator } = marketplace(() => gateway, '95');
const DAY = 24 * 60 * 60 * 1000;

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

async function postBody(overrides: Record<string, unknown> = {}) {
  const reel = await ServiceCategoryModel.findOne({ slug: 'reel' });
  return {
    title: 'Monsoon jacket launch reel',
    categoryId: String(reel!._id),
    description: 'A 30 second outdoor reel showing our new monsoon jacket in the rain. Tag @ourbrand and mention free shipping.',
    links: ['https://example.com/jacket'],
    languages: ['Hindi'],
    city: 'Mumbai',
    budgetMinPaise: 5_750_00,
    budgetMaxPaise: 11_500_00,
    applyBy: new Date(Date.now() + 7 * DAY).toISOString(),
    creatorsNeeded: 1,
    ...overrides,
  };
}

/** A brand with an approved (open) post. */
async function openPost(overrides: Record<string, unknown> = {}) {
  const brand = await signUp('buyer', 'Acme Rainwear');
  const created = await api.post('/api/v1/campaigns').set(bearer(brand.token)).send(await postBody(overrides)).expect(201);
  const admin = await adminToken();
  await api.post(`/api/v1/admin/campaigns/${created.body.campaign.id}/review`).set(bearer(admin)).send({ decision: 'approve' }).expect(200);
  return { brand, admin, campaignId: created.body.campaign.id as string };
}

const quote = { pricePaise: 8_000_00, deliveryDays: 5, revisionsIncluded: 1, pitch: 'I shoot rainy-day fashion reels every week for 50k followers in Mumbai.' };

async function apply(token: string, campaignId: string, body: Record<string, unknown> = quote, expect = 201) {
  return api.post(`/api/v1/campaigns/open/${campaignId}/applications`).set(bearer(token)).send(body).expect(expect);
}

describe('posting and review', () => {
  test('a new post waits for an admin; creators see it only once approved, with the budget in creator prices', async () => {
    const brand = await signUp('buyer', 'Acme Rainwear');
    const creator = await listedCreator([{ slug: 'reel', pricePaise: 6_000_00 }]);
    const created = (await api.post('/api/v1/campaigns').set(bearer(brand.token)).send(await postBody()).expect(201)).body.campaign;
    assert.equal(created.status, 'pending_review');
    assert.equal(created.acceptingApplications, false);

    assert.equal((await api.get('/api/v1/campaigns/open').set(bearer(creator.token)).expect(200)).body.data.length, 0);
    await api.get(`/api/v1/campaigns/open/${created.id}`).set(bearer(creator.token)).expect(404);
    await apply(creator.token, created.id, quote, 404);

    const admin = await adminToken();
    const queue = (await api.get('/api/v1/admin/campaigns?status=pending_review').set(bearer(admin)).expect(200)).body;
    assert.equal(queue.counts.pending_review, 1);
    assert.equal(queue.data[0].brand.name, 'Acme Rainwear');
    await api.post(`/api/v1/admin/campaigns/${created.id}/review`).set(bearer(admin)).send({ decision: 'approve' }).expect(200);

    const feed = (await api.get('/api/v1/campaigns/open').set(bearer(creator.token)).expect(200)).body.data;
    assert.equal(feed.length, 1);
    assert.equal(feed[0].brand.name, 'Acme Rainwear');
    // ₹5,750–₹11,500 for the brand is ₹5,000–₹10,000 for the creator at the 15% fee
    assert.deepEqual(feed[0].budget, { minPaise: 5_000_00, maxPaise: 10_000_00 });
    assert.ok(!JSON.stringify(feed).includes('fee'), 'creators never see the platform fee');
    assert.ok(!JSON.stringify(feed).includes('+9195'), 'creators never see the brand phone number');

    const inbox = await NotificationModel.find({ userId: brand.userId, type: 'campaign.approved' });
    assert.equal(inbox.length, 1);
  });

  test('validates the post and limits who can post and review', async () => {
    const brand = await signUp('buyer');
    const creator = await signUp('creator');
    await api.post('/api/v1/campaigns').set(bearer(creator.token)).send(await postBody()).expect(403);
    await api.post('/api/v1/campaigns').send(await postBody()).expect(401);
    for (const bad of [
      { title: 'Hi' },
      { description: 'Too short' },
      { applyBy: new Date(Date.now() - DAY).toISOString() },
      { applyBy: new Date(Date.now() + 90 * DAY).toISOString() },
      { budgetMinPaise: 20_000_00, budgetMaxPaise: 10_000_00 },
      { links: ['http://insecure.example.com'] },
      { categoryId: 'nope' },
    ]) {
      const res = await api.post('/api/v1/campaigns').set(bearer(brand.token)).send(await postBody(bad)).expect(400);
      assert.equal(res.body.error.code, 'VALIDATION_ERROR', JSON.stringify(bad));
    }
    await api.get('/api/v1/admin/campaigns').set(bearer(brand.token)).expect(403);
  });

  test('a rejected post shows the reason; editing sends it back for review', async () => {
    const brand = await signUp('buyer');
    const id = (await api.post('/api/v1/campaigns').set(bearer(brand.token)).send(await postBody()).expect(201)).body.campaign.id;
    const admin = await adminToken();
    await api.post(`/api/v1/admin/campaigns/${id}/review`).set(bearer(admin)).send({ decision: 'reject' }).expect(400);
    await api.post(`/api/v1/admin/campaigns/${id}/review`).set(bearer(admin)).send({ decision: 'reject', reason: 'Please remove the competitor brand name.' }).expect(200);
    await api.post(`/api/v1/admin/campaigns/${id}/review`).set(bearer(admin)).send({ decision: 'approve' }).expect(409);

    let mine = (await api.get(`/api/v1/campaigns/mine/${id}`).set(bearer(brand.token)).expect(200)).body.campaign;
    assert.equal(mine.status, 'rejected');
    assert.equal(mine.rejection.reason, 'Please remove the competitor brand name.');

    mine = (await api.put(`/api/v1/campaigns/mine/${id}`).set(bearer(brand.token)).send(await postBody({ title: 'Monsoon jacket reel, take two' })).expect(200)).body.campaign;
    assert.equal(mine.status, 'pending_review');
    assert.equal(mine.rejection, undefined);

    await api.post(`/api/v1/admin/campaigns/${id}/review`).set(bearer(admin)).send({ decision: 'approve' }).expect(200);
    const res = await api.put(`/api/v1/campaigns/mine/${id}`).set(bearer(brand.token)).send(await postBody()).expect(409);
    assert.equal(res.body.error.code, 'INVALID_CAMPAIGN_STATE');
  });
});

describe('applications', () => {
  test('only listed creators can browse and apply, once, at a price inside the category range', async () => {
    const { campaignId } = await openPost();
    const newcomer = await signUp('creator');
    const res = await api.get('/api/v1/campaigns/open').set(bearer(newcomer.token)).expect(403);
    assert.equal(res.body.error.code, 'CREATOR_NOT_LISTED');
    await apply(newcomer.token, campaignId, quote, 403);

    const creator = await listedCreator([{ slug: 'story', pricePaise: 1_000_00 }]);
    await apply(creator.token, campaignId, { ...quote, pricePaise: 100_00 }, 400);
    await apply(creator.token, campaignId, { ...quote, pitch: 'Pick me' }, 400);
    const mine = (await apply(creator.token, campaignId)).body.application;
    assert.equal(mine.status, 'applied');
    assert.equal(mine.pricePaise, 8_000_00, 'creators see their own price');
    const again = await apply(creator.token, campaignId, quote, 409);
    assert.equal(again.body.error.code, 'ALREADY_APPLIED');

    const detail = (await api.get(`/api/v1/campaigns/open/${campaignId}`).set(bearer(creator.token)).expect(200)).body.campaign;
    assert.equal(detail.myApplication.id, mine.id);
    assert.match(detail.description, /monsoon jacket/);
    assert.equal((await CampaignModel.findById(campaignId))!.applicationsCount, 1);
  });

  test('brands see each quote with the fee built in, and can shortlist or pass', async () => {
    const { brand, campaignId } = await openPost();
    const a = await listedCreator([{ slug: 'reel', pricePaise: 6_000_00 }], 'Priya Sharma');
    const b = await listedCreator([{ slug: 'reel', pricePaise: 6_000_00 }], 'Rohan Mehta');
    const appA = (await apply(a.token, campaignId)).body.application;
    const appB = (await apply(b.token, campaignId, { ...quote, pricePaise: 10_000_00 })).body.application;

    const view = (await api.get(`/api/v1/campaigns/mine/${campaignId}`).set(bearer(brand.token)).expect(200)).body;
    assert.deepEqual(view.applications.map((x: { creator: { name: string }; pricePaise: number }) => [x.creator.name, x.pricePaise]), [
      ['Priya Sharma', 9_200_00],
      ['Rohan Mehta', 11_500_00],
    ]);
    assert.ok(!JSON.stringify(view).includes('fee'), 'brands never see the platform fee');
    assert.ok(!JSON.stringify(view).includes('+9195'), 'brands never see creator phone numbers');

    await api.patch(`/api/v1/campaigns/applications/${appA.id}`).set(bearer(brand.token)).send({ status: 'shortlisted' }).expect(200);
    await api.patch(`/api/v1/campaigns/applications/${appB.id}`).set(bearer(brand.token)).send({ status: 'declined', note: 'We went with a Mumbai-based creator.' }).expect(200);
    // A creator cannot change an application after the brand acted on it
    await api.put(`/api/v1/campaigns/my-applications/${appA.id}`).set(bearer(a.token)).send(quote).expect(409);

    const forB = (await api.get('/api/v1/campaigns/my-applications').set(bearer(b.token)).expect(200)).body.data[0];
    assert.equal(forB.status, 'declined');
    assert.equal(forB.declineNote, 'We went with a Mumbai-based creator.');
    assert.equal(forB.campaign.brand.name, 'Acme Rainwear');

    // Another brand cannot act on these applications
    const stranger = await signUp('buyer');
    await api.patch(`/api/v1/campaigns/applications/${appA.id}`).set(bearer(stranger.token)).send({ status: 'declined' }).expect(404);
    await api.get(`/api/v1/campaigns/mine/${campaignId}`).set(bearer(stranger.token)).expect(404);
  });

  test('a creator can change a quote, withdraw, and apply again', async () => {
    const { campaignId } = await openPost();
    const creator = await listedCreator([{ slug: 'reel', pricePaise: 6_000_00 }]);
    const app = (await apply(creator.token, campaignId)).body.application;
    const changed = (await api.put(`/api/v1/campaigns/my-applications/${app.id}`).set(bearer(creator.token)).send({ ...quote, pricePaise: 7_000_00 }).expect(200)).body.application;
    assert.equal(changed.pricePaise, 7_000_00);
    await api.post(`/api/v1/campaigns/my-applications/${app.id}/withdraw`).set(bearer(creator.token)).expect(200);
    await api.post(`/api/v1/campaigns/my-applications/${app.id}/withdraw`).set(bearer(creator.token)).expect(409);
    const back = (await apply(creator.token, campaignId)).body.application;
    assert.equal(back.id, app.id);
    assert.equal(back.status, 'applied');
    assert.equal((await CampaignModel.findById(campaignId))!.applicationsCount, 1);
  });
});

describe('hiring', () => {
  test('hiring pays the booking amount and creates an order the creator has already accepted', async () => {
    const { brand, campaignId } = await openPost();
    const creator = await listedCreator([{ slug: 'story', pricePaise: 1_000_00 }]);
    const other = await listedCreator([{ slug: 'story', pricePaise: 1_000_00 }], 'Rohan Mehta');
    const app = (await apply(creator.token, campaignId)).body.application;
    const otherApp = (await apply(other.token, campaignId)).body.application;

    const session = (await api.post(`/api/v1/campaigns/applications/${app.id}/hire`).set(bearer(brand.token)).expect(201)).body;
    assert.equal(session.gateway.amountPaise, 500_00);
    // Asking again resumes the same payment
    const again = (await api.post(`/api/v1/campaigns/applications/${app.id}/hire`).set(bearer(brand.token)).expect(201)).body;
    assert.equal(again.payment.id, session.payment.id);

    const paid = gateway.pay(session.gateway.orderId);
    const verified = (await api.post(`/api/v1/checkout/${session.payment.id}/verify`).set(bearer(brand.token)).send(paid).expect(200)).body;
    assert.equal(verified.orders.length, 1);
    const orderId = verified.orders[0].id;

    const order = (await OrderModel.findById(orderId))!;
    assert.equal(order.status, 'awaiting_payment');
    assert.ok(order.acceptedAt && order.payBy && !order.acceptBy);
    assert.deepEqual([order.pricePaise, order.feePaise, order.totalPaise, order.bookingPaise, order.balancePaise], [8_000_00, 1_200_00, 9_200_00, 500_00, 8_700_00]);
    assert.equal(order.service.title, 'Monsoon jacket launch reel');
    assert.match(order.brief.requirements, /monsoon jacket/);
    assert.equal(order.events[0]!.type, 'hired');

    const asBrand = (await api.get(`/api/v1/orders/${orderId}`).set(bearer(brand.token)).expect(200)).body.order;
    assert.equal(asBrand.pricePaise, 9_200_00);
    assert.equal(asBrand.service.campaignId, campaignId);
    assert.ok(asBrand.actions.includes('pay_balance'));
    const asCreator = (await api.get(`/api/v1/orders/${orderId}`).set(bearer(creator.token)).expect(200)).body.order;
    assert.equal(asCreator.earningsPaise, 8_000_00);

    assert.equal((await CampaignApplicationModel.findById(app.id))!.status, 'hired');
    const campaign = (await CampaignModel.findById(campaignId))!;
    assert.equal(campaign.hiredCount, 1);
    assert.equal(campaign.status, 'closed', 'the only place is filled');
    assert.equal(campaign.closed?.reason, 'filled');

    const res = await api.post(`/api/v1/campaigns/applications/${otherApp.id}/hire`).set(bearer(brand.token)).expect(409);
    assert.equal(res.body.error.code, 'INVALID_CAMPAIGN_STATE');
    await api.post(`/api/v1/campaigns/applications/${app.id}/hire`).set(bearer(brand.token)).expect(409);

    const hired = await NotificationModel.find({ type: 'order.hired' }).sort({ createdAt: 1 });
    assert.deepEqual(hired.map((n) => String(n.userId)).sort(), [brand.userId, creator.userId].sort());
  });

  test('a post that needs several creators stays open until every place is hired', async () => {
    const { brand, campaignId } = await openPost({ creatorsNeeded: 2 });
    const a = await listedCreator([{ slug: 'reel', pricePaise: 6_000_00 }]);
    const app = (await apply(a.token, campaignId)).body.application;
    const session = (await api.post(`/api/v1/campaigns/applications/${app.id}/hire`).set(bearer(brand.token)).expect(201)).body;
    await api.post(`/api/v1/checkout/${session.payment.id}/verify`).set(bearer(brand.token)).send(gateway.pay(session.gateway.orderId)).expect(200);
    const campaign = (await CampaignModel.findById(campaignId))!;
    assert.equal(campaign.status, 'open');
    assert.equal(campaign.hiredCount, 1);
  });

  test('a creator who is no longer listed cannot be hired', async () => {
    const { brand, campaignId } = await openPost();
    const creator = await listedCreator([{ slug: 'reel', pricePaise: 6_000_00 }]);
    const app = (await apply(creator.token, campaignId)).body.application;
    await CreatorProfileModel.updateOne({ userId: creator.userId }, { 'review.status': 'rejected' });
    const res = await api.post(`/api/v1/campaigns/applications/${app.id}/hire`).set(bearer(brand.token)).expect(409);
    assert.equal(res.body.error.code, 'CREATOR_UNAVAILABLE');
  });
});

describe('closing', () => {
  test('brands and admins can close a post; creators can no longer apply but still see their applications', async () => {
    const { brand, admin, campaignId } = await openPost();
    const creator = await listedCreator([{ slug: 'reel', pricePaise: 6_000_00 }]);
    await apply(creator.token, campaignId);
    await api.post(`/api/v1/admin/campaigns/${campaignId}/close`).set(bearer(admin)).send({ reason: 'x' }).expect(400);
    const closed = (await api.post(`/api/v1/admin/campaigns/${campaignId}/close`).set(bearer(admin)).send({ reason: 'Asks creators for contact details outside Influnza.' }).expect(200)).body.campaign;
    assert.equal(closed.status, 'closed');
    assert.equal(closed.closed.reason, 'admin');
    await api.post(`/api/v1/campaigns/mine/${campaignId}/close`).set(bearer(brand.token)).expect(409);

    const latecomer = await listedCreator([{ slug: 'reel', pricePaise: 6_000_00 }], 'Late Creator');
    await apply(latecomer.token, campaignId, quote, 404);
    const seen = (await api.get(`/api/v1/campaigns/open/${campaignId}`).set(bearer(creator.token)).expect(200)).body.campaign;
    assert.equal(seen.closed, true);
    assert.equal(seen.acceptingApplications, false);
    assert.equal((await api.get('/api/v1/campaigns/open').set(bearer(creator.token)).expect(200)).body.data.length, 0);
  });
});
