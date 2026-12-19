import type { Request } from 'express';
import { Types, isValidObjectId } from 'mongoose';
import { AppError } from '../../utils/AppError';
import { decrypt, encrypt } from '../../utils/encryption';
import { audit } from '../audit/audit.service';
import { notifyPayout } from '../notifications/orderNotifications';
import { InstagramConnectionModel } from '../instagram/instagramConnection.model';
import { OrderModel } from '../orders/orders.models';
import { STATUS_GROUPS } from '../orders/orders.service';
import { UserModel } from '../users/user.model';
import { PayoutAccountModel, PayoutModel, type PayoutAccountDocument, type PayoutMethod } from './payouts.models';

export interface PayoutAccountInput {
  method: PayoutMethod;
  accountHolderName: string;
  accountNumber?: string;
  ifsc?: string;
  upiId?: string;
}

/** What the creator (and the admin list) sees: never the full account number. */
export function maskedAccount(account: PayoutAccountDocument | null) {
  if (!account) return null;
  return {
    method: account.method,
    accountHolderName: account.accountHolderName,
    ...(account.method === 'bank'
      ? { accountLast4: account.bank?.accountLast4 ?? undefined, ifsc: account.bank?.ifsc ?? undefined }
      : { upiId: account.upiId ?? undefined }),
    updatedAt: (account as unknown as { updatedAt: Date }).updatedAt,
  };
}

function destinationOf(account: PayoutAccountDocument): string {
  return account.method === 'bank' ? `${account.bank?.ifsc} ••••${account.bank?.accountLast4}` : String(account.upiId);
}

// ---------------------------------------------------------------------------
// Creators
// ---------------------------------------------------------------------------

export async function getOwnAccount(userId: string) {
  return maskedAccount(await PayoutAccountModel.findOne({ userId }));
}

export async function saveOwnAccount(userId: string, input: PayoutAccountInput, req: Request) {
  const set =
    input.method === 'bank'
      ? {
          method: 'bank',
          accountHolderName: input.accountHolderName,
          bank: { accountNumberEncrypted: encrypt(input.accountNumber!), accountLast4: input.accountNumber!.slice(-4), ifsc: input.ifsc },
        }
      : { method: 'upi', accountHolderName: input.accountHolderName, upiId: input.upiId };
  const account = await PayoutAccountModel.findOneAndUpdate(
    { userId },
    { $set: set, $unset: input.method === 'bank' ? { upiId: 1 } : { bank: 1 } },
    { upsert: true, returnDocument: 'after', runValidators: true },
  );
  await audit({ action: 'payout.account.updated', actorId: userId, actorRole: 'creator', targetType: 'user', targetId: userId, metadata: { method: input.method } }, req);
  return maskedAccount(account);
}

/** Money a creator has earned, is owed and has been paid. */
export async function getEarnings(creatorId: string) {
  const id = new Types.ObjectId(creatorId);
  const [owed, inProgress, paidTotal, payouts] = await Promise.all([
    OrderModel.find({ creatorId: id, status: 'completed', 'payout.payoutId': { $exists: false } })
      .select('number service.title pricePaise completedAt')
      .sort({ completedAt: 1 })
      .lean(),
    OrderModel.aggregate<{ total: number; count: number }>([
      { $match: { creatorId: id, status: { $in: STATUS_GROUPS.active.filter((s) => s !== 'awaiting_acceptance' && s !== 'awaiting_payment') } } },
      { $group: { _id: null, total: { $sum: '$pricePaise' }, count: { $sum: 1 } } },
    ]),
    PayoutModel.aggregate<{ total: number }>([{ $match: { creatorId: id } }, { $group: { _id: null, total: { $sum: '$amountPaise' } } }]),
    PayoutModel.find({ creatorId: id }).sort({ paidAt: -1 }).limit(50).lean(),
  ]);
  return {
    /** Completed orders not paid out yet */
    pendingPaise: owed.reduce((sum, o) => sum + o.pricePaise, 0),
    /** Orders being worked on (balance paid), earned once completed */
    inProgressPaise: inProgress[0]?.total ?? 0,
    paidPaise: paidTotal[0]?.total ?? 0,
    pendingOrders: owed.map((o) => ({ id: String(o._id), number: o.number, title: o.service.title, pricePaise: o.pricePaise, completedAt: o.completedAt })),
    payouts: payouts.map((p) => ({
      id: String(p._id),
      amountPaise: p.amountPaise,
      orders: p.orderIds.length,
      method: p.method,
      destination: p.destination,
      reference: p.reference,
      paidAt: p.paidAt,
    })),
  };
}

// ---------------------------------------------------------------------------
// Admins
// ---------------------------------------------------------------------------

async function creatorNames(ids: Types.ObjectId[]) {
  const [users, connections] = await Promise.all([
    UserModel.find({ _id: { $in: ids } }).select('name email phone').lean(),
    InstagramConnectionModel.find({ userId: { $in: ids }, status: 'active' }).select('userId username').lean(),
  ]);
  const handle = new Map(connections.map((c) => [String(c.userId), c.username]));
  return new Map(users.map((u) => [String(u._id), { id: String(u._id), name: u.name, username: handle.get(String(u._id)) ?? undefined, email: u.email, phone: u.phone }]));
}

/** Creators who are owed money, largest first, with masked payout details. */
export async function listOwedCreators() {
  const rows = await OrderModel.aggregate<{ _id: Types.ObjectId; amountPaise: number; orders: number; oldestCompletedAt: Date }>([
    // Orders with an open dispute are held until an admin resolves it
    { $match: { status: 'completed', 'payout.payoutId': { $exists: false }, 'dispute.status': { $ne: 'open' } } },
    { $group: { _id: '$creatorId', amountPaise: { $sum: '$pricePaise' }, orders: { $sum: 1 }, oldestCompletedAt: { $min: '$completedAt' } } },
    { $sort: { amountPaise: -1 } },
    { $limit: 500 },
  ]);
  const ids = rows.map((r) => r._id);
  const [names, accounts] = await Promise.all([creatorNames(ids), PayoutAccountModel.find({ userId: { $in: ids } })]);
  const accountOf = new Map(accounts.map((a) => [String(a.userId), a]));
  return rows.map((r) => {
    const person = names.get(String(r._id));
    return {
      creator: { id: String(r._id), name: person?.name ?? 'Creator', username: person?.username },
      amountPaise: r.amountPaise,
      orders: r.orders,
      oldestCompletedAt: r.oldestCompletedAt,
      account: maskedAccount(accountOf.get(String(r._id)) ?? null),
    };
  });
}

/** Everything needed to pay one creator, including the full account number. Audited. */
export async function owedToCreator(creatorId: string, adminId: string, req: Request) {
  if (!isValidObjectId(creatorId)) throw new AppError(404, 'NOT_FOUND', 'Creator not found');
  const id = new Types.ObjectId(creatorId);
  const [names, account, orders] = await Promise.all([
    creatorNames([id]),
    PayoutAccountModel.findOne({ userId: id }),
    OrderModel.find({ creatorId: id, status: 'completed', 'payout.payoutId': { $exists: false }, 'dispute.status': { $ne: 'open' } })
      .select('number service.title pricePaise completedAt')
      .sort({ completedAt: 1 })
      .lean(),
  ]);
  const person = names.get(creatorId);
  if (!person) throw new AppError(404, 'NOT_FOUND', 'Creator not found');
  await audit({ action: 'payout.account.viewed', actorId: adminId, actorRole: 'admin', targetType: 'user', targetId: creatorId }, req);
  return {
    creator: person,
    account: account
      ? {
          ...maskedAccount(account),
          ...(account.method === 'bank' && account.bank?.accountNumberEncrypted ? { accountNumber: decrypt(account.bank.accountNumberEncrypted) } : {}),
        }
      : null,
    orders: orders.map((o) => ({ id: String(o._id), number: o.number, title: o.service.title, pricePaise: o.pricePaise, completedAt: o.completedAt })),
    amountPaise: orders.reduce((sum, o) => sum + o.pricePaise, 0),
  };
}

/**
 * Records a payout the admin made outside Influenzaa. Claims each order
 * atomically, so two admins cannot record the same order twice.
 */
export async function recordPayout(input: { creatorId: string; orderIds: string[]; reference: string; note?: string }, adminId: string, req: Request) {
  if (!isValidObjectId(input.creatorId) || !input.orderIds.every((id) => isValidObjectId(id))) {
    throw new AppError(404, 'NOT_FOUND', 'Creator or order not found');
  }
  const account = await PayoutAccountModel.findOne({ userId: input.creatorId });
  if (!account) throw new AppError(409, 'NO_PAYOUT_ACCOUNT', 'This creator has not added bank details yet');

  const orderIds = [...new Set(input.orderIds)].map((id) => new Types.ObjectId(id));
  const filter = { _id: { $in: orderIds }, creatorId: new Types.ObjectId(input.creatorId), status: 'completed' as const, 'payout.payoutId': { $exists: false }, 'dispute.status': { $ne: 'open' as const } };
  const orders = await OrderModel.find(filter).select('pricePaise').lean();
  if (orders.length !== orderIds.length) {
    throw new AppError(409, 'ORDERS_NOT_PAYABLE', 'Some of these orders are not completed, are under dispute, belong to another creator or were already paid out. Reload and try again.');
  }

  const payoutId = new Types.ObjectId();
  const now = new Date();
  const claimed = await OrderModel.updateMany(filter, { $set: { 'payout.payoutId': payoutId, 'payout.paidAt': now } });
  if (claimed.modifiedCount !== orderIds.length) {
    // Another admin recorded some of them meanwhile: release ours and stop
    await OrderModel.updateMany({ 'payout.payoutId': payoutId }, { $unset: { payout: 1 } });
    throw new AppError(409, 'ORDERS_NOT_PAYABLE', 'Some of these orders were just paid out by someone else. Reload and try again.');
  }
  const payout = await PayoutModel.create({
    _id: payoutId,
    creatorId: input.creatorId,
    orderIds,
    amountPaise: orders.reduce((sum, o) => sum + o.pricePaise, 0),
    method: account.method,
    destination: destinationOf(account),
    reference: input.reference,
    note: input.note,
    paidAt: now,
    paidBy: adminId,
  });
  await audit(
    { action: 'payout.recorded', actorId: adminId, actorRole: 'admin', targetType: 'payout', targetId: String(payout._id), metadata: { creatorId: input.creatorId, amountPaise: payout.amountPaise, orders: orderIds.length, reference: input.reference } },
    req,
  );
  await notifyPayout(input.creatorId, payout.amountPaise, orderIds.length, input.reference);
  return payout;
}

export async function listPayouts(query: { creatorId?: string; page: number; limit: number }) {
  const filter = query.creatorId && isValidObjectId(query.creatorId) ? { creatorId: new Types.ObjectId(query.creatorId) } : {};
  const [payouts, total] = await Promise.all([
    PayoutModel.find(filter).sort({ paidAt: -1 }).skip((query.page - 1) * query.limit).limit(query.limit).lean(),
    PayoutModel.countDocuments(filter),
  ]);
  const names = await creatorNames([...new Set(payouts.map((p) => String(p.creatorId)))].map((id) => new Types.ObjectId(id)));
  const admins = await UserModel.find({ _id: { $in: payouts.map((p) => p.paidBy) } }).select('name').lean();
  const adminName = new Map(admins.map((a) => [String(a._id), a.name]));
  return {
    data: payouts.map((p) => {
      const person = names.get(String(p.creatorId));
      return {
        id: String(p._id),
        creator: { id: String(p.creatorId), name: person?.name ?? 'Creator', username: person?.username },
        amountPaise: p.amountPaise,
        orders: p.orderIds.length,
        method: p.method,
        destination: p.destination,
        reference: p.reference,
        note: p.note,
        paidAt: p.paidAt,
        paidBy: adminName.get(String(p.paidBy)) ?? 'Admin',
      };
    }),
    pagination: { page: query.page, limit: query.limit, total, totalPages: Math.max(1, Math.ceil(total / query.limit)) },
  };
}
