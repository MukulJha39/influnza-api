import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { Types } from 'mongoose';
import app from '../../app';
import { clearDatabase, startTestDatabase, stopTestDatabase } from '../../test/helpers';
import { AuditLogModel } from '../audit/auditLog.model';
import { hashPassword } from '../auth/auth.service';
import { OrderModel } from '../orders/orders.models';
import { UserModel } from '../users/user.model';
import { PayoutAccountModel } from './payouts.models';

const api = request(app);
let counter = 0;

before(startTestDatabase);
after(stopTestDatabase);
beforeEach(clearDatabase);

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

async function signUp(role: 'creator' | 'buyer', name = `Test ${role}`) {
  const phone = `95${String(10000000 + ++counter).padStart(8, '0')}`;
  const reg = await api.post('/api/v1/auth/register').send({ role, name, phone }).expect(201);
  const res = await api.post('/api/v1/auth/verify-otp').send({ phone, purpose: 'register', code: reg.body.otp.devCode }).expect(200);
  return { token: res.body.accessToken as string, userId: res.body.user.id as string };
}

async function adminToken() {
  await UserModel.create({ role: 'admin', status: 'active', name: 'Ops', email: 'ops@influenzaa.test', passwordHash: await hashPassword('admin password 123') });
  return (await api.post('/api/v1/admin/auth/login').send({ email: 'ops@influenzaa.test', password: 'admin password 123' }).expect(200)).body.accessToken as string;
}

/** An order stored directly in a given state; the order flow itself is tested in orders.test.ts. */
async function orderFor(creatorId: string, pricePaise: number, status: 'completed' | 'in_progress' = 'completed') {
  const total = pricePaise + Math.round(pricePaise * 0.15);
  const created = await OrderModel.create({
    number: `INF-T${++counter}`,
    buyerId: new Types.ObjectId(),
    creatorId,
    paymentId: new Types.ObjectId(),
    line: 0,
    status,
    service: {
      serviceId: new Types.ObjectId(), creatorId, categoryId: new Types.ObjectId(), categoryName: 'Instagram Reel', categorySlug: 'reel',
      requiresPosting: true, title: `Reel ${counter}`, pricePaise, feePaise: total - pricePaise, bookingPaise: 500_00, deliveryDays: 5, revisionsIncluded: 1,
    },
    brief: { requirements: 'Show the product in a short reel please.', links: [] },
    pricePaise,
    feeBps: 1500,
    feePaise: total - pricePaise,
    totalPaise: total,
    bookingPaise: 500_00,
    balancePaise: total - 500_00,
    balancePaidAt: new Date(),
    ...(status === 'completed' ? { completedAt: new Date() } : {}),
  });
  return String(created._id);
}

describe('creator payout details', () => {
  test('bank details are validated, stored encrypted and shown masked', async () => {
    const creator = await signUp('creator');
    assert.equal((await api.get('/api/v1/payouts/account').set(bearer(creator.token)).expect(200)).body.account, null);

    await api.put('/api/v1/payouts/account').set(bearer(creator.token)).send({ method: 'bank', accountHolderName: 'Priya Sharma', accountNumber: '12ab', ifsc: 'HDFC0001234' }).expect(400);
    await api.put('/api/v1/payouts/account').set(bearer(creator.token)).send({ method: 'bank', accountHolderName: 'Priya Sharma', accountNumber: '50100012345678', ifsc: 'BAD' }).expect(400);
    const res = await api
      .put('/api/v1/payouts/account')
      .set(bearer(creator.token))
      .send({ method: 'bank', accountHolderName: 'Priya Sharma', accountNumber: '50100012345678', ifsc: 'hdfc0001234' })
      .expect(200);
    assert.deepEqual([res.body.account.accountLast4, res.body.account.ifsc], ['5678', 'HDFC0001234']);
    assert.ok(!JSON.stringify(res.body).includes('50100012345678'));

    const stored = (await PayoutAccountModel.findOne({ userId: creator.userId }).lean())!;
    assert.ok(stored.bank!.accountNumberEncrypted!.startsWith('v1.'));
    assert.ok(!JSON.stringify(stored).includes('50100012345678'));

    // UPI is not accepted for now: payouts go to bank accounts only
    await api.put('/api/v1/payouts/account').set(bearer(creator.token)).send({ method: 'upi', accountHolderName: 'Priya Sharma', upiId: 'priya@okhdfcbank' }).expect(400);
    assert.equal((await PayoutAccountModel.findOne({ userId: creator.userId }).lean())!.bank!.accountLast4, '5678');
  });

  test('only creators have payout details and earnings', async () => {
    const buyer = await signUp('buyer');
    await api.get('/api/v1/payouts/account').set(bearer(buyer.token)).expect(403);
    await api.get('/api/v1/payouts/earnings').expect(401);
  });
});

describe('payouts', () => {
  test('admin sees who is owed, pays one creator, and the creator sees it', async () => {
    const creator = await signUp('creator', 'Priya Sharma');
    const other = await signUp('creator', 'Rohan Mehta');
    const [a, b] = [await orderFor(creator.userId, 10_000_00), await orderFor(creator.userId, 3_000_00)];
    await orderFor(creator.userId, 7_000_00, 'in_progress');
    const otherOrder = await orderFor(other.userId, 2_000_00);
    const token = await adminToken();

    let earnings = (await api.get('/api/v1/payouts/earnings').set(bearer(creator.token)).expect(200)).body;
    assert.deepEqual([earnings.pendingPaise, earnings.inProgressPaise, earnings.paidPaise], [13_000_00, 7_000_00, 0]);

    const owed = (await api.get('/api/v1/admin/payouts/owed').set(bearer(token)).expect(200)).body.data;
    assert.deepEqual(owed.map((r: { creator: { name: string }; amountPaise: number; orders: number }) => [r.creator.name, r.amountPaise, r.orders]), [
      ['Priya Sharma', 13_000_00, 2],
      ['Rohan Mehta', 2_000_00, 1],
    ]);
    assert.equal(owed[0].account, null);

    // No payout details yet
    let res = await api.post('/api/v1/admin/payouts').set(bearer(token)).send({ creatorId: creator.userId, orderIds: [a], reference: 'UTR123456' }).expect(409);
    assert.equal(res.body.error.code, 'NO_PAYOUT_ACCOUNT');

    await api.put('/api/v1/payouts/account').set(bearer(creator.token)).send({ method: 'bank', accountHolderName: 'Priya Sharma', accountNumber: '50100012345678', ifsc: 'HDFC0001234' }).expect(200);
    const detail = (await api.get(`/api/v1/admin/payouts/owed/${creator.userId}`).set(bearer(token)).expect(200)).body;
    assert.equal(detail.account.accountNumber, '50100012345678', 'admins see the full number to make the transfer');
    assert.equal(detail.amountPaise, 13_000_00);
    assert.equal(await AuditLogModel.countDocuments({ action: 'payout.account.viewed' }), 1);

    // Another creator's order, or an order that is not completed, cannot be included
    res = await api.post('/api/v1/admin/payouts').set(bearer(token)).send({ creatorId: creator.userId, orderIds: [a, otherOrder], reference: 'UTR123456' }).expect(409);
    assert.equal(res.body.error.code, 'ORDERS_NOT_PAYABLE');

    res = await api.post('/api/v1/admin/payouts').set(bearer(token)).send({ creatorId: creator.userId, orderIds: [a, b], reference: 'UTR123456', note: 'March payout' }).expect(201);
    assert.equal(res.body.payout.amountPaise, 13_000_00);
    // Recording the same orders twice is refused
    await api.post('/api/v1/admin/payouts').set(bearer(token)).send({ creatorId: creator.userId, orderIds: [a], reference: 'UTR999999' }).expect(409);

    earnings = (await api.get('/api/v1/payouts/earnings').set(bearer(creator.token)).expect(200)).body;
    assert.deepEqual([earnings.pendingPaise, earnings.paidPaise], [0, 13_000_00]);
    assert.equal(earnings.payouts[0].reference, 'UTR123456');
    assert.equal(earnings.payouts[0].destination, 'HDFC0001234 ••••5678');

    const order = (await api.get(`/api/v1/orders/${a}`).set(bearer(creator.token)).expect(200)).body.order;
    assert.equal(order.payoutStatus, 'paid');

    const history = (await api.get('/api/v1/admin/payouts').set(bearer(token)).expect(200)).body;
    assert.equal(history.data.length, 1);
    assert.equal(history.data[0].paidBy, 'Ops');
    assert.deepEqual((await api.get('/api/v1/admin/payouts/owed').set(bearer(token)).expect(200)).body.data.map((r: { creator: { name: string } }) => r.creator.name), ['Rohan Mehta']);
    await api.get('/api/v1/admin/payouts/owed').set(bearer(creator.token)).expect(403);
  });
});
