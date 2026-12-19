import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import request from 'supertest';
import app from '../../app';
import { MockPaymentGateway, RazorpayGateway, setPaymentGateway } from '../../integrations/payments';
import { FakePaymentGateway } from '../../test/fakePaymentGateway';
import { clearDatabase, startTestDatabase, stopTestDatabase } from '../../test/helpers';
import { hashPassword } from '../auth/auth.service';
import { NicheModel, ServiceCategoryModel } from '../catalog/catalog.models';
import { ensureCatalogSeeded } from '../catalog/catalog.service';
import { CreatorProfileModel } from '../creators/creatorProfile.model';
import { InstagramConnectionModel } from '../instagram/instagramConnection.model';
import { CreatorServiceModel } from '../services/creatorService.model';
import { UserModel } from '../users/user.model';
import { CartModel, OrderModel, PaymentModel } from './orders.models';
import { processDueDeadlines } from './orders.service';

const api = request(app);
let gateway: FakePaymentGateway;
let counter = 0;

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

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const HOUR = 60 * 60 * 1000;
const BRIEF = { requirements: 'Show our new monsoon jacket in a 30 second reel, outdoors, upbeat music.', links: ['https://example.com/jacket'] };

async function signUp(role: 'creator' | 'buyer', name = `Test ${role}`): Promise<{ token: string; userId: string }> {
  const phone = `96${String(10000000 + ++counter).padStart(8, '0')}`;
  const reg = await api.post('/api/v1/auth/register').send({ role, name, phone }).expect(201);
  const res = await api.post('/api/v1/auth/verify-otp').send({ phone, purpose: 'register', code: reg.body.otp.devCode }).expect(200);
  return { token: res.body.accessToken, userId: res.body.user.id };
}

async function adminToken(): Promise<string> {
  await UserModel.create({ role: 'admin', status: 'active', name: 'Ops', email: 'ops@influenzaa.test', passwordHash: await hashPassword('admin password 123') });
  const res = await api.post('/api/v1/admin/auth/login').send({ email: 'ops@influenzaa.test', password: 'admin password 123' }).expect(200);
  return res.body.accessToken;
}

/** A signed-up creator made listed directly in the database, with services by category slug. */
async function listedCreator(services: Array<{ slug: string; pricePaise: number; revisions?: number; days?: number }>, name = 'Priya Sharma') {
  const { token, userId } = await signUp('creator', name);
  const fashion = await NicheModel.findOne({ slug: 'fashion' });
  await CreatorProfileModel.create({
    userId,
    bio: 'Fashion creator making honest reels for young Indian audiences every week.',
    nicheIds: [fashion!._id],
    city: 'Mumbai',
    state: 'Maharashtra',
    languages: ['Hindi'],
    review: { status: 'approved' },
    verification: { status: 'approved', method: 'instagram_oauth', igUserId: `ig-${userId}` },
  });
  await InstagramConnectionModel.create({ userId, provider: 'mock', status: 'active', igUserId: `ig-${userId}`, username: `creator.${counter}`, followersCount: 50_000 });
  const ids: string[] = [];
  for (const s of services) {
    const category = await ServiceCategoryModel.findOne({ slug: s.slug });
    const created = await CreatorServiceModel.create({
      creatorId: userId, categoryId: category!._id, title: `${category!.name} package`, pricePaise: s.pricePaise,
      deliveryDays: s.days ?? 5, revisionsIncluded: s.revisions ?? 1, status: 'active',
    });
    ids.push(String(created._id));
  }
  return { token, userId, serviceIds: ids };
}

async function addToCart(token: string, serviceId: string, status = 201) {
  return api.post('/api/v1/cart/items').set(bearer(token)).send({ serviceId }).expect(status);
}

/** Cart → checkout → pay the booking amounts → verify. Returns the created orders (buyer view). */
async function buy(token: string, serviceIds: string[]) {
  for (const id of serviceIds) await addToCart(token, id);
  const checkout = await api.post('/api/v1/checkout').set(bearer(token)).send({ brief: BRIEF }).expect(201);
  const paid = gateway.pay(checkout.body.gateway.orderId);
  const verified = await api.post(`/api/v1/checkout/${checkout.body.payment.id}/verify`).set(bearer(token)).send(paid).expect(200);
  return { checkout: checkout.body, paid, verified: verified.body, orders: verified.body.orders as Array<{ id: string; number: string }> };
}

const order = (id: string) => OrderModel.findById(id).lean();

/** Brand starts and completes paying an accepted order's balance. */
async function payBalance(token: string, orderId: string) {
  const session = (await api.post(`/api/v1/orders/${orderId}/pay`).set(bearer(token)).expect(201)).body;
  const paid = gateway.pay(session.gateway.orderId);
  const verified = await api.post(`/api/v1/checkout/${session.payment.id}/verify`).set(bearer(token)).send(paid).expect(200);
  return { session, paid, verified: verified.body };
}

/** Creator accepts, brand pays the balance: the order is in progress. */
async function acceptAndPay(creatorToken: string, buyerToken: string, orderId: string) {
  await api.post(`/api/v1/orders/${orderId}/accept`).set(bearer(creatorToken)).expect(200);
  return payBalance(buyerToken, orderId);
}

const hookFor = (body: unknown) => {
  const hook = gateway.webhook(body);
  return api.post('/api/v1/payments/razorpay/webhook').set('Content-Type', 'application/json').set('X-Razorpay-Signature', hook.signature).send(hook.raw);
};

const refundProcessed = (r: { id: string; amountPaise: number }) =>
  hookFor({ event: 'refund.processed', payload: { refund: { entity: { id: r.id, status: 'processed', amount: r.amountPaise } } } }).expect(200);

describe('cart', () => {
  test('prices include the 15% fee without showing it, and split into booking amounts now and the rest later', async () => {
    const creator = await listedCreator([{ slug: 'reel', pricePaise: 10_000_00 }, { slug: 'story', pricePaise: 2_500_00 }]);
    const buyer = await signUp('buyer');
    await addToCart(buyer.token, creator.serviceIds[0]);
    const res = await addToCart(buyer.token, creator.serviceIds[1]);
    await addToCart(buyer.token, creator.serviceIds[1]); // a second add is ignored

    assert.equal(res.body.items.length, 2);
    assert.equal(res.body.bookingAmountPaise, 500_00);
    assert.deepEqual(res.body.items.map((i: { pricePaise: number }) => i.pricePaise), [11_500_00, 2_875_00]);
    assert.equal(res.body.totalPaise, 14_375_00);
    assert.ok(!JSON.stringify(res.body).includes('fee'), 'the cart never shows the platform fee');
    assert.equal(res.body.payNowPaise, 1_000_00);
    assert.equal(res.body.payLaterPaise, 13_375_00);
    assert.equal(res.body.items[0].bookingPaise, 500_00);
    assert.equal(res.body.items[0].creator.name, 'Priya Sharma');
    assert.equal((await api.get('/api/v1/cart').set(bearer(buyer.token)).expect(200)).body.items.length, 2);

    const removed = await api.delete(`/api/v1/cart/items/${creator.serviceIds[0]}`).set(bearer(buyer.token)).expect(200);
    assert.equal(removed.body.items.length, 1);
    assert.equal(removed.body.totalPaise, 2_875_00);
  });

  test('a service cheaper than the booking amount is paid in full at checkout', async () => {
    const creator = await listedCreator([{ slug: 'story', pricePaise: 300_00 }]);
    const buyer = await signUp('buyer');
    const cart = (await addToCart(buyer.token, creator.serviceIds[0])).body;
    assert.equal(cart.items[0].bookingPaise, 345_00);
    assert.equal(cart.payNowPaise, 345_00);
    assert.equal(cart.payLaterPaise, 0);
  });

  test('only signed-in brands have a cart', async () => {
    const creator = await listedCreator([{ slug: 'reel', pricePaise: 5_000_00 }]);
    await api.get('/api/v1/cart').expect(401);
    await api.post('/api/v1/cart/items').set(bearer(creator.token)).send({ serviceId: creator.serviceIds[0] }).expect(403);
  });

  test('refuses paused services and creators who are not listed', async () => {
    const creator = await listedCreator([{ slug: 'reel', pricePaise: 5_000_00 }, { slug: 'story', pricePaise: 1_000_00 }]);
    const buyer = await signUp('buyer');
    await CreatorServiceModel.updateOne({ _id: creator.serviceIds[0] }, { status: 'paused' });
    await addToCart(buyer.token, creator.serviceIds[0], 404);
    await InstagramConnectionModel.updateOne({ userId: creator.userId }, { status: 'revoked' });
    const res = await addToCart(buyer.token, creator.serviceIds[1], 409);
    assert.equal(res.body.error.code, 'CREATOR_UNAVAILABLE');
  });

  test('marks items that became unavailable, leaves them out of the total and blocks checkout', async () => {
    const creator = await listedCreator([{ slug: 'reel', pricePaise: 5_000_00 }, { slug: 'story', pricePaise: 1_000_00 }]);
    const buyer = await signUp('buyer');
    await addToCart(buyer.token, creator.serviceIds[0]);
    await addToCart(buyer.token, creator.serviceIds[1]);
    await CreatorServiceModel.updateOne({ _id: creator.serviceIds[1] }, { status: 'paused' });

    const cart = (await api.get('/api/v1/cart').set(bearer(buyer.token)).expect(200)).body;
    assert.deepEqual(cart.items.map((i: { available: boolean }) => i.available), [true, false]);
    assert.equal(cart.items[1].unavailableReason, 'The creator paused this service');
    assert.equal(cart.totalPaise, 5_750_00);

    const res = await api.post('/api/v1/checkout').set(bearer(buyer.token)).send({ brief: BRIEF }).expect(409);
    assert.equal(res.body.error.code, 'CART_HAS_UNAVAILABLE_ITEMS');
  });
});

describe('checkout and booking payment', () => {
  test('the booking payment covers one booking amount per service and creates one order each', async () => {
    const a = await listedCreator([{ slug: 'reel', pricePaise: 10_000_00 }]);
    const b = await listedCreator([{ slug: 'post', pricePaise: 3_000_00 }], 'Rohan Mehta');
    const buyer = await signUp('buyer', 'Acme Brands');
    const { checkout, verified } = await buy(buyer.token, [a.serviceIds[0], b.serviceIds[0]]);

    assert.equal(checkout.gateway.provider, 'razorpay');
    assert.equal(checkout.gateway.keyId, 'rzp_test_fake');
    assert.equal(checkout.gateway.amountPaise, 1_000_00);
    assert.equal(gateway.orders.get(checkout.gateway.orderId), 1_000_00);
    assert.equal(checkout.payment.kind, 'booking');
    assert.equal(checkout.prefill.name, 'Acme Brands');

    assert.equal(verified.payment.status, 'paid');
    assert.equal(verified.orders.length, 2);
    const orders = await OrderModel.find().sort({ line: 1 }).lean();
    assert.deepEqual(orders.map((o) => [o.pricePaise, o.feePaise, o.totalPaise, o.bookingPaise, o.balancePaise, o.status]), [
      [10_000_00, 1_500_00, 11_500_00, 500_00, 11_000_00, 'awaiting_acceptance'],
      [3_000_00, 450_00, 3_450_00, 500_00, 2_950_00, 'awaiting_acceptance'],
    ]);
    assert.match(orders[0].number, /^INF-[2-9A-HJKMNP-Z]{8}$/);
    assert.equal(orders[0].brief.requirements, BRIEF.requirements);
    const acceptIn = orders[0].acceptBy!.getTime() - Date.now();
    assert.ok(acceptIn > 47.9 * HOUR && acceptIn <= 48 * HOUR);
    assert.equal((await CartModel.findOne({ buyerId: buyer.userId }))!.items.length, 0);
  });

  test('prices are copied at checkout, so later edits do not change the order', async () => {
    const creator = await listedCreator([{ slug: 'reel', pricePaise: 10_000_00 }]);
    const buyer = await signUp('buyer');
    await addToCart(buyer.token, creator.serviceIds[0]);
    const checkout = await api.post('/api/v1/checkout').set(bearer(buyer.token)).send({ brief: BRIEF }).expect(201);
    await CreatorServiceModel.updateOne({ _id: creator.serviceIds[0] }, { pricePaise: 20_000_00, title: 'Renamed' });
    await api.post(`/api/v1/checkout/${checkout.body.payment.id}/verify`).set(bearer(buyer.token)).send(gateway.pay(checkout.body.gateway.orderId)).expect(200);
    const o = (await OrderModel.findOne().lean())!;
    assert.equal(o.pricePaise, 10_000_00);
    assert.equal(o.service.title, 'Instagram Reel package');
  });

  test('verifying twice, or a webhook after the browser, never duplicates orders', async () => {
    const creator = await listedCreator([{ slug: 'reel', pricePaise: 5_000_00 }]);
    const buyer = await signUp('buyer');
    const { checkout, paid } = await buy(buyer.token, creator.serviceIds);
    await api.post(`/api/v1/checkout/${checkout.payment.id}/verify`).set(bearer(buyer.token)).send(paid).expect(200);
    await hookFor({ event: 'payment.captured', payload: { payment: { entity: { id: paid.razorpayPaymentId, order_id: paid.razorpayOrderId, status: 'captured' } } } }).expect(200);
    assert.equal(await OrderModel.countDocuments(), 1);
  });

  test('rejects a bad signature, a mismatched amount and an unpaid payment', async () => {
    const creator = await listedCreator([{ slug: 'reel', pricePaise: 5_000_00 }]);
    const buyer = await signUp('buyer');
    await addToCart(buyer.token, creator.serviceIds[0]);
    const checkout = (await api.post('/api/v1/checkout').set(bearer(buyer.token)).send({ brief: BRIEF }).expect(201)).body;
    const url = `/api/v1/checkout/${checkout.payment.id}/verify`;

    const forged = { ...gateway.pay(checkout.gateway.orderId), razorpaySignature: 'f'.repeat(64) };
    assert.equal((await api.post(url).set(bearer(buyer.token)).send(forged).expect(400)).body.error.code, 'PAYMENT_SIGNATURE_INVALID');

    const tooLittle = gateway.pay(checkout.gateway.orderId, { amountPaise: 100 });
    assert.equal((await api.post(url).set(bearer(buyer.token)).send(tooLittle).expect(400)).body.error.code, 'PAYMENT_MISMATCH');

    const failed = gateway.pay(checkout.gateway.orderId, { status: 'failed' });
    assert.equal((await api.post(url).set(bearer(buyer.token)).send(failed).expect(402)).body.error.code, 'PAYMENT_NOT_COMPLETED');

    assert.equal(await OrderModel.countDocuments(), 0);
    assert.equal((await PaymentModel.findById(checkout.payment.id))!.status, 'created');
  });

  test('captures an authorized payment before creating orders', async () => {
    const creator = await listedCreator([{ slug: 'reel', pricePaise: 5_000_00 }]);
    const buyer = await signUp('buyer');
    await addToCart(buyer.token, creator.serviceIds[0]);
    const checkout = (await api.post('/api/v1/checkout').set(bearer(buyer.token)).send({ brief: BRIEF }).expect(201)).body;
    const paid = gateway.pay(checkout.gateway.orderId, { status: 'authorized' });
    await api.post(`/api/v1/checkout/${checkout.payment.id}/verify`).set(bearer(buyer.token)).send(paid).expect(200);
    assert.equal(gateway.captures, 1);
    assert.equal(await OrderModel.countDocuments(), 1);
  });

  test("another brand cannot see or confirm someone else's checkout", async () => {
    const creator = await listedCreator([{ slug: 'reel', pricePaise: 5_000_00 }]);
    const buyer = await signUp('buyer');
    const other = await signUp('buyer');
    await addToCart(buyer.token, creator.serviceIds[0]);
    const checkout = (await api.post('/api/v1/checkout').set(bearer(buyer.token)).send({ brief: BRIEF }).expect(201)).body;
    await api.get(`/api/v1/checkout/${checkout.payment.id}`).set(bearer(other.token)).expect(404);
    await api.post(`/api/v1/checkout/${checkout.payment.id}/verify`).set(bearer(other.token)).send(gateway.pay(checkout.gateway.orderId)).expect(404);
  });

  test('validates the brief and handles an empty cart and a gateway outage', async () => {
    const buyer = await signUp('buyer');
    await api.post('/api/v1/checkout').set(bearer(buyer.token)).send({ brief: { requirements: 'too short' } }).expect(400);
    await api.post('/api/v1/checkout').set(bearer(buyer.token)).send({ brief: { ...BRIEF, links: ['http://insecure.example'] } }).expect(400);
    assert.equal((await api.post('/api/v1/checkout').set(bearer(buyer.token)).send({ brief: BRIEF }).expect(409)).body.error.code, 'CART_EMPTY');

    const creator = await listedCreator([{ slug: 'reel', pricePaise: 5_000_00 }]);
    await addToCart(buyer.token, creator.serviceIds[0]);
    gateway.createOrderError = new Error('down');
    assert.equal((await api.post('/api/v1/checkout').set(bearer(buyer.token)).send({ brief: BRIEF }).expect(502)).body.error.code, 'PAYMENT_GATEWAY_UNAVAILABLE');
    assert.equal(await PaymentModel.countDocuments(), 0);
  });

  test('mock checkout only works with the mock gateway, for bookings and balances', async () => {
    const creator = await listedCreator([{ slug: 'reel', pricePaise: 5_000_00 }]);
    const buyer = await signUp('buyer');
    await addToCart(buyer.token, creator.serviceIds[0]);
    const checkout = (await api.post('/api/v1/checkout').set(bearer(buyer.token)).send({ brief: BRIEF }).expect(201)).body;
    await api.post(`/api/v1/checkout/${checkout.payment.id}/mock-pay`).set(bearer(buyer.token)).expect(404);

    setPaymentGateway(new MockPaymentGateway());
    await addToCart(buyer.token, creator.serviceIds[0], 201);
    const mockCheckout = (await api.post('/api/v1/checkout').set(bearer(buyer.token)).send({ brief: BRIEF }).expect(201)).body;
    const res = await api.post(`/api/v1/checkout/${mockCheckout.payment.id}/mock-pay`).set(bearer(buyer.token)).expect(200);
    assert.equal(res.body.orders.length, 1);

    const id = res.body.orders[0].id;
    await api.post(`/api/v1/orders/${id}/accept`).set(bearer(creator.token)).expect(200);
    const balance = (await api.post(`/api/v1/orders/${id}/pay`).set(bearer(buyer.token)).expect(201)).body;
    assert.equal(balance.gateway.amountPaise, 5_250_00);
    const paid = await api.post(`/api/v1/checkout/${balance.payment.id}/mock-pay`).set(bearer(buyer.token)).expect(200);
    assert.equal(paid.body.orders[0].status, 'in_progress');
  });
});

describe('Razorpay webhook', () => {
  test('rejects a missing or wrong signature', async () => {
    const hook = gateway.webhook({ event: 'payment.captured' });
    await api.post('/api/v1/payments/razorpay/webhook').set('Content-Type', 'application/json').send(hook.raw).expect(400);
    await api.post('/api/v1/payments/razorpay/webhook').set('Content-Type', 'application/json').set('X-Razorpay-Signature', 'a'.repeat(64)).send(hook.raw).expect(400);
  });

  test('creates the orders when the browser never came back, and records failures', async () => {
    const creator = await listedCreator([{ slug: 'reel', pricePaise: 5_000_00 }]);
    const buyer = await signUp('buyer');
    await addToCart(buyer.token, creator.serviceIds[0]);
    const checkout = (await api.post('/api/v1/checkout').set(bearer(buyer.token)).send({ brief: BRIEF }).expect(201)).body;

    await hookFor({ event: 'payment.failed', payload: { payment: { entity: { id: 'pay_x', order_id: checkout.gateway.orderId, status: 'failed', error_description: 'Card declined' } } } }).expect(200);
    assert.equal((await PaymentModel.findById(checkout.payment.id))!.failureReason, 'Card declined');

    // The customer retries and pays, then closes the tab before the website confirms
    const paid = gateway.pay(checkout.gateway.orderId);
    const res = await hookFor({ event: 'order.paid', payload: { payment: { entity: { id: paid.razorpayPaymentId, order_id: paid.razorpayOrderId, status: 'captured' } } } }).expect(200);
    assert.equal(res.body.result, 'paid');
    assert.equal((await PaymentModel.findById(checkout.payment.id))!.status, 'paid');
    assert.equal(await OrderModel.countDocuments(), 1);
    assert.equal((await api.get(`/api/v1/checkout/${checkout.payment.id}`).set(bearer(buyer.token)).expect(200)).body.orders.length, 1);
  });

  test('starts the work when a balance is confirmed only by the webhook', async () => {
    const creator = await listedCreator([{ slug: 'reel', pricePaise: 5_000_00 }]);
    const buyer = await signUp('buyer');
    const [{ id }] = (await buy(buyer.token, creator.serviceIds)).orders;
    await api.post(`/api/v1/orders/${id}/accept`).set(bearer(creator.token)).expect(200);
    const session = (await api.post(`/api/v1/orders/${id}/pay`).set(bearer(buyer.token)).expect(201)).body;
    const paid = gateway.pay(session.gateway.orderId);
    await hookFor({ event: 'payment.captured', payload: { payment: { entity: { id: paid.razorpayPaymentId, order_id: paid.razorpayOrderId, status: 'captured' } } } }).expect(200);
    const o = (await order(id))!;
    assert.equal(o.status, 'in_progress');
    assert.equal(String(o.balancePaymentId), session.payment.id);
  });
});

describe('order flow', () => {
  test('accept → pay balance → draft → revision → draft → approve → live link → completed', async () => {
    const creator = await listedCreator([{ slug: 'reel', pricePaise: 10_000_00, revisions: 1, days: 7 }]);
    const buyer = await signUp('buyer');
    const [{ id }] = (await buy(buyer.token, creator.serviceIds)).orders;
    const asCreator = (path: string, body: object = {}, status = 200) => api.post(`/api/v1/orders/${id}/${path}`).set(bearer(creator.token)).send(body).expect(status);
    const asBuyer = (path: string, body: object = {}, status = 200) => api.post(`/api/v1/orders/${id}/${path}`).set(bearer(buyer.token)).send(body).expect(status);

    let res = await asCreator('accept');
    assert.equal(res.body.order.status, 'awaiting_payment');
    assert.deepEqual(res.body.order.actions, ['decline']);
    const payIn = new Date(res.body.order.payBy).getTime() - Date.now();
    assert.ok(payIn > 47.9 * HOUR && payIn <= 48 * HOUR);
    await asCreator('accept', {}, 409);
    await asCreator('drafts', { url: 'https://drive.google.com/file/d/early' }, 409);

    res = await api.get(`/api/v1/orders/${id}`).set(bearer(buyer.token)).expect(200);
    assert.deepEqual(res.body.order.actions, ['pay_balance', 'cancel']);
    assert.equal(res.body.order.balancePaise, 11_000_00);
    assert.equal(res.body.order.paidPaise, 500_00);

    // Starting twice reuses the open payment, so the balance cannot be paid twice
    const first = (await api.post(`/api/v1/orders/${id}/pay`).set(bearer(buyer.token)).expect(201)).body;
    const { session, verified } = await payBalance(buyer.token, id);
    assert.equal(session.payment.id, first.payment.id);
    assert.equal(session.payment.kind, 'balance');
    assert.equal(session.gateway.amountPaise, 11_000_00);
    assert.equal(verified.orders[0].status, 'in_progress');
    await api.post(`/api/v1/orders/${id}/pay`).set(bearer(buyer.token)).expect(409);

    res = await api.get(`/api/v1/orders/${id}`).set(bearer(buyer.token)).expect(200);
    assert.equal(res.body.order.paidPaise, 11_500_00);
    const deliverIn = new Date(res.body.order.deliverBy).getTime() - Date.now();
    assert.ok(deliverIn > 6.9 * 24 * HOUR && deliverIn <= 7 * 24 * HOUR);

    await asCreator('drafts', { url: 'http://drive.example/x' }, 400);
    res = await asCreator('drafts', { url: 'https://drive.google.com/file/d/abc', note: 'First cut' });
    assert.equal(res.body.order.status, 'draft_submitted');
    assert.deepEqual(res.body.order.actions, ['open_dispute']);

    res = await api.get(`/api/v1/orders/${id}`).set(bearer(buyer.token)).expect(200);
    assert.deepEqual(res.body.order.actions, ['approve', 'request_revision', 'open_dispute']);

    await asBuyer('request-revision', { feedback: 'short' }, 400);
    res = await asBuyer('request-revision', { feedback: 'Please show the jacket hood in the first 3 seconds.' });
    assert.equal(res.body.order.status, 'revision_requested');
    assert.equal(res.body.order.drafts[0].decision, 'revision_requested');

    await asCreator('drafts', { url: 'https://drive.google.com/file/d/def' });
    res = await asBuyer('request-revision', { feedback: 'One more change to the ending please.' }, 409);
    assert.equal(res.body.error.code, 'NO_REVISIONS_LEFT');

    res = await asBuyer('approve');
    assert.equal(res.body.order.status, 'approved');
    assert.ok(res.body.order.postBy);

    await asCreator('live', { url: 'https://example.com/post' }, 400);
    res = await asCreator('live', { url: 'https://www.instagram.com/reel/abc123/' });
    assert.equal(res.body.order.status, 'completed');
    assert.equal(res.body.order.livePostUrl, 'https://www.instagram.com/reel/abc123/');
    assert.equal(res.body.order.payoutStatus, 'pending');
    assert.deepEqual(
      res.body.order.events.map((e: { type: string }) => e.type),
      ['placed', 'accepted', 'balance_paid', 'draft_submitted', 'revision_requested', 'draft_submitted', 'approved', 'posted'],
    );
  });

  test('when the booking covered the total, accepting starts the work at once', async () => {
    const creator = await listedCreator([{ slug: 'story', pricePaise: 300_00, days: 2 }]);
    const buyer = await signUp('buyer');
    const [{ id }] = (await buy(buyer.token, creator.serviceIds)).orders;
    const res = await api.post(`/api/v1/orders/${id}/accept`).set(bearer(creator.token)).expect(200);
    assert.equal(res.body.order.status, 'in_progress');
    await api.post(`/api/v1/orders/${id}/pay`).set(bearer(buyer.token)).expect(409);
  });

  test('services without posting (UGC) complete on approval', async () => {
    const creator = await listedCreator([{ slug: 'ugc-video', pricePaise: 4_000_00 }]);
    const buyer = await signUp('buyer');
    const [{ id }] = (await buy(buyer.token, creator.serviceIds)).orders;
    await acceptAndPay(creator.token, buyer.token, id);
    await api.post(`/api/v1/orders/${id}/drafts`).set(bearer(creator.token)).send({ url: 'https://wetransfer.com/x' }).expect(200);
    const res = await api.post(`/api/v1/orders/${id}/approve`).set(bearer(buyer.token)).expect(200);
    assert.equal(res.body.order.status, 'completed');
  });

  test('each side sees only its own orders and its own numbers', async () => {
    const creator = await listedCreator([{ slug: 'reel', pricePaise: 10_000_00 }]);
    const buyer = await signUp('buyer', 'Acme Brands');
    const stranger = await signUp('buyer');
    const otherCreator = await listedCreator([{ slug: 'story', pricePaise: 1_000_00 }], 'Other');
    const [{ id }] = (await buy(buyer.token, creator.serviceIds)).orders;

    await api.get(`/api/v1/orders/${id}`).set(bearer(stranger.token)).expect(404);
    await api.get(`/api/v1/orders/${id}`).set(bearer(otherCreator.token)).expect(404);
    await api.post(`/api/v1/orders/${id}/accept`).set(bearer(otherCreator.token)).expect(404);
    await api.post(`/api/v1/orders/${id}/approve`).set(bearer(creator.token)).expect(403);
    await api.post(`/api/v1/orders/${id}/pay`).set(bearer(stranger.token)).expect(404);

    const asBuyer = (await api.get(`/api/v1/orders/${id}`).set(bearer(buyer.token)).expect(200)).body.order;
    assert.equal(asBuyer.totalPaise, 11_500_00);
    assert.equal(asBuyer.pricePaise, 11_500_00, 'brands see one price with the fee included');
    assert.ok(!JSON.stringify(asBuyer).includes('fee'), 'brands never see the platform fee');
    assert.equal(asBuyer.bookingPaise, 500_00);
    assert.equal(asBuyer.creator.name, 'Priya Sharma');

    const asCreator = (await api.get(`/api/v1/orders/${id}`).set(bearer(creator.token)).expect(200)).body.order;
    assert.equal(asCreator.earningsPaise, 10_000_00);
    assert.equal(asCreator.totalPaise, undefined);
    assert.equal(asCreator.bookingPaise, undefined);
    assert.equal(asCreator.buyer.name, 'Acme Brands');
    assert.ok(!JSON.stringify(asCreator).includes('+9196'), 'creators never see the brand phone number');

    const list = (await api.get('/api/v1/orders?status=active').set(bearer(creator.token)).expect(200)).body;
    assert.equal(list.data.length, 1);
    assert.deepEqual(list.counts, { awaiting_acceptance: 1 });
    assert.equal((await api.get('/api/v1/orders').set(bearer(stranger.token)).expect(200)).body.data.length, 0);
  });
});

describe('cancellations and refunds', () => {
  test('creator declines before accepting: the booking amount is refunded in full', async () => {
    const creator = await listedCreator([{ slug: 'reel', pricePaise: 10_000_00 }]);
    const buyer = await signUp('buyer');
    const { orders, paid } = await buy(buyer.token, creator.serviceIds);
    const res = await api.post(`/api/v1/orders/${orders[0].id}/decline`).set(bearer(creator.token)).send({ note: 'Fully booked this month' }).expect(200);

    assert.equal(res.body.order.status, 'cancelled');
    assert.equal(res.body.order.cancellation.reason, 'creator_declined');
    assert.equal(res.body.order.refund, undefined, 'creators do not see refund amounts');
    assert.deepEqual(gateway.refunds.map((r) => [r.paymentId, r.amountPaise]), [[paid.razorpayPaymentId, 500_00]]);

    const asBuyer = (await api.get(`/api/v1/orders/${orders[0].id}`).set(bearer(buyer.token)).expect(200)).body.order;
    assert.equal(asBuyer.refund.status, 'pending');
    assert.equal(asBuyer.refund.amountPaise, 500_00);
    assert.equal(asBuyer.refund.retainedPaise, undefined, 'brands see only the refund amount');

    await refundProcessed(gateway.refunds[0]);
    assert.equal((await order(orders[0].id))!.refund!.status, 'processed');
  });

  test('creator withdraws after accepting, before the balance is paid: booking refunded in full', async () => {
    const creator = await listedCreator([{ slug: 'reel', pricePaise: 10_000_00 }]);
    const buyer = await signUp('buyer');
    const [{ id }] = (await buy(buyer.token, creator.serviceIds)).orders;
    await api.post(`/api/v1/orders/${id}/accept`).set(bearer(creator.token)).expect(200);
    const res = await api.post(`/api/v1/orders/${id}/decline`).set(bearer(creator.token)).send({}).expect(200);
    assert.equal(res.body.order.status, 'cancelled');
    assert.deepEqual(gateway.refunds.map((r) => r.amountPaise), [500_00]);
  });

  test('creator cannot deliver after the balance is paid: everything except the fee is refunded', async () => {
    const creator = await listedCreator([{ slug: 'reel', pricePaise: 10_000_00 }]);
    const buyer = await signUp('buyer');
    const [{ id }] = (await buy(buyer.token, creator.serviceIds)).orders;
    const { paid } = await acceptAndPay(creator.token, buyer.token, id);
    await api.post(`/api/v1/orders/${id}/decline`).set(bearer(creator.token)).send({ note: 'Injured, cannot shoot' }).expect(200);

    // ₹11,500 paid, ₹1,500 fee kept, ₹10,000 back: all from the ₹11,000 balance payment
    assert.deepEqual(gateway.refunds.map((r) => [r.paymentId, r.amountPaise]), [[paid.razorpayPaymentId, 10_000_00]]);
    const o = (await order(id))!;
    assert.equal(o.refund!.amountPaise, 10_000_00);
    assert.equal(o.refund!.retainedPaise, 1_500_00);
  });

  test('a refund larger than the balance payment also draws on the booking payment', async () => {
    const creator = await listedCreator([{ slug: 'reel', pricePaise: 1_000_00 }]);
    const buyer = await signUp('buyer');
    const { orders, paid: booking } = await buy(buyer.token, creator.serviceIds);
    const id = orders[0].id;
    const { paid: balance } = await acceptAndPay(creator.token, buyer.token, id);
    await OrderModel.updateOne({ _id: id }, { deliverBy: new Date(Date.now() - HOUR) });
    const late = (await api.get(`/api/v1/orders/${id}`).set(bearer(buyer.token)).expect(200)).body.order;
    assert.equal(late.lateCancelRefundPaise, 1_000_00, 'the brand is told the refund amount, not the fee');
    await api.post(`/api/v1/orders/${id}/cancel`).set(bearer(buyer.token)).send({ note: 'Missed our launch' }).expect(200);

    // ₹1,150 paid (₹500 + ₹650), ₹150 fee kept: ₹650 from the balance and ₹350 from the booking
    assert.deepEqual(gateway.refunds.map((r) => [r.paymentId, r.amountPaise]), [
      [balance.razorpayPaymentId, 650_00],
      [booking.razorpayPaymentId, 350_00],
    ]);
    await refundProcessed(gateway.refunds[0]);
    assert.equal((await order(id))!.refund!.status, 'pending');
    await refundProcessed(gateway.refunds[1]);
    const o = (await order(id))!;
    assert.equal(o.refund!.status, 'processed');
    assert.equal(o.cancellation!.reason, 'late_delivery');
  });

  test('one order of a multi-creator booking is refunded on its own', async () => {
    const a = await listedCreator([{ slug: 'reel', pricePaise: 10_000_00 }]);
    const b = await listedCreator([{ slug: 'post', pricePaise: 3_000_00 }], 'Rohan');
    const buyer = await signUp('buyer');
    const { orders } = await buy(buyer.token, [a.serviceIds[0], b.serviceIds[0]]);
    await api.post(`/api/v1/orders/${orders[1].id}/decline`).set(bearer(b.token)).send({}).expect(200);
    assert.deepEqual(gateway.refunds.map((r) => r.amountPaise), [500_00]);
    assert.equal((await order(orders[0].id))!.status, 'awaiting_acceptance');
  });

  test('brand: cancelling before acceptance refunds the booking; after acceptance it is kept; later only when late', async () => {
    const creator = await listedCreator([{ slug: 'reel', pricePaise: 6_000_00 }, { slug: 'story', pricePaise: 2_000_00 }, { slug: 'post', pricePaise: 4_000_00 }]);
    const buyer = await signUp('buyer');
    const { orders } = await buy(buyer.token, creator.serviceIds);

    let res = await api.post(`/api/v1/orders/${orders[0].id}/cancel`).set(bearer(buyer.token)).send({}).expect(200);
    assert.equal(res.body.order.cancellation.reason, 'buyer_cancelled');
    assert.equal(res.body.order.refund.amountPaise, 500_00);

    await api.post(`/api/v1/orders/${orders[1].id}/accept`).set(bearer(creator.token)).expect(200);
    res = await api.post(`/api/v1/orders/${orders[1].id}/cancel`).set(bearer(buyer.token)).send({}).expect(200);
    assert.equal(res.body.order.refund.amountPaise, 0);
    assert.equal(res.body.order.refund.retainedPaise, undefined);
    assert.equal(res.body.order.refund.status, 'processed');

    await acceptAndPay(creator.token, buyer.token, orders[2].id);
    res = await api.post(`/api/v1/orders/${orders[2].id}/cancel`).set(bearer(buyer.token)).send({}).expect(409);
    assert.equal(res.body.error.code, 'INVALID_ORDER_STATE');

    await OrderModel.updateOne({ _id: orders[2].id }, { deliverBy: new Date(Date.now() - HOUR) });
    const late = (await api.get(`/api/v1/orders/${orders[2].id}`).set(bearer(buyer.token)).expect(200)).body.order;
    assert.equal(late.late, true);
    assert.deepEqual(late.actions, ['cancel', 'open_dispute']);
    res = await api.post(`/api/v1/orders/${orders[2].id}/cancel`).set(bearer(buyer.token)).send({ note: 'Missed our launch' }).expect(200);
    assert.equal(res.body.order.cancellation.reason, 'late_delivery');
    assert.equal(res.body.order.refund.amountPaise, 4_000_00);
    assert.deepEqual(gateway.refunds.map((r) => r.amountPaise), [500_00, 4_000_00]);
  });

  test('a refund that fails to start is retried by the sweep, never twice', async () => {
    const creator = await listedCreator([{ slug: 'reel', pricePaise: 5_000_00 }]);
    const buyer = await signUp('buyer');
    const { orders } = await buy(buyer.token, creator.serviceIds);
    gateway.refundError = new Error('Razorpay timeout');
    await api.post(`/api/v1/orders/${orders[0].id}/decline`).set(bearer(creator.token)).send({}).expect(200);
    let o = (await order(orders[0].id))!;
    assert.equal(o.refund!.status, 'pending');
    assert.equal(o.refund!.lastError, 'Razorpay timeout');
    assert.equal(gateway.refunds.length, 0);

    gateway.refundError = null;
    const result = await processDueDeadlines();
    assert.equal(result.refundsRetried, 1);
    await processDueDeadlines();
    assert.equal(gateway.refunds.length, 1);
    o = (await order(orders[0].id))!;
    assert.ok(o.refund!.parts![0].gatewayRefundId);
    assert.equal(o.refund!.lastError, undefined);
  });

  test('a refund another process is working on is not started again', async () => {
    const creator = await listedCreator([{ slug: 'reel', pricePaise: 5_000_00 }]);
    const buyer = await signUp('buyer');
    const { orders } = await buy(buyer.token, creator.serviceIds);
    gateway.refundError = new Error('Razorpay timeout');
    await api.post(`/api/v1/orders/${orders[0].id}/decline`).set(bearer(creator.token)).send({}).expect(200);
    gateway.refundError = null;
    await OrderModel.updateOne({ _id: orders[0].id }, { 'refund.lockedUntil': new Date(Date.now() + 60_000) });
    await processDueDeadlines();
    assert.equal(gateway.refunds.length, 0);
  });
});

describe('deadlines', () => {
  test('not accepted in 48 hours: cancelled and the booking refunded; accepting late is refused', async () => {
    const creator = await listedCreator([{ slug: 'reel', pricePaise: 5_000_00 }]);
    const buyer = await signUp('buyer');
    const { orders } = await buy(buyer.token, creator.serviceIds);
    await OrderModel.updateOne({ _id: orders[0].id }, { acceptBy: new Date(Date.now() - 1000) });

    const res = await api.post(`/api/v1/orders/${orders[0].id}/accept`).set(bearer(creator.token)).expect(409);
    assert.match(res.body.error.message, /time to accept/);

    const result = await processDueDeadlines();
    assert.equal(result.acceptTimeouts, 1);
    const o = (await order(orders[0].id))!;
    assert.equal(o.status, 'cancelled');
    assert.equal(o.cancellation!.reason, 'accept_timeout');
    assert.deepEqual(gateway.refunds.map((r) => r.amountPaise), [500_00]);
    assert.equal((await processDueDeadlines()).acceptTimeouts, 0);
  });

  test('balance not paid in 48 hours: cancelled and the booking kept', async () => {
    const creator = await listedCreator([{ slug: 'reel', pricePaise: 5_000_00 }]);
    const buyer = await signUp('buyer');
    const [{ id }] = (await buy(buyer.token, creator.serviceIds)).orders;
    await api.post(`/api/v1/orders/${id}/accept`).set(bearer(creator.token)).expect(200);

    assert.equal((await processDueDeadlines()).paymentTimeouts, 0);
    await OrderModel.updateOne({ _id: id }, { payBy: new Date(Date.now() - 1000) });
    await api.post(`/api/v1/orders/${id}/pay`).set(bearer(buyer.token)).expect(409);
    assert.equal((await processDueDeadlines()).paymentTimeouts, 1);
    const o = (await order(id))!;
    assert.equal(o.status, 'cancelled');
    assert.equal(o.cancellation!.reason, 'payment_timeout');
    assert.equal(o.refund!.amountPaise, 0);
    assert.equal(o.refund!.retainedPaise, 500_00);
    assert.equal(gateway.refunds.length, 0);
  });

  test('a balance paid after the order was cancelled is refunded in full', async () => {
    const creator = await listedCreator([{ slug: 'reel', pricePaise: 5_000_00 }]);
    const buyer = await signUp('buyer');
    const [{ id }] = (await buy(buyer.token, creator.serviceIds)).orders;
    await api.post(`/api/v1/orders/${id}/accept`).set(bearer(creator.token)).expect(200);
    const session = (await api.post(`/api/v1/orders/${id}/pay`).set(bearer(buyer.token)).expect(201)).body;
    // The deadline passes while the brand is on the payment page
    await OrderModel.updateOne({ _id: id }, { payBy: new Date(Date.now() - 1000) });
    await processDueDeadlines();

    const paid = gateway.pay(session.gateway.orderId);
    await api.post(`/api/v1/checkout/${session.payment.id}/verify`).set(bearer(buyer.token)).send(paid).expect(200);
    assert.equal((await order(id))!.status, 'cancelled');
    assert.deepEqual(gateway.refunds.map((r) => [r.paymentId, r.amountPaise]), [[paid.razorpayPaymentId, 5_250_00]]);
    assert.ok((await PaymentModel.findById(session.payment.id))!.orphanRefund!.gatewayRefundId);
  });

  test('draft not reviewed in 72 hours: approved automatically', async () => {
    const creator = await listedCreator([{ slug: 'reel', pricePaise: 5_000_00 }]);
    const buyer = await signUp('buyer');
    const { orders } = await buy(buyer.token, creator.serviceIds);
    await acceptAndPay(creator.token, buyer.token, orders[0].id);
    const draft = await api.post(`/api/v1/orders/${orders[0].id}/drafts`).set(bearer(creator.token)).send({ url: 'https://drive.google.com/x' }).expect(200);
    const reviewIn = new Date(draft.body.order.reviewBy).getTime() - Date.now();
    assert.ok(reviewIn > 71.9 * HOUR && reviewIn <= 72 * HOUR);

    assert.equal((await processDueDeadlines()).autoApproved, 0);
    await OrderModel.updateOne({ _id: orders[0].id }, { reviewBy: new Date(Date.now() - 1000) });
    assert.equal((await processDueDeadlines()).autoApproved, 1);
    const o = (await order(orders[0].id))!;
    assert.equal(o.status, 'approved');
    assert.equal(o.drafts[0].decision, 'auto_approved');
  });
});

describe('admin', () => {
  test('lists, searches and inspects orders with contacts and both payments', async () => {
    const creator = await listedCreator([{ slug: 'reel', pricePaise: 5_000_00 }]);
    const buyer = await signUp('buyer', 'Acme Brands');
    const { orders, paid } = await buy(buyer.token, creator.serviceIds);
    const { paid: balance } = await acceptAndPay(creator.token, buyer.token, orders[0].id);
    const token = await adminToken();

    const list = (await api.get('/api/v1/admin/orders').query({ q: 'acme' }).set(bearer(token)).expect(200)).body;
    assert.equal(list.data.length, 1);
    assert.equal(list.data[0].buyer.name, 'Acme Brands');
    assert.equal((await api.get('/api/v1/admin/orders').query({ q: orders[0].number }).set(bearer(token)).expect(200)).body.data.length, 1);
    assert.equal((await api.get('/api/v1/admin/orders').query({ status: 'completed' }).set(bearer(token)).expect(200)).body.data.length, 0);

    const detail = (await api.get(`/api/v1/admin/orders/${orders[0].id}`).set(bearer(token)).expect(200)).body;
    assert.deepEqual(
      detail.payments.map((p: { kind: string; gatewayPaymentId: string; amountPaise: number }) => [p.kind, p.gatewayPaymentId, p.amountPaise]),
      [
        ['booking', paid.razorpayPaymentId, 500_00],
        ['balance', balance.razorpayPaymentId, 5_250_00],
      ],
    );
    assert.equal(detail.order.paidPaise, 5_750_00);
    assert.match(detail.contacts.buyer.phone, /^\+9196/);
    await api.get('/api/v1/admin/orders').set(bearer(buyer.token)).expect(403);
  });

  test('cancels with a full refund across both payments, and retries only the failed part', async () => {
    const creator = await listedCreator([{ slug: 'reel', pricePaise: 5_000_00 }]);
    const buyer = await signUp('buyer');
    const { orders } = await buy(buyer.token, creator.serviceIds);
    await acceptAndPay(creator.token, buyer.token, orders[0].id);
    const token = await adminToken();

    await api.post(`/api/v1/admin/orders/${orders[0].id}/cancel`).set(bearer(token)).send({ note: 'x' }).expect(400);
    const res = await api.post(`/api/v1/admin/orders/${orders[0].id}/cancel`).set(bearer(token)).send({ note: 'Creator unreachable', refund: 'full' }).expect(200);
    assert.equal(res.body.order.refund.amountPaise, 5_750_00);
    assert.equal(res.body.order.refund.retainedPaise, 0);
    assert.deepEqual(res.body.order.refund.parts.map((p: { kind: string; amountPaise: number }) => [p.kind, p.amountPaise]), [
      ['balance', 5_250_00],
      ['booking', 500_00],
    ]);
    await api.post(`/api/v1/admin/orders/${orders[0].id}/cancel`).set(bearer(token)).send({ note: 'Again please' }).expect(409);

    await refundProcessed(gateway.refunds[0]);
    await hookFor({ event: 'refund.failed', payload: { refund: { entity: { id: gateway.refunds[1].id, status: 'failed', amount: 500_00 } } } }).expect(200);
    assert.equal((await api.get('/api/v1/admin/orders').query({ refund: 'failed' }).set(bearer(token)).expect(200)).body.data.length, 1);

    const retried = await api.post(`/api/v1/admin/orders/${orders[0].id}/retry-refund`).set(bearer(token)).expect(200);
    assert.equal(retried.body.order.refund.status, 'pending');
    assert.equal(gateway.refunds.length, 3);
    assert.equal(gateway.refunds[2].amountPaise, 500_00);
    await refundProcessed(gateway.refunds[2]);
    assert.equal((await order(orders[0].id))!.refund!.status, 'processed');
    await api.post(`/api/v1/admin/orders/${orders[0].id}/retry-refund`).set(bearer(token)).expect(409);
  });

  test('changing the fee and the booking amount affects new carts, not existing orders', async () => {
    const creator = await listedCreator([{ slug: 'reel', pricePaise: 10_000_00 }, { slug: 'story', pricePaise: 2_000_00 }]);
    const buyer = await signUp('buyer');
    await buy(buyer.token, [creator.serviceIds[0]]);
    const token = await adminToken();

    const settings = (await api.get('/api/v1/admin/settings').set(bearer(token)).expect(200)).body.settings;
    assert.equal(settings.platformFeeBps, 1500);
    assert.equal(settings.bookingAmountPaise, 500_00);
    await api.patch('/api/v1/admin/settings').set(bearer(token)).send({ platformFeeBps: 6000 }).expect(400);
    await api.patch('/api/v1/admin/settings').set(bearer(token)).send({ bookingAmountPaise: 50 }).expect(400);
    await api.patch('/api/v1/admin/settings').set(bearer(token)).send({}).expect(400);
    await api.patch('/api/v1/admin/settings').set(bearer(token)).send({ platformFeeBps: 1000 }).expect(200);
    const updated = (await api.patch('/api/v1/admin/settings').set(bearer(token)).send({ bookingAmountPaise: 1_000_00 }).expect(200)).body.settings;
    assert.deepEqual([updated.platformFeeBps, updated.bookingAmountPaise], [1000, 1_000_00]);

    const cart = (await addToCart(buyer.token, creator.serviceIds[1])).body;
    assert.equal(cart.items[0].pricePaise, 2_200_00, 'the listed price follows the new fee');
    assert.equal(cart.payNowPaise, 1_000_00);
    const existing = (await OrderModel.findOne().lean())!;
    assert.equal(existing.feeBps, 1500);
    assert.equal(existing.feePaise, 1_500_00);
    assert.equal(existing.bookingPaise, 500_00);
  });
});

describe('Razorpay signatures', () => {
  test('match the documented HMAC-SHA256 scheme', () => {
    const rz = new RazorpayGateway('rzp_test_x', 'key_secret', 'hook_secret', 'https://api.razorpay.com/v1');
    const signature = crypto.createHmac('sha256', 'key_secret').update('order_1|pay_1').digest('hex');
    assert.equal(rz.verifyPaymentSignature({ orderId: 'order_1', paymentId: 'pay_1', signature }), true);
    assert.equal(rz.verifyPaymentSignature({ orderId: 'order_1', paymentId: 'pay_2', signature }), false);
    assert.equal(rz.verifyPaymentSignature({ orderId: 'order_1', paymentId: 'pay_1', signature: 'short' }), false);

    const body = Buffer.from('{"event":"payment.captured"}');
    const hook = crypto.createHmac('sha256', 'hook_secret').update(body).digest('hex');
    assert.equal(rz.verifyWebhookSignature(body, hook), true);
    assert.equal(rz.verifyWebhookSignature(Buffer.from('{"event":"x"}'), hook), false);
  });
});
