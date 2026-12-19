import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { MockPaymentGateway, setPaymentGateway } from '../../integrations/payments';
import { ConsoleMessageSender, setMessageSender, type EmailMessage, type MessageSender, type SmsMessage } from '../../integrations/messaging';
import { LocalStorage, getFileStorage } from '../../integrations/storage';
import { FakePaymentGateway } from '../../test/fakePaymentGateway';
import { clearDatabase, startTestDatabase, stopTestDatabase } from '../../test/helpers';
import { marketplace } from '../../test/marketplace';
import { ensureCatalogSeeded } from '../catalog/catalog.service';
import { CreatorProfileModel } from '../creators/creatorProfile.model';
import { NotificationModel } from '../notifications/notification.model';
import { processPendingDeliveries } from '../notifications/notifications.service';
import { PayoutAccountModel } from '../payouts/payouts.models';
import { UploadModel } from '../uploads/upload.model';
import { deleteExpiredUploads } from '../uploads/uploads.service';
import { OrderModel } from './orders.models';
import { processDueDeadlines } from './orders.service';

let gateway: FakePaymentGateway;
const { api, bearer, signUp, adminToken, listedCreator, buy, acceptAndPay, complete } = marketplace(() => gateway, '97');
const HOUR = 60 * 60 * 1000;

/** Records what would be emailed or texted; can be told to fail. */
class RecordingSender implements MessageSender {
  readonly provider = 'recording';
  readonly channels = { email: true, sms: true };
  emails: EmailMessage[] = [];
  sms: SmsMessage[] = [];
  fail = false;
  async sendEmail(m: EmailMessage) {
    if (this.fail) throw new Error('Provider down');
    this.emails.push(m);
  }
  async sendSms(m: SmsMessage) {
    if (this.fail) throw new Error('Provider down');
    this.sms.push(m);
  }
}
let sender: RecordingSender;

before(startTestDatabase);
after(async () => {
  setPaymentGateway(new MockPaymentGateway());
  setMessageSender(new ConsoleMessageSender());
  const storage = getFileStorage();
  if (storage instanceof LocalStorage) await fs.promises.rm(storage.root, { recursive: true, force: true });
  await stopTestDatabase();
});
beforeEach(async () => {
  await clearDatabase();
  await ensureCatalogSeeded();
  gateway = new FakePaymentGateway();
  setPaymentGateway(gateway);
  sender = new RecordingSender();
  setMessageSender(sender);
});

/** A creator with one service, a brand, and an order in progress. */
async function orderInProgress(slug = 'reel', pricePaise = 10_000_00) {
  const creator = await listedCreator([{ slug, pricePaise }]);
  const buyer = await signUp('buyer', 'Asha Kapoor');
  const { orders, paymentId } = await buy(buyer.token, creator.serviceIds);
  const balancePaymentId = await acceptAndPay(creator.token, buyer.token, orders[0]!.id);
  return { creator, buyer, orderId: orders[0]!.id, paymentId, balancePaymentId };
}

const inbox = (token: string, query = '') => api.get(`/api/v1/notifications${query}`).set(bearer(token)).expect(200);

describe('notifications', () => {
  test('each side hears about the steps meant for them, in the app and by email/SMS', async () => {
    const creator = await listedCreator([{ slug: 'reel', pricePaise: 10_000_00 }]);
    const buyer = await signUp('buyer');
    const { orders } = await buy(buyer.token, creator.serviceIds);

    let res = await inbox(creator.token);
    assert.equal(res.body.unreadCount, 1);
    assert.equal(res.body.data[0].type, 'order.placed');
    assert.match(res.body.data[0].title, /New booking/);
    assert.equal(res.body.data[0].link, `/dashboard/orders/${orders[0]!.id}`);
    // Phone sign-ups have no email: only the SMS goes out
    assert.equal(sender.sms.length, 1);
    assert.equal(sender.sms[0]!.to, creator.phone);
    assert.equal(sender.emails.length, 0);
    const stored = await NotificationModel.findOne({ userId: creator.userId }).lean();
    assert.equal(stored!.sms!.status, 'sent');
    assert.equal(stored!.email!.status, 'skipped');

    await api.post(`/api/v1/orders/${orders[0]!.id}/accept`).set(bearer(creator.token)).expect(200);
    res = await inbox(buyer.token);
    assert.equal(res.body.data[0].type, 'order.accepted');
    assert.match(res.body.data[0].body, /Pay the balance of ₹11,000/);

    // Reading
    assert.equal((await api.get('/api/v1/notifications/unread-count').set(bearer(buyer.token)).expect(200)).body.unreadCount, 1);
    await api.post(`/api/v1/notifications/${res.body.data[0].id}/read`).set(bearer(creator.token)).expect(404);
    const read = await api.post(`/api/v1/notifications/${res.body.data[0].id}/read`).set(bearer(buyer.token)).expect(200);
    assert.equal(read.body.notification.read, true);
    assert.equal(read.body.unreadCount, 0);
    assert.equal((await inbox(buyer.token, '?unread=true')).body.data.length, 0);
    await api.post('/api/v1/notifications/read-all').set(bearer(creator.token)).expect(200);
    assert.equal((await inbox(creator.token)).body.unreadCount, 0);
    await api.get('/api/v1/notifications').expect(401);
  });

  test('emails and SMS that fail are retried by the worker', async () => {
    sender.fail = true;
    const creator = await listedCreator([{ slug: 'reel', pricePaise: 10_000_00 }]);
    const buyer = await signUp('buyer');
    await buy(buyer.token, creator.serviceIds);
    let stored = await NotificationModel.findOne({ userId: creator.userId }).lean();
    assert.equal(stored!.sms!.status, 'pending');
    assert.equal(stored!.sms!.attempts, 1);
    assert.equal(stored!.sms!.lastError, 'Provider down');

    sender.fail = false;
    assert.equal((await processPendingDeliveries(new Date(Date.now() + 2 * 60 * 1000))).retried, 1);
    stored = await NotificationModel.findOne({ userId: creator.userId }).lean();
    assert.equal(stored!.sms!.status, 'sent');
    assert.equal(sender.sms.length, 1);
  });

  test('deadline reminders go out once', async () => {
    const creator = await listedCreator([{ slug: 'reel', pricePaise: 10_000_00 }]);
    const buyer = await signUp('buyer');
    const { orders } = await buy(buyer.token, creator.serviceIds);
    await OrderModel.updateOne({ _id: orders[0]!.id }, { acceptBy: new Date(Date.now() + 6 * HOUR) });
    assert.equal((await processDueDeadlines()).reminders, 1);
    assert.equal((await processDueDeadlines()).reminders, 0);
    const types = (await inbox(creator.token)).body.data.map((n: { type: string }) => n.type);
    assert.deepEqual(types, ['order.accept_reminder', 'order.placed']);
  });

  test('a recorded payout tells the creator', async () => {
    const { creator, buyer, orderId } = await orderInProgress('ugc-video', 5_000_00);
    await complete(creator.token, buyer.token, orderId);
    await PayoutAccountModel.create({ userId: creator.userId, method: 'upi', accountHolderName: 'Priya Sharma', upiId: 'priya@okaxis' });
    const admin = await adminToken();
    await api.post('/api/v1/admin/payouts').set(bearer(admin)).send({ creatorId: creator.userId, orderIds: [orderId], reference: 'UTR123456' }).expect(201);
    const latest = (await inbox(creator.token)).body.data[0];
    assert.equal(latest.type, 'payout.recorded');
    assert.match(latest.title, /₹5,000/);
  });
});

/** The path and query of a local upload URL, for supertest. */
const localPath = (url: string) => {
  const u = new URL(url);
  return `${u.pathname}${u.search}`;
};

describe('draft uploads', () => {
  test('the creator uploads a file, attaches it to a draft, and the brand can open it', async () => {
    const { creator, buyer, orderId } = await orderInProgress();
    const content = Buffer.from('fake mp4 bytes for a test draft');

    await api.post(`/api/v1/orders/${orderId}/uploads`).set(bearer(creator.token)).send({ fileName: 'a.exe', contentType: 'application/x-msdownload', sizeBytes: 10 }).expect(400);
    await api.post(`/api/v1/orders/${orderId}/uploads`).set(bearer(creator.token)).send({ fileName: 'big.png', contentType: 'image/png', sizeBytes: 26 * 1024 * 1024 }).expect(400);
    await api.post(`/api/v1/orders/${orderId}/uploads`).set(bearer(buyer.token)).send({ fileName: 'a.mp4', contentType: 'video/mp4', sizeBytes: 10 }).expect(403);

    const slot = (await api.post(`/api/v1/orders/${orderId}/uploads`).set(bearer(creator.token)).send({ fileName: '../../Reel draft.mp4', contentType: 'video/mp4', sizeBytes: content.length }).expect(201)).body;
    assert.equal(slot.upload.fileName, 'Reel draft.mp4');
    assert.equal(slot.target.method, 'PUT');

    // Not uploaded yet
    let res = await api.post(`/api/v1/orders/${orderId}/drafts`).set(bearer(creator.token)).send({ uploadIds: [slot.upload.id] }).expect(400);
    assert.equal(res.body.error.code, 'UPLOAD_INCOMPLETE');

    // Wrong type, tampered URL, wrong size
    await api.put(localPath(slot.target.url)).set('Content-Type', 'image/png').send(content).expect(400);
    await api.put(localPath(slot.target.url).replace('sig=', 'sig=x')).set('Content-Type', 'video/mp4').send(content).expect(403);
    await api.put(localPath(slot.target.url)).set('Content-Type', 'video/mp4').send(Buffer.concat([content, content])).expect(400);
    await api.put(localPath(slot.target.url)).set('Content-Type', 'video/mp4').send(content).expect(200);

    res = await api.post(`/api/v1/orders/${orderId}/drafts`).set(bearer(creator.token)).send({ note: 'Cut 1' }).expect(400);
    res = await api.post(`/api/v1/orders/${orderId}/drafts`).set(bearer(creator.token)).send({ uploadIds: [slot.upload.id], note: 'Cut 1' }).expect(200);
    const draft = res.body.order.drafts[0];
    assert.equal(draft.url, undefined);
    assert.deepEqual(draft.files, [{ index: 0, name: 'Reel draft.mp4', contentType: 'video/mp4', sizeBytes: content.length }]);
    assert.equal((await UploadModel.findById(slot.upload.id).lean())!.status, 'attached');

    const link = (await api.get(`/api/v1/orders/${orderId}/drafts/${draft.id}/files/0`).set(bearer(buyer.token)).expect(200)).body;
    const file = await api.get(localPath(link.url)).buffer(true).parse((r, cb) => {
      const chunks: Buffer[] = [];
      r.on('data', (c: Buffer) => chunks.push(c));
      r.on('end', () => cb(null, Buffer.concat(chunks)));
    }).expect(200);
    assert.equal(file.headers['content-type'], 'video/mp4');
    assert.match(String(file.headers['content-disposition']), /^inline; filename="Reel draft.mp4"/);
    assert.equal(file.headers['cross-origin-resource-policy'], 'cross-origin');
    assert.deepEqual(file.body, content);

    const other = await signUp('buyer');
    await api.get(`/api/v1/orders/${orderId}/drafts/${draft.id}/files/0`).set(bearer(other.token)).expect(404);
    await api.get(`/api/v1/orders/${orderId}/drafts/${draft.id}/files/1`).set(bearer(buyer.token)).expect(404);
    const admin = await adminToken();
    await api.get(`/api/v1/admin/orders/${orderId}/drafts/${draft.id}/files/0?download=true`).set(bearer(admin)).expect(200);
  });

  test('uploads never attached to a draft are deleted after a day', async () => {
    const { creator, orderId } = await orderInProgress();
    const slot = (await api.post(`/api/v1/orders/${orderId}/uploads`).set(bearer(creator.token)).send({ fileName: 'x.jpg', contentType: 'image/jpeg', sizeBytes: 3 }).expect(201)).body;
    await api.put(localPath(slot.target.url)).set('Content-Type', 'image/jpeg').send(Buffer.from('abc')).expect(200);
    assert.equal((await deleteExpiredUploads()).deleted, 0);
    assert.equal((await deleteExpiredUploads(new Date(Date.now() + 25 * HOUR))).deleted, 1);
    const upload = await UploadModel.findById(slot.upload.id).lean();
    assert.equal(upload!.status, 'deleted');
    assert.equal(await getFileStorage().head(upload!.key), null);
  });
});

describe('disputes', () => {
  test('a dispute pauses the order; resolving it to continue extends the deadline', async () => {
    const { creator, buyer, orderId } = await orderInProgress();
    await OrderModel.updateOne({ _id: orderId }, { deliverBy: new Date(Date.now() - HOUR) });

    await api.post(`/api/v1/orders/${orderId}/dispute`).set(bearer(buyer.token)).send({ reason: 'not_delivered', description: 'short' }).expect(400);
    let res = await api
      .post(`/api/v1/orders/${orderId}/dispute`)
      .set(bearer(buyer.token))
      .send({ reason: 'not_delivered', description: 'The creator has not replied for a week and the draft is late.', links: ['https://example.com/chat'] })
      .expect(201);
    assert.equal(res.body.dispute.status, 'open');
    assert.equal(res.body.dispute.messages[0].mine, true);
    assert.deepEqual(res.body.order.actions, ['dispute_message']);
    await api.post(`/api/v1/orders/${orderId}/dispute`).set(bearer(creator.token)).send({ reason: 'other', description: 'Opening a second dispute here.' }).expect(409);

    // Paused: no drafts, no cancel
    res = await api.post(`/api/v1/orders/${orderId}/drafts`).set(bearer(creator.token)).send({ url: 'https://drive.google.com/x' }).expect(409);
    await api.post(`/api/v1/orders/${orderId}/cancel`).set(bearer(buyer.token)).send({}).expect(409);
    assert.equal((await inbox(creator.token)).body.data[0].type, 'dispute.updated');

    res = await api.post(`/api/v1/orders/${orderId}/dispute/messages`).set(bearer(creator.token)).send({ text: 'I was unwell, the draft is nearly ready.' }).expect(201);
    assert.equal(res.body.dispute.messages.length, 2);
    res = await api.get(`/api/v1/orders/${orderId}/dispute`).set(bearer(buyer.token)).expect(200);
    assert.deepEqual(res.body.dispute.messages.map((m: { mine: boolean }) => m.mine), [true, false]);

    const admin = await adminToken();
    const list = (await api.get('/api/v1/admin/disputes?status=open').set(bearer(admin)).expect(200)).body;
    assert.equal(list.data.length, 1);
    const disputeId = list.data[0].id;
    const detail = (await api.get(`/api/v1/admin/disputes/${disputeId}`).set(bearer(admin)).expect(200)).body;
    assert.equal(detail.maxRefundPaise, 11_500_00);
    assert.ok(detail.contacts.buyer.phone);
    await api.post(`/api/v1/admin/disputes/${disputeId}/messages`).set(bearer(admin)).send({ text: 'Please share the draft within two days.' }).expect(201);
    const creatorView = (await api.get(`/api/v1/orders/${orderId}/dispute`).set(bearer(creator.token)).expect(200)).body.dispute;
    assert.equal(creatorView.messages[2].by, 'admin');
    assert.equal(creatorView.messages[2].userId, undefined);

    await api.post(`/api/v1/admin/disputes/${disputeId}/resolve`).set(bearer(admin)).send({ outcome: 'continue', note: 'ok' }).expect(400);
    res = await api.post(`/api/v1/admin/disputes/${disputeId}/resolve`).set(bearer(admin)).send({ outcome: 'continue', note: 'Creator will deliver within two days.' }).expect(200);
    assert.equal(res.body.dispute.status, 'resolved');
    assert.equal(res.body.order.status, 'in_progress');
    assert.equal(res.body.order.late, false);
    assert.ok(new Date(res.body.order.deliverBy).getTime() > Date.now() + 47 * HOUR);
    await api.post(`/api/v1/admin/disputes/${disputeId}/resolve`).set(bearer(admin)).send({ outcome: 'complete', note: 'Trying to resolve twice.' }).expect(409);

    const order = (await api.get(`/api/v1/orders/${orderId}`).set(bearer(creator.token)).expect(200)).body.order;
    assert.deepEqual(order.actions, ['submit_draft', 'decline', 'open_dispute']);
    assert.equal(order.dispute.status, 'resolved');
  });

  test('a disputed completed order is held from payout and can be refunded in part', async () => {
    const { creator, buyer, orderId } = await orderInProgress('ugc-video', 5_000_00);
    await complete(creator.token, buyer.token, orderId);
    await PayoutAccountModel.create({ userId: creator.userId, method: 'upi', accountHolderName: 'Priya Sharma', upiId: 'priya@okaxis' });
    await api.post(`/api/v1/orders/${orderId}/dispute`).set(bearer(buyer.token)).send({ reason: 'not_as_briefed', description: 'The video shows a different product to the one in the brief.' }).expect(201);

    const admin = await adminToken();
    assert.equal((await api.get('/api/v1/admin/payouts/owed').set(bearer(admin)).expect(200)).body.data.length, 0);
    const payout = await api.post('/api/v1/admin/payouts').set(bearer(admin)).send({ creatorId: creator.userId, orderIds: [orderId], reference: 'UTR123456' }).expect(409);
    assert.equal(payout.body.error.code, 'ORDERS_NOT_PAYABLE');

    const disputeId = (await api.get('/api/v1/admin/disputes').set(bearer(admin)).expect(200)).body.data[0].id;
    await api.post(`/api/v1/admin/disputes/${disputeId}/resolve`).set(bearer(admin)).send({ outcome: 'refund', note: 'Half refund agreed by both sides.' }).expect(400);
    await api.post(`/api/v1/admin/disputes/${disputeId}/resolve`).set(bearer(admin)).send({ outcome: 'refund', refundPaise: 6_000_00, note: 'Refund more than paid.' }).expect(400);
    const res = await api.post(`/api/v1/admin/disputes/${disputeId}/resolve`).set(bearer(admin)).send({ outcome: 'refund', refundPaise: 2_875_00, note: 'Half refund agreed by both sides.' }).expect(200);
    assert.equal(res.body.order.status, 'cancelled');
    assert.equal(res.body.order.cancellation.reason, 'dispute');
    assert.equal(res.body.order.refund.amountPaise, 2_875_00);
    assert.equal(res.body.order.refund.retainedPaise, 2_875_00);
    assert.equal(res.body.dispute.resolution.outcome, 'refund');
    assert.equal(gateway.refunds.reduce((s, r) => s + r.amountPaise, 0), 2_875_00);
  });

  test('only orders under way, or recently completed and unpaid, can be disputed', async () => {
    const creator = await listedCreator([{ slug: 'reel', pricePaise: 10_000_00 }]);
    const buyer = await signUp('buyer');
    const { orders } = await buy(buyer.token, creator.serviceIds);
    const res = await api.post(`/api/v1/orders/${orders[0]!.id}/dispute`).set(bearer(buyer.token)).send({ reason: 'other', description: 'Trying to dispute before acceptance.' }).expect(409);
    assert.equal(res.body.error.code, 'DISPUTE_NOT_ALLOWED');
    const stranger = await signUp('buyer');
    await api.post(`/api/v1/orders/${orders[0]!.id}/dispute`).set(bearer(stranger.token)).send({ reason: 'other', description: 'Not my order at all, testing.' }).expect(404);
  });

  test('resolving to complete finishes the order', async () => {
    const { creator, orderId } = await orderInProgress();
    await api.post(`/api/v1/orders/${orderId}/drafts`).set(bearer(creator.token)).send({ url: 'https://drive.google.com/file/d/abc' }).expect(200);
    await api.post(`/api/v1/orders/${orderId}/dispute`).set(bearer(creator.token)).send({ reason: 'brand_unresponsive', description: 'The brand keeps asking for things outside the brief.' }).expect(201);
    await OrderModel.updateOne({ _id: orderId }, { reviewBy: new Date(Date.now() - HOUR) });
    assert.equal((await processDueDeadlines()).autoApproved, 0);
    const admin = await adminToken();
    const disputeId = (await api.get('/api/v1/admin/disputes').set(bearer(admin)).expect(200)).body.data[0].id;
    const res = await api.post(`/api/v1/admin/disputes/${disputeId}/resolve`).set(bearer(admin)).send({ outcome: 'complete', note: 'The draft meets the brief.' }).expect(200);
    assert.equal(res.body.order.status, 'completed');
    assert.ok(res.body.order.completedAt);
  });
});

describe('reviews', () => {
  test('the brand rates a completed order once; the rating shows on the creator', async () => {
    const { creator, buyer, orderId } = await orderInProgress('ugc-video', 5_000_00);
    await api.post(`/api/v1/orders/${orderId}/review`).set(bearer(buyer.token)).send({ rating: 5 }).expect(409);
    await complete(creator.token, buyer.token, orderId);

    let order = (await api.get(`/api/v1/orders/${orderId}`).set(bearer(buyer.token)).expect(200)).body.order;
    assert.ok(order.actions.includes('review'));
    await api.post(`/api/v1/orders/${orderId}/review`).set(bearer(buyer.token)).send({ rating: 6 }).expect(400);
    await api.post(`/api/v1/orders/${orderId}/review`).set(bearer(creator.token)).send({ rating: 5 }).expect(403);
    await api.post(`/api/v1/orders/${orderId}/review`).set(bearer(buyer.token)).send({ rating: 4, comment: 'Lovely video, quick turnaround.' }).expect(201);
    await api.post(`/api/v1/orders/${orderId}/review`).set(bearer(buyer.token)).send({ rating: 5 }).expect(409);

    order = (await api.get(`/api/v1/orders/${orderId}`).set(bearer(buyer.token)).expect(200)).body.order;
    assert.equal(order.review.rating, 4);
    assert.ok(!order.actions.includes('review'));
    assert.equal((await inbox(creator.token)).body.data[0].type, 'review.received');

    let reviews = (await api.get(`/api/v1/discovery/creators/${creator.userId}/reviews`).expect(200)).body;
    assert.deepEqual(reviews.rating, { average: 4, count: 1 });
    assert.equal(reviews.breakdown['4'], 1);
    assert.equal(reviews.data[0].brand, 'Asha K.');
    assert.equal(reviews.data[0].comment, 'Lovely video, quick turnaround.');
    const card = (await api.get('/api/v1/discovery/creators?sort=rating').expect(200)).body.data[0];
    assert.deepEqual(card.rating, { average: 4, count: 1 });
    assert.deepEqual((await api.get(`/api/v1/discovery/creators/${creator.userId}`).expect(200)).body.creator.rating, { average: 4, count: 1 });

    const admin = await adminToken();
    const listed = (await api.get('/api/v1/admin/reviews?maxRating=4').set(bearer(admin)).expect(200)).body.data;
    assert.equal(listed.length, 1);
    await api.patch(`/api/v1/admin/reviews/${listed[0].id}`).set(bearer(admin)).send({ hidden: true }).expect(400);
    await api.patch(`/api/v1/admin/reviews/${listed[0].id}`).set(bearer(admin)).send({ hidden: true, reason: 'Contains a phone number' }).expect(200);
    reviews = (await api.get(`/api/v1/discovery/creators/${creator.userId}/reviews`).expect(200)).body;
    assert.deepEqual(reviews.rating, { count: 0 });
    assert.equal(reviews.data.length, 0);
    assert.equal((await CreatorProfileModel.findOne({ userId: creator.userId }).lean())!.rating!.count, 0);
  });
});

describe('reports and receipts', () => {
  test('the summary adds up money in, refunds, revenue and what creators are owed', async () => {
    gateway.refundStatus = 'processed';
    const creator = await listedCreator([{ slug: 'ugc-video', pricePaise: 5_000_00 }, { slug: 'reel', pricePaise: 10_000_00 }, { slug: 'story', pricePaise: 2_000_00 }]);
    const buyer = await signUp('buyer', 'Asha Kapoor');
    const { orders } = await buy(buyer.token, creator.serviceIds);
    // 1: completed (₹5,000 + ₹750 fee); 2: declined before acceptance (booking refunded); 3: balance not paid (booking kept)
    await acceptAndPay(creator.token, buyer.token, orders[0]!.id);
    await complete(creator.token, buyer.token, orders[0]!.id);
    await api.post(`/api/v1/orders/${orders[1]!.id}/decline`).set(bearer(creator.token)).send({}).expect(200);
    await api.post(`/api/v1/orders/${orders[2]!.id}/accept`).set(bearer(creator.token)).expect(200);
    await OrderModel.updateOne({ _id: orders[2]!.id }, { payBy: new Date(Date.now() - HOUR) });
    await processDueDeadlines();

    const admin = await adminToken();
    const report = (await api.get('/api/v1/admin/reports/summary').set(bearer(admin)).expect(200)).body;
    assert.equal(report.collected.bookingPaise, 1_500_00);
    assert.equal(report.collected.balancePaise, 5_250_00);
    assert.equal(report.collected.totalPaise, 6_750_00);
    assert.equal(report.refunded.totalPaise, 500_00);
    assert.equal(report.revenue.feesPaise, 750_00);
    assert.equal(report.revenue.retainedPaise, 500_00);
    assert.equal(report.revenue.totalPaise, 1_250_00);
    assert.deepEqual(report.orders, { placed: 3, placedValuePaise: 19_550_00, completed: 1, cancelled: 2 });
    assert.equal(report.creatorEarningsPaise, 5_000_00);
    assert.equal(report.now.owedToCreatorsPaise, 5_000_00);
    assert.equal(report.daily.length, 30);
    assert.equal(report.daily.at(-1).collectedPaise, 6_750_00);
    assert.equal(report.topCreators[0].earningsPaise, 5_000_00);
    assert.equal(report.topBrands[0].name, 'Asha Kapoor');

    await api.get('/api/v1/admin/reports/summary?from=2026-02-01&to=2026-01-01').set(bearer(admin)).expect(400);
    await api.get('/api/v1/admin/reports/summary?from=2024-01-01&to=2026-01-01').set(bearer(admin)).expect(400);
    await api.get('/api/v1/admin/reports/summary').set(bearer(buyer.token)).expect(403);

    const csv = await api.get('/api/v1/admin/reports/orders.csv').set(bearer(admin)).expect(200);
    assert.match(String(csv.headers['content-type']), /text\/csv/);
    const rows = csv.text.replace(/^﻿/, '').trim().split('\r\n');
    assert.equal(rows.length, 4);
    assert.match(rows[0]!, /^"Order","Placed \(IST date\)"/);
    assert.ok(rows.some((r) => r.includes(orders[0]!.number) && r.includes('"completed"') && r.includes('"5750.00"')));
  });

  test('brands get receipts for their own payments', async () => {
    const { buyer, orderId, paymentId, balancePaymentId } = await orderInProgress();
    const booking = (await api.get(`/api/v1/receipts/${paymentId}`).set(bearer(buyer.token)).expect(200)).body.receipt;
    assert.equal(booking.kind, 'booking');
    assert.equal(booking.totalPaise, 500_00);
    assert.equal(booking.items[0].amountPaise, 500_00);
    assert.equal(booking.items[0].orderTotalPaise, 11_500_00);
    assert.ok(!JSON.stringify(booking).toLowerCase().includes('fee'), 'receipts never show the platform fee');
    assert.equal(booking.business.legalName, 'Influnza');
    assert.equal(booking.billedTo.name, 'Asha Kapoor');
    assert.match(booking.number, /^RCPT-/);

    const balance = (await api.get(`/api/v1/receipts/${balancePaymentId}`).set(bearer(buyer.token)).expect(200)).body.receipt;
    assert.equal(balance.kind, 'balance');
    assert.equal(balance.totalPaise, 11_000_00);

    const order = (await api.get(`/api/v1/orders/${orderId}`).set(bearer(buyer.token)).expect(200)).body.order;
    assert.equal(order.paymentId, paymentId);
    assert.equal(order.balancePaymentId, balancePaymentId);

    const other = await signUp('buyer');
    await api.get(`/api/v1/receipts/${paymentId}`).set(bearer(other.token)).expect(404);
    const admin = await adminToken();
    await api.patch('/api/v1/admin/settings').set(bearer(admin)).send({ business: { legalName: 'Influenzaa Media LLP', gstin: 'bad' } }).expect(400);
    await api.patch('/api/v1/admin/settings').set(bearer(admin)).send({ business: { legalName: 'Influenzaa Media LLP', address: 'Mumbai 400001', gstin: '27ABCDE1234F1Z5' } }).expect(200);
    const viaAdmin = (await api.get(`/api/v1/admin/reports/receipts/${paymentId}`).set(bearer(admin)).expect(200)).body.receipt;
    assert.deepEqual(viaAdmin.business, { legalName: 'Influenzaa Media LLP', address: 'Mumbai 400001', gstin: '27ABCDE1234F1Z5' });
  });
});
