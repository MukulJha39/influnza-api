import crypto from 'node:crypto';
import type { Request } from 'express';
import { Types, isValidObjectId, type PipelineStage } from 'mongoose';
import { MockPaymentGateway, getPaymentGateway, PaymentGatewayError } from '../../integrations/payments';
import { AppError } from '../../utils/AppError';
import { audit } from '../audit/audit.service';
import { ServiceCategoryModel } from '../catalog/catalog.models';
import { handlesOf, unlockedCreators } from '../creators/creatorIdentity';
import { CreatorProfileModel } from '../creators/creatorProfile.model';
import { listedCreatorsPipeline } from '../discovery/discovery.service';
import { notifyOrder } from '../notifications/orderNotifications';
import { imageUrl } from '../uploads/imageUploads.service';
import { filesForDraft, markAttached } from '../uploads/uploads.service';
import { canOpenDispute } from '../disputes/disputeRules';
import { canReview } from '../reviews/reviews.service';
import { CampaignApplicationModel, CampaignModel } from '../campaigns/campaign.models';
import { InstagramConnectionModel } from '../instagram/instagramConnection.model';
import { CreatorServiceModel } from '../services/creatorService.model';
import { maskIdentity } from '../social/contactDetails';
import { bookingFor, feeFor, getPlatformSettings } from '../settings/platformSettings';
import { UserModel } from '../users/user.model';
import {
  CartModel,
  MAX_CART_ITEMS,
  OrderModel,
  PaymentModel,
  type CancelReason,
  type OrderDocument,
  type OrderStatus,
  type PaymentDocument,
  type PaymentKind,
} from './orders.models';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** Creator must accept a booked order within this time, or it is cancelled and the booking refunded. */
export const ACCEPT_WINDOW_HOURS = 48;
/** After the creator accepts, the brand must pay the balance within this time, or the order is cancelled. */
export const PAYMENT_WINDOW_HOURS = 48;
/** Brand must review a draft within this time, or it is approved automatically. */
export const REVIEW_WINDOW_HOURS = 72;
/** After approval, the creator has this long to publish and share the live link. */
export const POST_WINDOW_HOURS = 72;
/** A revision request gives the creator at least this long, even past the delivery date. */
export const REVISION_MIN_HOURS = 72;

type Actor = 'buyer' | 'creator' | 'admin' | 'system';

const addHours = (date: Date, hours: number) => new Date(date.getTime() + hours * HOUR_MS);
const addDays = (date: Date, days: number) => new Date(date.getTime() + days * DAY_MS);

// ---------------------------------------------------------------------------
// Creators and services that can be booked
// ---------------------------------------------------------------------------

/** Ids of the given creators that are listed in discovery (and so can be booked). */
export async function listedCreatorIds(creatorIds: Types.ObjectId[]): Promise<Set<string>> {
  if (!creatorIds.length) return new Set();
  const rows = await CreatorProfileModel.aggregate<{ userId: Types.ObjectId }>([
    ...listedCreatorsPipeline({ userId: { $in: creatorIds } }),
    { $project: { _id: 0, userId: 1 } },
  ]);
  return new Set(rows.map((r) => String(r.userId)));
}

export interface CreatorBrief {
  id: string;
  name: string;
  username?: string;
  profilePictureUrl?: string;
}

/**
 * Creators' public names and pictures (never contact details). The Instagram
 * username is included only for the ids in `reveal`: see creatorIdentity.ts.
 */
export async function creatorBriefs(creatorIds: Array<Types.ObjectId | string>, reveal: Set<string> | 'all' = new Set()): Promise<Map<string, CreatorBrief>> {
  const ids = [...new Set(creatorIds.map(String))].map((id) => new Types.ObjectId(id));
  const [users, connections, profiles] = await Promise.all([
    UserModel.find({ _id: { $in: ids } }).select('name').lean(),
    InstagramConnectionModel.find({ userId: { $in: ids }, status: 'active' }).select('userId username profilePictureUrl').lean(),
    CreatorProfileModel.find({ userId: { $in: ids } }).select('userId manualVerification.instagramHandle photo').lean(),
  ]);
  const conn = new Map(connections.map((c) => [String(c.userId), c]));
  const prof = new Map(profiles.map((p) => [String(p.userId), p]));
  return new Map(
    users.map((u) => {
      const id = String(u._id);
      const c = conn.get(id);
      return [
        id,
        {
          id,
          name: u.name,
          username: reveal === 'all' || reveal.has(id) ? (c?.username ?? prof.get(id)?.manualVerification?.instagramHandle ?? undefined) : undefined,
          profilePictureUrl: imageUrl(prof.get(id)?.photo) ?? c?.profilePictureUrl ?? undefined,
        },
      ];
    }),
  );
}

// ---------------------------------------------------------------------------
// Cart
// ---------------------------------------------------------------------------

interface CartLine {
  serviceId: string;
  title: string;
  description?: string;
  category: { slug: string; name: string } | null;
  /** The creator's price */
  pricePaise: number;
  feePaise: number;
  /** Paid at checkout */
  bookingPaise: number;
  deliveryDays: number;
  revisionsIncluded: number;
  creator: CreatorBrief | null;
  available: boolean;
  /** Why the item cannot be bought right now */
  unavailableReason?: string;
}

/** The cart with live prices, fees and availability (server side only: brands never see the fee). */
async function cartWithFees(buyerId: string) {
  const [cart, { platformFeeBps, bookingAmountPaise }] = await Promise.all([CartModel.findOne({ buyerId }).lean(), getPlatformSettings()]);
  const serviceIds = cart?.items.map((i) => i.serviceId) ?? [];
  const services = serviceIds.length ? await CreatorServiceModel.find({ _id: { $in: serviceIds } }).lean() : [];
  const byId = new Map(services.map((s) => [String(s._id), s]));
  const creatorIds = [...new Set(services.map((s) => String(s.creatorId)))].map((id) => new Types.ObjectId(id));
  const [listed, briefs, handles, categories] = await Promise.all([
    listedCreatorIds(creatorIds),
    unlockedCreators(buyerId, creatorIds).then((unlocked) => creatorBriefs(creatorIds, unlocked)),
    handlesOf(creatorIds),
    ServiceCategoryModel.find({ _id: { $in: services.map((s) => s.categoryId) } }).select('slug name active').lean(),
  ]);
  const categoryById = new Map(categories.map((c) => [String(c._id), c]));

  const items: CartLine[] = (cart?.items ?? []).map((item) => {
    const service = byId.get(String(item.serviceId));
    if (!service) {
      return {
        serviceId: String(item.serviceId), title: 'Service removed', category: null, pricePaise: 0, feePaise: 0, bookingPaise: 0,
        deliveryDays: 0, revisionsIncluded: 0, creator: null, available: false, unavailableReason: 'The creator removed this service',
      };
    }
    const category = categoryById.get(String(service.categoryId));
    let unavailableReason: string | undefined;
    if (service.status !== 'active') unavailableReason = 'The creator paused this service';
    else if (!listed.has(String(service.creatorId))) unavailableReason = 'This creator is not taking bookings right now';
    else if (!category?.active) unavailableReason = 'This type of service is no longer offered';
    const feePaise = feeFor(service.pricePaise, platformFeeBps);
    return {
      serviceId: String(service._id),
      title: maskIdentity(service.title, handles.get(String(service.creatorId))),
      description: maskIdentity(service.description, handles.get(String(service.creatorId))) ?? undefined,
      category: category ? { slug: category.slug, name: category.name } : null,
      pricePaise: service.pricePaise,
      feePaise,
      bookingPaise: bookingFor(service.pricePaise + feePaise, bookingAmountPaise),
      deliveryDays: service.deliveryDays,
      revisionsIncluded: service.revisionsIncluded ?? 0,
      creator: briefs.get(String(service.creatorId)) ?? null,
      available: !unavailableReason,
      unavailableReason,
    };
  });

  const payable = items.filter((i) => i.available);
  const subtotalPaise = payable.reduce((sum, i) => sum + i.pricePaise, 0);
  const feePaise = payable.reduce((sum, i) => sum + i.feePaise, 0);
  const payNowPaise = payable.reduce((sum, i) => sum + i.bookingPaise, 0);
  return {
    items,
    feeBps: platformFeeBps,
    bookingAmountPaise,
    subtotalPaise,
    feePaise,
    totalPaise: subtotalPaise + feePaise,
    /** Booking amounts, paid at checkout */
    payNowPaise,
    /** Paid per order, after each creator accepts */
    payLaterPaise: subtotalPaise + feePaise - payNowPaise,
    maxItems: MAX_CART_ITEMS,
  };
}

/**
 * The cart as the brand sees it: each price is the listed price, with the
 * platform fee already included and not shown on its own.
 */
export async function getCartView(buyerId: string) {
  const cart = await cartWithFees(buyerId);
  return {
    items: cart.items.map(({ pricePaise, feePaise, ...item }) => ({ ...item, pricePaise: pricePaise + feePaise })),
    bookingAmountPaise: cart.bookingAmountPaise,
    totalPaise: cart.totalPaise,
    /** Booking amounts, paid at checkout */
    payNowPaise: cart.payNowPaise,
    /** Paid per order, after each creator accepts */
    payLaterPaise: cart.payLaterPaise,
    maxItems: cart.maxItems,
  };
}

export async function addToCart(buyerId: string, serviceId: string) {
  const service = isValidObjectId(serviceId) ? await CreatorServiceModel.findById(serviceId).lean() : null;
  if (!service || service.status !== 'active') throw new AppError(404, 'NOT_FOUND', 'This service is not available');
  if (!(await listedCreatorIds([service.creatorId])).has(String(service.creatorId))) {
    throw new AppError(409, 'CREATOR_UNAVAILABLE', 'This creator is not taking bookings right now');
  }
  const cart = await CartModel.findOneAndUpdate(
    { buyerId },
    { $setOnInsert: { buyerId, items: [] } },
    { upsert: true, returnDocument: 'after' },
  );
  if (!cart!.items.some((i) => String(i.serviceId) === serviceId)) {
    if (cart!.items.length >= MAX_CART_ITEMS) {
      throw new AppError(409, 'CART_FULL', `Your cart can hold up to ${MAX_CART_ITEMS} services. Check out or remove one first.`);
    }
    // $ne guard keeps a double click from adding the same service twice
    await CartModel.updateOne(
      { buyerId, 'items.serviceId': { $ne: service._id } },
      { $push: { items: { serviceId: service._id, addedAt: new Date() } } },
    );
  }
  return getCartView(buyerId);
}

export async function removeFromCart(buyerId: string, serviceId: string) {
  if (isValidObjectId(serviceId)) {
    await CartModel.updateOne({ buyerId }, { $pull: { items: { serviceId: new Types.ObjectId(serviceId) } } });
  }
  return getCartView(buyerId);
}

// ---------------------------------------------------------------------------
// Checkout and payment
// ---------------------------------------------------------------------------

export interface BriefInput {
  requirements: string;
  links: string[];
}

/** Creates a payment for every item in the cart and the matching gateway order. */
export async function createCheckout(buyerId: string, brief: BriefInput, req: Request) {
  const cart = await cartWithFees(buyerId);
  if (!cart.items.length) throw new AppError(409, 'CART_EMPTY', 'Your cart is empty');
  const unavailable = cart.items.filter((i) => !i.available);
  if (unavailable.length) {
    throw new AppError(
      409,
      'CART_HAS_UNAVAILABLE_ITEMS',
      'Some services in your cart can no longer be booked. Remove them to continue.',
      unavailable.map((i) => ({ path: i.serviceId, message: i.unavailableReason ?? 'Unavailable' })),
    );
  }

  const services = await CreatorServiceModel.find({ _id: { $in: cart.items.map((i) => i.serviceId) } }).lean();
  const serviceById = new Map(services.map((s) => [String(s._id), s]));
  const categories = await ServiceCategoryModel.find({ _id: { $in: services.map((s) => s.categoryId) } }).lean();
  const categoryById = new Map(categories.map((c) => [String(c._id), c]));

  const lines = cart.items.map((item) => {
    const s = serviceById.get(item.serviceId)!;
    const c = categoryById.get(String(s.categoryId))!;
    return {
      serviceId: s._id,
      creatorId: s.creatorId,
      categoryId: c._id,
      categoryName: c.name,
      categorySlug: c.slug,
      requiresPosting: c.requiresPosting !== false,
      title: s.title,
      description: s.description ?? undefined,
      pricePaise: s.pricePaise,
      feePaise: feeFor(s.pricePaise, cart.feeBps),
      bookingPaise: bookingFor(s.pricePaise + feeFor(s.pricePaise, cart.feeBps), cart.bookingAmountPaise),
      deliveryDays: s.deliveryDays,
      revisionsIncluded: s.revisionsIncluded ?? 0,
    };
  });
  const subtotalPaise = lines.reduce((sum, l) => sum + l.pricePaise, 0);
  const feePaise = lines.reduce((sum, l) => sum + l.feePaise, 0);
  // Only the booking amounts are charged now
  const amountPaise = lines.reduce((sum, l) => sum + l.bookingPaise, 0);

  const gateway = getPaymentGateway();
  const paymentId = new Types.ObjectId();
  let gatewayOrder;
  try {
    gatewayOrder = await gateway.createOrder({
      amountPaise,
      receipt: String(paymentId),
      notes: { paymentId: String(paymentId), buyerId },
    });
  } catch (error) {
    console.error('[payments] could not create gateway order', (error as Error).message);
    throw new AppError(502, 'PAYMENT_GATEWAY_UNAVAILABLE', 'Payments are unavailable right now. Please try again in a moment.');
  }

  const payment = await PaymentModel.create({
    _id: paymentId,
    buyerId,
    kind: 'booking',
    status: 'created',
    provider: gateway.provider,
    gatewayOrderId: gatewayOrder.id,
    feeBps: cart.feeBps,
    subtotalPaise,
    feePaise,
    amountPaise,
    lines,
    brief,
  });
  const buyer = await UserModel.findById(buyerId).select('name email phone').lean();
  await audit(
    { action: 'payment.created', actorId: buyerId, actorRole: 'buyer', targetType: 'payment', targetId: String(payment._id), metadata: { kind: 'booking', amountPaise, lines: lines.length, gatewayOrderId: gatewayOrder.id } },
    req,
  );
  return checkoutSession(payment, buyer);
}

/** One booking line for a creator hired from a campaign post (built by the campaigns module). */
export interface HireLine {
  campaignId: Types.ObjectId;
  applicationId: Types.ObjectId;
  creatorId: Types.ObjectId;
  categoryId: Types.ObjectId;
  categoryName: string;
  categorySlug: string;
  requiresPosting: boolean;
  title: string;
  description?: string;
  /** The creator's quote */
  pricePaise: number;
  deliveryDays: number;
  revisionsIncluded: number;
}

/**
 * Starts (or resumes) the booking payment for hiring one creator from a
 * campaign post. One open payment per application, so two tabs cannot hire twice.
 */
export async function createHirePayment(buyerId: string, hire: HireLine, brief: BriefInput, req: Request) {
  const { platformFeeBps, bookingAmountPaise } = await getPlatformSettings();
  const feePaise = feeFor(hire.pricePaise, platformFeeBps);
  const bookingPaise = bookingFor(hire.pricePaise + feePaise, bookingAmountPaise);
  const buyer = await UserModel.findById(buyerId).select('name email phone').lean();

  const open = await PaymentModel.findOne({ buyerId, kind: 'booking', status: 'created', 'lines.applicationId': hire.applicationId, amountPaise: bookingPaise, feeBps: platformFeeBps });
  if (open) return checkoutSession(open, buyer);

  const gateway = getPaymentGateway();
  const paymentId = new Types.ObjectId();
  let gatewayOrder;
  try {
    gatewayOrder = await gateway.createOrder({ amountPaise: bookingPaise, receipt: String(paymentId), notes: { paymentId: String(paymentId), buyerId, kind: 'hire' } });
  } catch (error) {
    console.error('[payments] could not create gateway order', (error as Error).message);
    throw new AppError(502, 'PAYMENT_GATEWAY_UNAVAILABLE', 'Payments are unavailable right now. Please try again in a moment.');
  }
  const payment = await PaymentModel.create({
    _id: paymentId,
    buyerId,
    kind: 'booking',
    status: 'created',
    provider: gateway.provider,
    gatewayOrderId: gatewayOrder.id,
    feeBps: platformFeeBps,
    subtotalPaise: hire.pricePaise,
    feePaise,
    amountPaise: bookingPaise,
    lines: [{ ...hire, feePaise, bookingPaise }],
    brief,
  });
  await audit(
    { action: 'payment.created', actorId: buyerId, actorRole: 'buyer', targetType: 'payment', targetId: String(payment._id), metadata: { kind: 'hire', amountPaise: bookingPaise, applicationId: String(hire.applicationId), gatewayOrderId: gatewayOrder.id } },
    req,
  );
  return checkoutSession(payment, buyer);
}

function checkoutSession(payment: PaymentDocument, buyer: { name?: string; email?: string | null; phone?: string | null } | null) {
  const gateway = getPaymentGateway();
  return {
    payment: paymentView(payment),
    gateway: {
      provider: gateway.provider,
      keyId: gateway.keyId,
      orderId: payment.gatewayOrderId,
      amountPaise: payment.amountPaise,
      currency: 'INR' as const,
    },
    prefill: { name: buyer?.name, email: buyer?.email ?? undefined, contact: buyer?.phone ?? undefined },
  };
}

/**
 * Starts (or resumes) paying an accepted order's balance. One open payment per
 * order, so the brand cannot pay the same balance twice from two tabs.
 */
export async function createBalancePayment(orderId: string, buyerId: string, req: Request) {
  const order = await loadParticipantOrder(orderId, buyerId, 'buyer');
  if (order.status !== 'awaiting_payment') throw stateError(order, 'This order has no balance to pay right now');
  if (order.payBy && order.payBy <= new Date()) throw stateError(order, 'The time to pay this balance has passed');
  const buyer = await UserModel.findById(buyerId).select('name email phone').lean();

  const open = await PaymentModel.findOne({ orderId: order._id, kind: 'balance', status: 'created', amountPaise: order.balancePaise });
  if (open) return checkoutSession(open, buyer);

  const gateway = getPaymentGateway();
  const paymentId = new Types.ObjectId();
  let gatewayOrder;
  try {
    gatewayOrder = await gateway.createOrder({
      amountPaise: order.balancePaise,
      receipt: String(paymentId),
      notes: { paymentId: String(paymentId), buyerId, order: order.number },
    });
  } catch (error) {
    console.error('[payments] could not create gateway order', (error as Error).message);
    throw new AppError(502, 'PAYMENT_GATEWAY_UNAVAILABLE', 'Payments are unavailable right now. Please try again in a moment.');
  }
  const payment = await PaymentModel.create({
    _id: paymentId,
    buyerId,
    kind: 'balance',
    orderId: order._id,
    status: 'created',
    provider: gateway.provider,
    gatewayOrderId: gatewayOrder.id,
    feeBps: order.feeBps,
    subtotalPaise: order.pricePaise,
    feePaise: order.feePaise,
    amountPaise: order.balancePaise,
  });
  await audit(
    { action: 'payment.created', actorId: buyerId, actorRole: 'buyer', targetType: 'payment', targetId: String(payment._id), metadata: { kind: 'balance', order: order.number, amountPaise: order.balancePaise, gatewayOrderId: gatewayOrder.id } },
    req,
  );
  return checkoutSession(payment, buyer);
}

function paymentView(p: PaymentDocument | (PaymentDocument & Record<string, unknown>)) {
  return {
    id: String(p._id),
    kind: (p.kind ?? 'booking') as PaymentKind,
    orderId: p.orderId ? String(p.orderId) : undefined,
    status: p.status,
    amountPaise: p.amountPaise,
    paidAt: p.paidAt,
  };
}

const ORDER_NUMBER_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

function newOrderNumber(): string {
  const bytes = crypto.randomBytes(8);
  return `INF-${Array.from(bytes, (b) => ORDER_NUMBER_ALPHABET[b % ORDER_NUMBER_ALPHABET.length]).join('')}`;
}

/** Records a paid payment. Safe to run more than once (browser and webhook may both confirm). */
async function fulfilPayment(payment: PaymentDocument, gatewayPaymentId: string, method: string | undefined): Promise<void> {
  if (payment.kind === 'balance') return fulfilBalance(payment, gatewayPaymentId, method);
  const now = new Date();
  const createdLines: number[] = [];
  for (const [line, l] of (payment.lines ?? []).entries()) {
    const totalPaise = l.pricePaise + l.feePaise;
    const balancePaise = totalPaise - l.bookingPaise;
    // A creator hired from a campaign post already agreed: the order starts accepted
    const accepted = l.applicationId
      ? balancePaise > 0
        ? { status: 'awaiting_payment', acceptedAt: now, payBy: addHours(now, PAYMENT_WINDOW_HOURS), events: [{ type: 'hired', actor: 'buyer', at: now }] }
        : { status: 'in_progress', acceptedAt: now, deliverBy: addDays(now, l.deliveryDays), events: [{ type: 'hired', actor: 'buyer', at: now }] }
      : { status: 'awaiting_acceptance', acceptBy: addHours(now, ACCEPT_WINDOW_HOURS), events: [{ type: 'placed', actor: 'buyer', at: now }] };
    for (let attempt = 0; ; attempt++) {
      try {
        const result = await OrderModel.updateOne(
          { paymentId: payment._id, line },
          {
            $setOnInsert: {
              number: newOrderNumber(),
              buyerId: payment.buyerId,
              creatorId: l.creatorId,
              paymentId: payment._id,
              line,
              service: l,
              brief: payment.brief,
              pricePaise: l.pricePaise,
              feeBps: payment.feeBps,
              feePaise: l.feePaise,
              totalPaise,
              bookingPaise: l.bookingPaise,
              balancePaise,
              ...accepted,
            },
          },
          { upsert: true },
        );
        if (result.upsertedCount) createdLines.push(line);
        break;
      } catch (error) {
        // Order number collision (very unlikely): try another number
        const duplicateNumber = (error as { code?: number; message?: string }).code === 11000 && /number/.test((error as Error).message);
        if (!duplicateNumber || attempt >= 3) throw error;
      }
    }
  }

  const marked = await markPaid(payment, gatewayPaymentId, method, now);
  const serviceIds = (payment.lines ?? []).map((l) => l.serviceId).filter(Boolean);
  if (serviceIds.length) await CartModel.updateOne({ buyerId: payment.buyerId }, { $pull: { items: { serviceId: { $in: serviceIds } } } });
  if (marked) {
    await audit({
      action: 'payment.captured',
      actorId: String(payment.buyerId),
      actorRole: 'buyer',
      targetType: 'payment',
      targetId: String(payment._id),
      metadata: { kind: 'booking', amountPaise: payment.amountPaise, gatewayPaymentId, orders: payment.lines?.length ?? 0 },
    });
  }
  if (createdLines.length) {
    for (const order of await OrderModel.find({ paymentId: payment._id, line: { $in: createdLines } })) {
      if (order.service.applicationId) await markHired(order);
      await notifyOrder(order, order.service.applicationId ? 'hired' : 'placed');
    }
  }
}

/** Links a hire's order to its application and counts it on the campaign (once per order). */
async function markHired(order: OrderDocument): Promise<void> {
  const hired = await CampaignApplicationModel.updateOne(
    { _id: order.service.applicationId, orderId: { $exists: false } },
    { $set: { status: 'hired', orderId: order._id, hiredAt: new Date() }, $unset: { declineNote: 1 } },
  );
  if (!hired.modifiedCount) return;
  const campaign = await CampaignModel.findOneAndUpdate({ _id: order.service.campaignId }, { $inc: { hiredCount: 1 } }, { returnDocument: 'after' });
  // Every place filled: close the post
  if (campaign && campaign.status === 'open' && campaign.hiredCount >= campaign.creatorsNeeded) {
    await CampaignModel.updateOne({ _id: campaign._id, status: 'open' }, { $set: { status: 'closed', closed: { reason: 'filled', at: new Date() } } });
  }
  await audit({ action: 'campaign.hired', actorId: String(order.buyerId), actorRole: 'buyer', targetType: 'campaign', targetId: String(order.service.campaignId), metadata: { order: order.number, applicationId: String(order.service.applicationId) } });
}

async function markPaid(payment: PaymentDocument, gatewayPaymentId: string, method: string | undefined, now: Date): Promise<boolean> {
  const marked = await PaymentModel.updateOne(
    { _id: payment._id, status: { $ne: 'paid' } },
    { $set: { status: 'paid', gatewayPaymentId, method, paidAt: now }, $unset: { failureReason: 1 } },
  );
  return marked.modifiedCount > 0;
}

/** The balance is paid: work starts and the delivery clock begins. */
async function fulfilBalance(payment: PaymentDocument, gatewayPaymentId: string, method: string | undefined): Promise<void> {
  const now = new Date();
  const order = await OrderModel.findById(payment.orderId);
  if (!order) throw new AppError(500, 'ORDER_MISSING', 'The order for this payment no longer exists');
  const alreadyThis = order.balancePaymentId && String(order.balancePaymentId) === String(payment._id);

  let started = alreadyThis ? order : null;
  if (!started) {
    started = await transition(
      { _id: order._id, balancePaymentId: { $exists: false } },
      ['awaiting_payment'],
      {
        status: 'in_progress',
        balancePaymentId: payment._id,
        balancePaidAt: now,
        deliverBy: addDays(now, order.service.deliveryDays),
      },
      { type: 'balance_paid', actor: 'buyer' },
      { unset: { payBy: 1 } },
    );
  }
  const marked = await markPaid(payment, gatewayPaymentId, method, now);
  if (marked) {
    await audit({
      action: 'payment.captured',
      actorId: String(payment.buyerId),
      actorRole: 'buyer',
      targetType: 'payment',
      targetId: String(payment._id),
      metadata: { kind: 'balance', order: order.number, amountPaise: payment.amountPaise, gatewayPaymentId },
    });
  }
  if (started && !alreadyThis) await notifyOrder(started, 'balance_paid');
  // Paid after the order was cancelled, or a second payment for the same balance: give it all back
  if (!started) await refundOrphanPayment(payment._id, gatewayPaymentId, order.number);
}

/** Refunds a whole payment that no longer belongs to a live order. Idempotent. */
async function refundOrphanPayment(paymentId: Types.ObjectId, gatewayPaymentId: string, orderNumber: string): Promise<void> {
  const payment = await PaymentModel.findOne({ _id: paymentId, 'orphanRefund.gatewayRefundId': { $exists: false } });
  if (!payment) return;
  try {
    const refund = await getPaymentGateway().refund(gatewayPaymentId, payment.amountPaise, { order: orderNumber, reason: 'order_not_payable' });
    await PaymentModel.updateOne({ _id: paymentId }, { $set: { 'orphanRefund.gatewayRefundId': refund.id, 'orphanRefund.at': new Date() }, $unset: { 'orphanRefund.lastError': 1 } });
    await audit({ action: 'payment.orphan_refunded', targetType: 'payment', targetId: String(paymentId), metadata: { order: orderNumber, gatewayRefundId: refund.id, amountPaise: payment.amountPaise } });
  } catch (error) {
    const message = (error as Error).message.slice(0, 300);
    await PaymentModel.updateOne({ _id: paymentId }, { $set: { 'orphanRefund.lastError': message } });
    await audit({ action: 'payment.orphan_refund_failed', outcome: 'failure', targetType: 'payment', targetId: String(paymentId), metadata: { order: orderNumber, error: message } });
  }
}

/**
 * Confirms a payment with the gateway itself (never trusting the browser for
 * the amount), captures it if needed, then creates the orders.
 */
async function confirmWithGateway(payment: PaymentDocument, gatewayPaymentId: string): Promise<void> {
  const gateway = getPaymentGateway();
  let gp = await gateway.fetchPayment(gatewayPaymentId);
  if (gp.orderId !== payment.gatewayOrderId || gp.amountPaise !== payment.amountPaise) {
    await audit({ action: 'payment.mismatch', outcome: 'failure', targetType: 'payment', targetId: String(payment._id), metadata: { gatewayPaymentId, gatewayOrderId: gp.orderId, amountPaise: gp.amountPaise } });
    throw new AppError(400, 'PAYMENT_MISMATCH', 'This payment does not match your order. Contact support if you were charged.');
  }
  if (gp.status === 'authorized') {
    try {
      gp = await gateway.capturePayment(gatewayPaymentId, payment.amountPaise);
    } catch (error) {
      // Captured meanwhile (webhook or auto-capture)? Check again.
      gp = await gateway.fetchPayment(gatewayPaymentId);
      if (gp.status !== 'captured') throw error;
    }
  }
  if (gp.status !== 'captured') {
    throw new AppError(402, 'PAYMENT_NOT_COMPLETED', 'Your payment has not gone through. You have not been charged for these orders.');
  }
  await fulfilPayment(payment, gatewayPaymentId, gp.method);
}

async function loadOwnPayment(buyerId: string, paymentId: string): Promise<PaymentDocument> {
  const payment = isValidObjectId(paymentId) ? await PaymentModel.findOne({ _id: paymentId, buyerId }) : null;
  if (!payment) throw new AppError(404, 'NOT_FOUND', 'Checkout not found');
  return payment;
}

async function ordersForPayment(payment: PaymentDocument) {
  const orders =
    payment.kind === 'balance'
      ? await OrderModel.find({ _id: payment.orderId })
      : await OrderModel.find({ paymentId: payment._id }).sort({ line: 1 });
  const { creators: briefs } = await namesFor(orders, 'buyer');
  return orders.map((o) => orderSummary(o, 'buyer', briefs));
}

/** The browser's confirmation after Razorpay Checkout succeeds. */
export async function verifyCheckout(
  buyerId: string,
  paymentId: string,
  input: { gatewayOrderId: string; gatewayPaymentId: string; signature: string },
) {
  const payment = await loadOwnPayment(buyerId, paymentId);
  if (payment.status !== 'paid') {
    const gateway = getPaymentGateway();
    if (input.gatewayOrderId !== payment.gatewayOrderId || !gateway.verifyPaymentSignature({ orderId: input.gatewayOrderId, paymentId: input.gatewayPaymentId, signature: input.signature })) {
      await audit({ action: 'payment.signature_invalid', outcome: 'failure', actorId: buyerId, actorRole: 'buyer', targetType: 'payment', targetId: paymentId });
      throw new AppError(400, 'PAYMENT_SIGNATURE_INVALID', 'We could not confirm this payment. Contact support if you were charged.');
    }
    try {
      await confirmWithGateway(payment, input.gatewayPaymentId);
    } catch (error) {
      if (error instanceof PaymentGatewayError) {
        throw new AppError(502, 'PAYMENT_GATEWAY_UNAVAILABLE', 'We could not reach the payment provider to confirm your payment. If you were charged, your orders will appear shortly.');
      }
      throw error;
    }
  }
  const fresh = (await PaymentModel.findById(payment._id))!;
  return { payment: paymentView(fresh), orders: await ordersForPayment(fresh) };
}

/** Development only (PAYMENT_PROVIDER=mock): completes a checkout without a real payment. */
export async function mockPay(buyerId: string, paymentId: string) {
  const gateway = getPaymentGateway();
  if (gateway.provider !== 'mock') throw new AppError(404, 'NOT_FOUND', 'Not found');
  const payment = await loadOwnPayment(buyerId, paymentId);
  const gatewayPaymentId = MockPaymentGateway.paymentIdFor(payment.gatewayOrderId);
  return verifyCheckout(buyerId, paymentId, {
    gatewayOrderId: payment.gatewayOrderId,
    gatewayPaymentId,
    signature: MockPaymentGateway.signatureFor(payment.gatewayOrderId, gatewayPaymentId),
  });
}

/** Status of one checkout, for the page the browser returns to. */
export async function getCheckout(buyerId: string, paymentId: string) {
  const payment = await loadOwnPayment(buyerId, paymentId);
  return { payment: paymentView(payment), orders: payment.status === 'paid' ? await ordersForPayment(payment) : [] };
}

interface RazorpayWebhook {
  event: string;
  payload?: {
    payment?: { entity?: { id: string; order_id: string; status: string; error_description?: string } };
    order?: { entity?: { id: string } };
    refund?: { entity?: { id: string; status: string; amount: number } };
  };
}

/** Razorpay webhook (signature already verified). Every handler is idempotent. */
export async function handleGatewayWebhook(body: RazorpayWebhook): Promise<string> {
  const paymentEntity = body.payload?.payment?.entity;
  switch (body.event) {
    case 'payment.captured':
    case 'order.paid': {
      if (!paymentEntity) return 'ignored';
      const payment = await PaymentModel.findOne({ gatewayOrderId: paymentEntity.order_id });
      if (!payment) return 'unknown_order';
      if (payment.status === 'paid') return 'already_paid';
      await confirmWithGateway(payment, paymentEntity.id);
      return 'paid';
    }
    case 'payment.failed': {
      if (!paymentEntity) return 'ignored';
      await PaymentModel.updateOne(
        { gatewayOrderId: paymentEntity.order_id, status: 'created' },
        { $set: { status: 'failed', failedAt: new Date(), failureReason: paymentEntity.error_description?.slice(0, 300) } },
      );
      return 'failed';
    }
    case 'refund.processed':
    case 'refund.failed': {
      const refund = body.payload?.refund?.entity;
      if (!refund) return 'ignored';
      const processed = body.event === 'refund.processed';
      const order = await OrderModel.findOneAndUpdate(
        { refund: { $exists: true }, 'refund.parts': { $elemMatch: { gatewayRefundId: refund.id, status: 'pending' } } },
        {
          $set: processed
            ? { 'refund.parts.$.status': 'processed', 'refund.parts.$.processedAt': new Date() }
            : { 'refund.parts.$.status': 'failed', 'refund.lastError': 'Refund failed at the payment provider' },
        },
        { returnDocument: 'after' },
      );
      if (!order) return 'unknown_refund';
      await settleRefundStatus(order._id);
      await audit({ action: `order.refund.${processed ? 'processed' : 'failed'}`, targetType: 'order', targetId: String(order._id), outcome: processed ? 'success' : 'failure', metadata: { gatewayRefundId: refund.id, amountPaise: refund.amount } });
      return body.event;
    }
    default:
      return 'ignored';
  }
}

// ---------------------------------------------------------------------------
// Order state machine
// ---------------------------------------------------------------------------

/** Late = the creator missed the delivery date (or posting date after approval). */
export function isLate(order: Pick<OrderDocument, 'status' | 'deliverBy' | 'postBy'>, now = new Date()): boolean {
  if ((order.status === 'in_progress' || order.status === 'revision_requested') && order.deliverBy) return order.deliverBy < now;
  if (order.status === 'approved' && order.postBy) return order.postBy < now;
  return false;
}

/**
 * Moves an order from one of `from` to a new state atomically. Returns null
 * when the order is not (or no longer) in an allowed state.
 */
export async function transition(
  filter: Record<string, unknown>,
  from: OrderStatus[],
  set: Record<string, unknown>,
  event: { type: string; actor: Actor; note?: string },
  extra: { unset?: Record<string, 1>; inc?: Record<string, number>; push?: Record<string, unknown>; duringDispute?: boolean } = {},
): Promise<OrderDocument | null> {
  return OrderModel.findOneAndUpdate(
    // An open dispute pauses the order: only the admin resolving it (duringDispute) may change it
    { ...filter, status: { $in: from }, ...(extra.duringDispute ? {} : { 'dispute.status': { $ne: 'open' } }) },
    {
      $set: set,
      ...(extra.unset ? { $unset: extra.unset } : {}),
      ...(extra.inc ? { $inc: extra.inc } : {}),
      $push: { events: { ...event, at: new Date() }, ...(extra.push ?? {}) },
    },
    { returnDocument: 'after' },
  );
}

/** Loads an order the user takes part in, or 404 (never revealing others' orders). */
async function loadParticipantOrder(orderId: string, userId: string, role: 'buyer' | 'creator'): Promise<OrderDocument> {
  const order = isValidObjectId(orderId)
    ? await OrderModel.findOne({ _id: orderId, [role === 'buyer' ? 'buyerId' : 'creatorId']: userId })
    : null;
  if (!order) throw new AppError(404, 'NOT_FOUND', 'Order not found');
  return order;
}

function stateError(order: OrderDocument, message: string): AppError {
  return new AppError(409, 'INVALID_ORDER_STATE', message, { status: order.status });
}

async function auditOrder(action: string, order: OrderDocument, actor: { id?: string; role: Actor }, metadata: Record<string, unknown> = {}, req?: Request) {
  await audit(
    { action: `order.${action}`, actorId: actor.id, actorRole: actor.role, targetType: 'order', targetId: String(order._id), metadata: { number: order.number, ...metadata } },
    req,
  );
}

export async function acceptOrder(orderId: string, creatorId: string, req: Request) {
  const order = await loadParticipantOrder(orderId, creatorId, 'creator');
  const now = new Date();
  // Work starts once the brand pays the balance; if the booking covered everything, it starts now
  const balanceDue = balanceOf(order) > 0;
  const updated = await transition(
    { _id: order._id, acceptBy: { $gt: now } },
    ['awaiting_acceptance'],
    balanceDue
      ? { status: 'awaiting_payment', acceptedAt: now, payBy: addHours(now, PAYMENT_WINDOW_HOURS) }
      : { status: 'in_progress', acceptedAt: now, deliverBy: addDays(now, order.service.deliveryDays) },
    { type: 'accepted', actor: 'creator' },
    { unset: { acceptBy: 1 } },
  );
  if (!updated) throw stateError(order, order.status === 'awaiting_acceptance' ? 'The time to accept this order has passed' : 'This order is not waiting for you to accept it');
  await auditOrder('accepted', updated, { id: creatorId, role: 'creator' }, {}, req);
  await notifyOrder(updated, 'accepted');
  return updated;
}

export async function declineOrder(orderId: string, creatorId: string, note: string | undefined, req: Request) {
  const order = await loadParticipantOrder(orderId, creatorId, 'creator');
  const updated = await cancelWithRefund({ _id: order._id }, ['awaiting_acceptance', 'awaiting_payment', 'in_progress'], 'creator_declined', 'creator', note, 'policy');
  if (!updated) throw stateError(order, 'This order can no longer be declined');
  await auditOrder('declined', updated, { id: creatorId, role: 'creator' }, { note }, req);
  await notifyOrder(updated, 'cancelled');
  return updated;
}

export async function submitDraft(orderId: string, creatorId: string, draft: { url?: string; note?: string; uploadIds?: string[] }, req: Request) {
  const order = await loadParticipantOrder(orderId, creatorId, 'creator');
  if (!['in_progress', 'revision_requested'].includes(order.status) || order.dispute?.status === 'open') {
    throw stateError(order, 'You cannot submit a draft for this order right now');
  }
  const files = await filesForDraft(order, draft.uploadIds ?? []);
  const now = new Date();
  const updated = await transition(
    { _id: order._id },
    ['in_progress', 'revision_requested'],
    { status: 'draft_submitted', reviewBy: addHours(now, REVIEW_WINDOW_HOURS) },
    { type: 'draft_submitted', actor: 'creator', note: draft.note },
    { push: { drafts: { url: draft.url, files: files.length ? files : undefined, note: draft.note, submittedAt: now } } },
  );
  if (!updated) throw stateError(order, 'You cannot submit a draft for this order right now');
  await markAttached(files.map((f) => f.uploadId));
  await auditOrder('draft_submitted', updated, { id: creatorId, role: 'creator' }, { url: draft.url, files: files.length }, req);
  await notifyOrder(updated, 'draft_submitted');
  return updated;
}

/** Approves the latest draft. Services without posting complete here. */
async function approveDraft(order: OrderDocument, actor: 'buyer' | 'system'): Promise<OrderDocument | null> {
  const now = new Date();
  const last = order.drafts.length - 1;
  if (last < 0) return null;
  const decision = actor === 'system' ? 'auto_approved' : 'approved';
  const base = {
    [`drafts.${last}.decision`]: decision,
    [`drafts.${last}.reviewedAt`]: now,
    approvedAt: now,
  };
  const set = order.service.requiresPosting
    ? { ...base, status: 'approved', postBy: addHours(now, POST_WINDOW_HOURS) }
    : { ...base, status: 'completed', completedAt: now };
  return transition(
    { _id: order._id, drafts: { $size: order.drafts.length }, ...(actor === 'system' ? { reviewBy: { $lte: now } } : {}) },
    ['draft_submitted'],
    set,
    { type: decision === 'auto_approved' ? 'auto_approved' : 'approved', actor },
    { unset: { reviewBy: 1 } },
  );
}

export async function approveOrder(orderId: string, buyerId: string, req: Request) {
  const order = await loadParticipantOrder(orderId, buyerId, 'buyer');
  const updated = order.status === 'draft_submitted' ? await approveDraft(order, 'buyer') : null;
  if (!updated) throw stateError(order, 'There is no draft waiting for your approval');
  await auditOrder('approved', updated, { id: buyerId, role: 'buyer' }, {}, req);
  await notifyOrder(updated, 'approved');
  return updated;
}

export async function requestRevision(orderId: string, buyerId: string, feedback: string, req: Request) {
  const order = await loadParticipantOrder(orderId, buyerId, 'buyer');
  if (order.status !== 'draft_submitted') throw stateError(order, 'There is no draft waiting for your review');
  if (order.revisionsUsed >= order.service.revisionsIncluded) {
    throw new AppError(409, 'NO_REVISIONS_LEFT', order.service.revisionsIncluded
      ? `This service includes ${order.service.revisionsIncluded} ${order.service.revisionsIncluded === 1 ? 'revision' : 'revisions'}, and all have been used`
      : 'This service does not include revisions');
  }
  const now = new Date();
  const last = order.drafts.length - 1;
  const minimum = addHours(now, REVISION_MIN_HOURS);
  const updated = await transition(
    { _id: order._id, drafts: { $size: order.drafts.length }, revisionsUsed: order.revisionsUsed },
    ['draft_submitted'],
    {
      status: 'revision_requested',
      [`drafts.${last}.decision`]: 'revision_requested',
      [`drafts.${last}.feedback`]: feedback,
      [`drafts.${last}.reviewedAt`]: now,
      deliverBy: order.deliverBy && order.deliverBy > minimum ? order.deliverBy : minimum,
    },
    { type: 'revision_requested', actor: 'buyer', note: feedback },
    { unset: { reviewBy: 1 }, inc: { revisionsUsed: 1 } },
  );
  if (!updated) throw stateError(order, 'This draft has already been reviewed');
  await auditOrder('revision_requested', updated, { id: buyerId, role: 'buyer' }, {}, req);
  await notifyOrder(updated, 'revision_requested');
  return updated;
}

export async function submitLivePost(orderId: string, creatorId: string, url: string, req: Request) {
  const order = await loadParticipantOrder(orderId, creatorId, 'creator');
  const now = new Date();
  const updated = await transition(
    { _id: order._id },
    ['approved'],
    { status: 'completed', livePostUrl: url, completedAt: now },
    { type: 'posted', actor: 'creator' },
    { unset: { postBy: 1 } },
  );
  if (!updated) throw stateError(order, 'Share the live post link after the brand approves your draft');
  await auditOrder('posted', updated, { id: creatorId, role: 'creator' }, { url }, req);
  await notifyOrder(updated, 'completed');
  return updated;
}

/**
 * Brand cancellation:
 * - before the creator accepts: the booking amount is refunded in full;
 * - after acceptance, before paying the balance: the booking amount is kept;
 * - once the creator is late: everything paid is refunded except the platform fee
 *   (brands see only the refund amount, never the fee).
 */
export async function buyerCancel(orderId: string, buyerId: string, note: string | undefined, req: Request) {
  const order = await loadParticipantOrder(orderId, buyerId, 'buyer');
  const now = new Date();
  let updated: OrderDocument | null = null;
  if (order.status === 'awaiting_acceptance') {
    updated = await cancelWithRefund({ _id: order._id }, ['awaiting_acceptance'], 'buyer_cancelled', 'buyer', note, 'policy');
  } else if (order.status === 'awaiting_payment') {
    updated = await cancelWithRefund({ _id: order._id, balancePaymentId: { $exists: false } }, ['awaiting_payment'], 'buyer_cancelled', 'buyer', note, 'none');
  } else if (isLate(order, now)) {
    updated = await cancelWithRefund(
      {
        _id: order._id,
        $or: [
          { status: { $in: ['in_progress', 'revision_requested'] }, deliverBy: { $lt: now } },
          { status: 'approved', postBy: { $lt: now } },
        ],
      },
      ['in_progress', 'revision_requested', 'approved'],
      'late_delivery',
      'buyer',
      note,
      'policy',
    );
  }
  if (!updated) {
    throw stateError(order, 'You can cancel before paying the balance, or if the creator misses the delivery date');
  }
  await auditOrder('cancelled', updated, { id: buyerId, role: 'buyer' }, { reason: updated.cancellation?.reason }, req);
  await notifyOrder(updated, 'cancelled');
  return updated;
}

export type RefundMode = 'policy' | 'full' | 'none';
/** A mode, or an exact amount (dispute resolutions) */
export type RefundChoice = RefundMode | { amountPaise: number };

/** Orders placed before the booking amount existed were paid in full at checkout. */
const bookingOf = (o: Pick<OrderDocument, 'bookingPaise' | 'totalPaise'>) => o.bookingPaise ?? o.totalPaise;
const balanceOf = (o: Pick<OrderDocument, 'balancePaise'>) => o.balancePaise ?? 0;

/** What the brand has paid for this order so far. */
export function paidFor(o: Pick<OrderDocument, 'bookingPaise' | 'balancePaise' | 'balancePaidAt' | 'totalPaise'>): number {
  return bookingOf(o) + (o.balancePaidAt ? balanceOf(o) : 0);
}

/** Before this point the creator has not started work. */
const BEFORE_WORK: OrderStatus[] = ['awaiting_acceptance', 'awaiting_payment'];

/**
 * The refund rules:
 * - policy, before work starts (creator declined or did not accept, brand cancelled before acceptance): everything paid;
 * - policy, after work starts (creator declined or was late): everything paid except the platform fee;
 * - full: everything paid; none: nothing (brand did not pay the balance in time, or withdrew after acceptance).
 */
function refundAmounts(order: OrderDocument, mode: RefundChoice) {
  const paid = paidFor(order);
  let amountPaise = 0;
  if (typeof mode === 'object') amountPaise = Math.max(0, Math.min(paid, mode.amountPaise));
  else if (mode === 'full') amountPaise = paid;
  else if (mode === 'policy') amountPaise = BEFORE_WORK.includes(order.status) ? paid : Math.max(0, paid - order.feePaise);
  return { amountPaise, retainedPaise: paid - amountPaise };
}

/** Takes the refund from the balance payment first, then from this order's share of the booking payment. */
function refundParts(order: OrderDocument, amountPaise: number) {
  const parts: Array<{ paymentId: Types.ObjectId; kind: PaymentKind; amountPaise: number; status: 'pending' }> = [];
  let left = amountPaise;
  if (left > 0 && order.balancePaidAt && order.balancePaymentId) {
    const fromBalance = Math.min(left, balanceOf(order));
    if (fromBalance > 0) parts.push({ paymentId: order.balancePaymentId, kind: 'balance', amountPaise: fromBalance, status: 'pending' });
    left -= fromBalance;
  }
  if (left > 0) parts.push({ paymentId: order.paymentId, kind: 'booking', amountPaise: Math.min(left, bookingOf(order)), status: 'pending' });
  return parts;
}

export async function cancelWithRefund(
  filter: Record<string, unknown>,
  from: OrderStatus[],
  reason: CancelReason,
  by: Actor,
  note: string | undefined,
  mode: RefundChoice,
  options: { duringDispute?: boolean } = {},
): Promise<OrderDocument | null> {
  const current = await OrderModel.findOne({
    ...filter,
    status: { $in: from },
    ...(options.duringDispute ? {} : { 'dispute.status': { $ne: 'open' } }),
  });
  if (!current) return null;
  const { amountPaise, retainedPaise } = refundAmounts(current, mode);
  const now = new Date();
  // The status precondition makes the amounts above still valid when this succeeds
  const cancelled = await transition(
    { ...filter, status: current.status, balancePaidAt: current.balancePaidAt ?? { $exists: false } },
    [current.status],
    {
      status: 'cancelled',
      cancellation: { reason, by, note, at: now },
      refund: {
        status: amountPaise > 0 ? 'pending' : 'processed',
        amountPaise,
        retainedPaise,
        parts: refundParts(current, amountPaise),
        requestedAt: now,
        attempts: 0,
        ...(amountPaise > 0 ? {} : { processedAt: now }),
      },
    },
    { type: 'cancelled', actor: by, note: note ?? reason },
    { unset: { acceptBy: 1, payBy: 1, reviewBy: 1, postBy: 1 }, duringDispute: options.duringDispute },
  );
  if (cancelled && amountPaise > 0) return (await startRefund(cancelled._id)) ?? cancelled;
  return cancelled;
}

/** Sets the overall refund status from its parts: processed when all are, failed when any failed. */
async function settleRefundStatus(orderId: Types.ObjectId): Promise<OrderDocument | null> {
  const order = await OrderModel.findById(orderId);
  const parts = order?.refund?.parts ?? [];
  if (!order || !parts.length || order.refund?.status === 'processed') return order;
  const status = parts.every((p) => p.status === 'processed') ? 'processed' : parts.some((p) => p.status === 'failed') ? 'failed' : 'pending';
  if (status === order.refund!.status) return order;
  const settled = await OrderModel.findOneAndUpdate(
    { _id: orderId, 'refund.status': order.refund!.status },
    {
      $set: { 'refund.status': status, ...(status === 'processed' ? { 'refund.processedAt': new Date() } : {}) },
      ...(status === 'processed' ? { $unset: { 'refund.lastError': 1 } } : {}),
      $push: { events: { type: status === 'processed' ? 'refund_processed' : 'refund_failed', actor: 'system', at: new Date() } },
    },
    { returnDocument: 'after' },
  );
  if (settled && status === 'processed' && (settled.refund?.amountPaise ?? 0) > 0) await notifyOrder(settled, 'refund_processed');
  return settled;
}

/**
 * Sends each part of a cancelled order's refund that has not reached the
 * gateway yet. Claims the order first so two processes never refund it twice.
 * A failure leaves the part for the deadline sweep to retry.
 */
export async function startRefund(orderId: Types.ObjectId | string): Promise<OrderDocument | null> {
  const now = new Date();
  const claimed = await OrderModel.findOneAndUpdate(
    {
      _id: orderId,
      'refund.status': 'pending',
      'refund.parts': { $elemMatch: { status: 'pending', gatewayRefundId: { $exists: false } } },
      $or: [{ 'refund.lockedUntil': { $exists: false } }, { 'refund.lockedUntil': { $lt: now } }],
    },
    { $set: { 'refund.lockedUntil': new Date(now.getTime() + 2 * 60 * 1000) }, $inc: { 'refund.attempts': 1 } },
    { returnDocument: 'after' },
  );
  if (!claimed) return null;

  let lastError: string | undefined;
  for (const [index, part] of (claimed.refund!.parts ?? []).entries()) {
    if (part.status !== 'pending' || part.gatewayRefundId) continue;
    const payment = await PaymentModel.findById(part.paymentId).select('gatewayPaymentId').lean();
    try {
      if (!payment?.gatewayPaymentId) throw new Error(`The ${part.kind} payment has no gateway payment id`);
      const refund = await getPaymentGateway().refund(payment.gatewayPaymentId, part.amountPaise, {
        order: claimed.number,
        reason: claimed.cancellation?.reason ?? 'cancelled',
      });
      const status = refund.status === 'failed' ? 'failed' : refund.status === 'processed' ? 'processed' : 'pending';
      await OrderModel.updateOne(
        { _id: claimed._id, [`refund.parts.${index}.gatewayRefundId`]: { $exists: false } },
        {
          $set: {
            [`refund.parts.${index}.gatewayRefundId`]: refund.id,
            [`refund.parts.${index}.status`]: status,
            ...(status === 'processed' ? { [`refund.parts.${index}.processedAt`]: new Date() } : {}),
          },
          ...(status === 'pending' ? { $push: { events: { type: 'refund_started', actor: 'system', at: new Date() } } } : {}),
        },
      );
      await audit({ action: 'order.refund.started', targetType: 'order', targetId: String(claimed._id), metadata: { number: claimed.number, part: part.kind, gatewayRefundId: refund.id, amountPaise: refund.amountPaise, status: refund.status } });
    } catch (error) {
      lastError = (error as Error).message.slice(0, 300);
      console.warn(`[orders] refund (${part.kind}) for ${claimed.number} failed: ${lastError}`);
      await audit({ action: 'order.refund.start_failed', outcome: 'failure', targetType: 'order', targetId: String(claimed._id), metadata: { number: claimed.number, part: part.kind, error: lastError } });
    }
  }
  await OrderModel.updateOne(
    { _id: claimed._id },
    lastError ? { $set: { 'refund.lastError': lastError }, $unset: { 'refund.lockedUntil': 1 } } : { $unset: { 'refund.lockedUntil': 1, 'refund.lastError': 1 } },
  );
  return settleRefundStatus(claimed._id);
}

/** Admin cancellation, with the refund policy, a full refund or no refund. */
export async function adminCancel(orderId: string, adminId: string, input: { note: string; refund: RefundMode }, req: Request) {
  const order = isValidObjectId(orderId) ? await OrderModel.findById(orderId) : null;
  if (!order) throw new AppError(404, 'NOT_FOUND', 'Order not found');
  const updated = await cancelWithRefund(
    { _id: order._id },
    ['awaiting_acceptance', 'awaiting_payment', 'in_progress', 'draft_submitted', 'revision_requested', 'approved'],
    'admin',
    'admin',
    input.note,
    input.refund,
  );
  if (!updated) throw stateError(order, 'Completed and cancelled orders cannot be cancelled');
  await auditOrder('cancelled', updated, { id: adminId, role: 'admin' }, { refund: input.refund, note: input.note }, req);
  await notifyOrder(updated, 'cancelled');
  return updated;
}

/** Admin retry for refund parts that failed or never reached the gateway. */
export async function adminRetryRefund(orderId: string, adminId: string, req: Request) {
  const order = isValidObjectId(orderId) ? await OrderModel.findById(orderId) : null;
  if (!order) throw new AppError(404, 'NOT_FOUND', 'Order not found');
  const parts = order.refund?.parts ?? [];
  const retryable = parts.some((p) => p.status === 'failed' || (p.status === 'pending' && !p.gatewayRefundId));
  if (order.refund?.status === 'processed' || !retryable) {
    throw new AppError(409, 'REFUND_NOT_RETRYABLE', 'Only failed refunds, or refunds that have not started, can be retried');
  }
  // Failed parts go back to pending without a gateway id, so a new refund is requested for them
  const set: Record<string, unknown> = { 'refund.status': 'pending' };
  const unset: Record<string, 1> = { 'refund.lockedUntil': 1 };
  parts.forEach((p, i) => {
    if (p.status === 'failed') {
      set[`refund.parts.${i}.status`] = 'pending';
      unset[`refund.parts.${i}.gatewayRefundId`] = 1;
    }
  });
  await OrderModel.updateOne({ _id: order._id }, { $set: set, $unset: unset });
  const updated = (await startRefund(order._id)) ?? (await OrderModel.findById(order._id))!;
  await auditOrder('refund.retried', updated, { id: adminId, role: 'admin' }, {}, req);
  return updated;
}

/**
 * Runs every few minutes from the worker: cancels orders the creator did not
 * accept in time (booking refunded) and orders whose balance was not paid in
 * time (booking kept), approves drafts the brand did not review in time, and
 * retries refunds that did not reach the gateway.
 */
export async function processDueDeadlines(now = new Date()) {
  const result = { acceptTimeouts: 0, paymentTimeouts: 0, autoApproved: 0, refundsRetried: 0, reminders: 0 };

  const expired = await OrderModel.find({ status: 'awaiting_acceptance', acceptBy: { $lte: now } }).select('_id').limit(500).lean();
  for (const { _id } of expired) {
    const cancelled = await cancelWithRefund({ _id, acceptBy: { $lte: now } }, ['awaiting_acceptance'], 'accept_timeout', 'system', undefined, 'policy');
    if (cancelled) {
      result.acceptTimeouts++;
      await auditOrder('cancelled', cancelled, { role: 'system' }, { reason: 'accept_timeout' });
      await notifyOrder(cancelled, 'cancelled');
    }
  }

  const unpaid = await OrderModel.find({ status: 'awaiting_payment', payBy: { $lte: now } }).select('_id').limit(500).lean();
  for (const { _id } of unpaid) {
    const cancelled = await cancelWithRefund(
      { _id, payBy: { $lte: now }, balancePaymentId: { $exists: false } },
      ['awaiting_payment'],
      'payment_timeout',
      'system',
      undefined,
      'none',
    );
    if (cancelled) {
      result.paymentTimeouts++;
      await auditOrder('cancelled', cancelled, { role: 'system' }, { reason: 'payment_timeout' });
      await notifyOrder(cancelled, 'cancelled');
    }
  }

  const unreviewed = await OrderModel.find({ status: 'draft_submitted', reviewBy: { $lte: now }, 'dispute.status': { $ne: 'open' } }).limit(500);
  for (const order of unreviewed) {
    const approved = await approveDraft(order, 'system');
    if (approved) {
      result.autoApproved++;
      await auditOrder('auto_approved', approved, { role: 'system' });
      await notifyOrder(approved, 'auto_approved');
    }
  }

  const stuck = await OrderModel.find({
    'refund.status': 'pending',
    'refund.parts': { $elemMatch: { status: 'pending', gatewayRefundId: { $exists: false } } },
  })
    .select('_id')
    .limit(100)
    .lean();
  for (const { _id } of stuck) {
    const refunded = await startRefund(_id);
    if (refunded && !refunded.refund?.lastError) result.refundsRetried++;
  }

  // Balance payments that arrived after their order was cancelled and could not be refunded at once
  const orphans = await PaymentModel.find({ status: 'paid', kind: 'balance', 'orphanRefund.lastError': { $exists: true }, 'orphanRefund.gatewayRefundId': { $exists: false } })
    .limit(100);
  for (const payment of orphans) {
    const order = await OrderModel.findById(payment.orderId).select('number').lean();
    await refundOrphanPayment(payment._id, payment.gatewayPaymentId!, order?.number ?? 'unknown');
  }

  result.reminders = await sendReminders(now);
  return result;
}

/** Reminders before a deadline: hours before, and which deadline field. */
const REMINDERS: Array<{ notice: 'accept_reminder' | 'pay_reminder' | 'review_reminder' | 'deliver_reminder'; statuses: OrderStatus[]; field: 'acceptBy' | 'payBy' | 'reviewBy' | 'deliverBy'; hours: number; key: (o: OrderDocument) => string }> = [
  { notice: 'accept_reminder', statuses: ['awaiting_acceptance'], field: 'acceptBy', hours: 12, key: () => 'accept' },
  { notice: 'pay_reminder', statuses: ['awaiting_payment'], field: 'payBy', hours: 12, key: () => 'pay' },
  { notice: 'review_reminder', statuses: ['draft_submitted'], field: 'reviewBy', hours: 24, key: (o) => `review:${o.drafts.length}` },
  { notice: 'deliver_reminder', statuses: ['in_progress', 'revision_requested'], field: 'deliverBy', hours: 24, key: (o) => `deliver:${o.deliverBy?.toISOString()}` },
];

/** Sends each reminder once per deadline (the key records it on the order). */
async function sendReminders(now: Date): Promise<number> {
  let sent = 0;
  for (const r of REMINDERS) {
    const due = await OrderModel.find({
      status: { $in: r.statuses },
      [r.field]: { $gt: now, $lte: addHours(now, r.hours) },
      'dispute.status': { $ne: 'open' },
    }).limit(500);
    for (const order of due) {
      const key = r.key(order);
      if (order.reminders?.includes(key)) continue;
      const marked = await OrderModel.updateOne({ _id: order._id, reminders: { $ne: key } }, { $push: { reminders: key } });
      if (!marked.modifiedCount) continue;
      await notifyOrder(order, r.notice);
      sent++;
    }
  }
  return sent;
}

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

export type Viewer = 'buyer' | 'creator' | 'admin';

/** What each side can do next, so the website does not duplicate the rules. */
function allowedActions(order: OrderDocument, viewer: Viewer, now = new Date()): string[] {
  // An open dispute pauses everything; the admin resolves it from the dispute
  if (order.dispute?.status === 'open') return viewer === 'admin' ? [] : ['dispute_message'];
  const actions = baseActions(order, viewer, now);
  if (viewer !== 'admin' && canOpenDispute(order, now)) actions.push('open_dispute');
  if (viewer === 'buyer' && canReview(order, now)) actions.push('review');
  return actions;
}

function baseActions(order: OrderDocument, viewer: Viewer, now: Date): string[] {
  const late = isLate(order, now);
  if (viewer === 'creator') {
    switch (order.status) {
      case 'awaiting_acceptance': return order.acceptBy && order.acceptBy > now ? ['accept', 'decline'] : [];
      case 'awaiting_payment': return ['decline'];
      case 'in_progress': return ['submit_draft', 'decline'];
      case 'revision_requested': return ['submit_draft'];
      case 'approved': return ['submit_live_link'];
      default: return [];
    }
  }
  if (viewer === 'buyer') {
    const actions: string[] = [];
    if (order.status === 'awaiting_acceptance') actions.push('cancel');
    if (order.status === 'awaiting_payment') {
      if (!order.payBy || order.payBy > now) actions.push('pay_balance');
      actions.push('cancel');
    }
    if (order.status === 'draft_submitted') {
      actions.push('approve');
      if (order.revisionsUsed < order.service.revisionsIncluded) actions.push('request_revision');
    }
    if (late) actions.push('cancel');
    return actions;
  }
  return STATUS_GROUPS.active.includes(order.status) ? ['cancel'] : [];
}

function moneyFor(order: OrderDocument, viewer: Viewer) {
  // Creators see what they earn; brands see what they pay
  if (viewer === 'creator') {
    return {
      earningsPaise: order.pricePaise,
      payoutStatus: order.status !== 'completed' ? undefined : order.payout?.payoutId ? ('paid' as const) : ('pending' as const),
      payoutPaidAt: order.payout?.paidAt,
    };
  }
  const paid = {
    totalPaise: order.totalPaise,
    bookingPaise: bookingOf(order),
    balancePaise: balanceOf(order),
    balancePaidAt: order.balancePaidAt,
    paidPaise: paidFor(order),
  };
  if (viewer === 'buyer') {
    // Brands see one price with the platform fee included, never the fee itself
    return {
      ...paid,
      pricePaise: order.totalPaise,
      ...(isLate(order) ? { lateCancelRefundPaise: refundAmounts(order, 'policy').amountPaise } : {}),
    };
  }
  return {
    ...paid,
    pricePaise: order.pricePaise,
    feePaise: order.feePaise,
    feeBps: order.feeBps,
    payoutStatus: order.status !== 'completed' ? undefined : order.payout?.payoutId ? ('paid' as const) : ('pending' as const),
  };
}

export function orderSummary(order: OrderDocument, viewer: Viewer, creators: Map<string, CreatorBrief>, buyers?: Map<string, { id: string; name: string }>) {
  return {
    id: String(order._id),
    number: order.number,
    status: order.status,
    late: isLate(order),
    service: { title: order.service.title, category: { slug: order.service.categorySlug, name: order.service.categoryName } },
    creator: creators.get(String(order.creatorId)) ?? { id: String(order.creatorId), name: 'Creator' },
    ...(viewer !== 'buyer' && buyers ? { buyer: buyers.get(String(order.buyerId)) ?? { id: String(order.buyerId), name: 'Brand' } } : {}),
    ...moneyFor(order, viewer),
    acceptBy: order.acceptBy,
    payBy: order.payBy,
    deliverBy: order.deliverBy,
    reviewBy: order.reviewBy,
    postBy: order.postBy,
    refundStatus: order.refund?.status,
    disputeStatus: order.dispute?.status,
    rating: order.review?.rating,
    createdAt: (order as unknown as { createdAt: Date }).createdAt,
    updatedAt: (order as unknown as { updatedAt: Date }).updatedAt,
  };
}

export function orderDetail(order: OrderDocument, viewer: Viewer, creators: Map<string, CreatorBrief>, buyers: Map<string, { id: string; name: string }>) {
  return {
    ...orderSummary(order, viewer, creators, buyers),
    buyer: buyers.get(String(order.buyerId)) ?? { id: String(order.buyerId), name: 'Brand' },
    service: {
      title: order.service.title,
      description: order.service.description,
      category: { slug: order.service.categorySlug, name: order.service.categoryName },
      deliveryDays: order.service.deliveryDays,
      revisionsIncluded: order.service.revisionsIncluded,
      requiresPosting: order.service.requiresPosting,
      // Hired from a campaign post
      campaignId: order.service.campaignId ? String(order.service.campaignId) : undefined,
    },
    brief: { requirements: order.brief.requirements, links: order.brief.links },
    revisionsUsed: order.revisionsUsed,
    drafts: order.drafts.map((d) => ({
      id: String(d._id),
      url: d.url ?? undefined,
      files: (d.files ?? []).map((f, index) => ({ index, name: f.name, contentType: f.contentType, sizeBytes: f.sizeBytes })),
      note: d.note,
      submittedAt: d.submittedAt,
      decision: d.decision,
      feedback: d.feedback,
      reviewedAt: d.reviewedAt,
    })),
    livePostUrl: order.livePostUrl,
    dispute: order.dispute?.status ? { id: String(order.dispute.disputeId), status: order.dispute.status, openedAt: order.dispute.openedAt } : undefined,
    review: order.review?.reviewId ? { rating: order.review.rating, at: order.review.at } : undefined,
    // Receipts (brands and admins)
    ...(viewer !== 'creator'
      ? { paymentId: String(order.paymentId), balancePaymentId: order.balancePaidAt && order.balancePaymentId ? String(order.balancePaymentId) : undefined }
      : {}),
    acceptedAt: order.acceptedAt,
    approvedAt: order.approvedAt,
    completedAt: order.completedAt,
    cancellation: order.cancellation?.reason ? order.cancellation : undefined,
    refund:
      order.refund?.status && viewer !== 'creator'
        ? {
            status: order.refund.status,
            amountPaise: order.refund.amountPaise,
            ...(viewer === 'admin' ? { retainedPaise: order.refund.retainedPaise } : {}),
            requestedAt: order.refund.requestedAt,
            processedAt: order.refund.processedAt,
            ...(viewer === 'admin'
              ? {
                  lastError: order.refund.lastError,
                  attempts: order.refund.attempts,
                  parts: (order.refund.parts ?? []).map((p) => ({
                    kind: p.kind,
                    amountPaise: p.amountPaise,
                    status: p.status,
                    gatewayRefundId: p.gatewayRefundId,
                    processedAt: p.processedAt,
                  })),
                }
              : {}),
          }
        : undefined,
    events: order.events.map((e) => ({ type: e.type, actor: e.actor, at: e.at, note: e.note })),
    actions: allowedActions(order, viewer),
  };
}

/** Names for orders of one viewer. For a brand, all orders are its own, and cancelled ones do not reveal the creator's Instagram. */
export async function namesFor(orders: OrderDocument[], viewer: Viewer) {
  const creatorIds = orders.map((o) => o.creatorId);
  const reveal = viewer !== 'buyer' ? 'all' : orders.length ? await unlockedCreators(orders[0]!.buyerId, creatorIds) : new Set<string>();
  const [creators, buyerUsers] = await Promise.all([
    creatorBriefs(creatorIds, reveal),
    UserModel.find({ _id: { $in: [...new Set(orders.map((o) => String(o.buyerId)))] } }).select('name').lean(),
  ]);
  return { creators, buyers: new Map(buyerUsers.map((u) => [String(u._id), { id: String(u._id), name: u.name }])) };
}

export async function orderDetailFor(order: OrderDocument, viewer: Viewer) {
  const { creators, buyers } = await namesFor([order], viewer);
  return orderDetail(order, viewer, creators, buyers);
}

/** "Active" groups the statuses that still need someone to act. */
export const STATUS_GROUPS: Record<string, OrderStatus[]> = {
  active: ['awaiting_acceptance', 'awaiting_payment', 'in_progress', 'draft_submitted', 'revision_requested', 'approved'],
  completed: ['completed'],
  cancelled: ['cancelled'],
};

export async function listOrdersFor(userId: string, viewer: 'buyer' | 'creator', query: { status?: string; page: number; limit: number }) {
  const owner = viewer === 'buyer' ? { buyerId: new Types.ObjectId(userId) } : { creatorId: new Types.ObjectId(userId) };
  const statusFilter = query.status ? (STATUS_GROUPS[query.status] ?? [query.status]) : undefined;
  const filter = { ...owner, ...(statusFilter ? { status: { $in: statusFilter } } : {}) };
  const [orders, total, counts] = await Promise.all([
    OrderModel.find(filter).sort({ createdAt: -1 }).skip((query.page - 1) * query.limit).limit(query.limit),
    OrderModel.countDocuments(filter),
    OrderModel.aggregate<{ _id: OrderStatus; count: number }>([{ $match: owner }, { $group: { _id: '$status', count: { $sum: 1 } } }] as PipelineStage[]),
  ]);
  const { creators, buyers } = await namesFor(orders, viewer);
  return {
    data: orders.map((o) => orderSummary(o, viewer, creators, buyers)),
    counts: Object.fromEntries(counts.map((c) => [c._id, c.count])),
    pagination: { page: query.page, limit: query.limit, total, totalPages: Math.max(1, Math.ceil(total / query.limit)) },
  };
}
