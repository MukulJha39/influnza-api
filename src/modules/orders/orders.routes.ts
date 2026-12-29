import { Router, type Request } from 'express';
import { isValidObjectId } from 'mongoose';
import { z } from 'zod';
import { getPaymentGateway } from '../../integrations/payments';
import { adminOnly, authenticate, requireAudience, requireRole } from '../../middlewares/authenticate';
import { checkoutLimiter, paymentWebhookLimiter, uploadLimiter } from '../../middlewares/rateLimiters';
import { MAX_FILES_PER_DRAFT } from '../uploads/upload.model';
import { createDraftUpload, draftFileLink } from '../uploads/uploads.service';
import { AppError } from '../../utils/AppError';
import { escapeRegex, parse } from '../../utils/validation';
import { audit } from '../audit/audit.service';
import {
  MAX_BOOKING_AMOUNT_PAISE,
  MAX_PLATFORM_FEE_BPS,
  MIN_BOOKING_AMOUNT_PAISE,
  getPlatformSettings,
  updatePlatformSettings,
} from '../settings/platformSettings';
import { UserModel } from '../users/user.model';
import { ORDER_STATUSES, OrderModel, PaymentModel } from './orders.models';
import {
  STATUS_GROUPS,
  acceptOrder,
  addToCart,
  adminCancel,
  adminRetryRefund,
  approveOrder,
  buyerCancel,
  createBalancePayment,
  createCheckout,
  declineOrder,
  getCartView,
  getCheckout,
  handleGatewayWebhook,
  listOrdersFor,
  mockPay,
  namesFor,
  orderDetail,
  orderDetailFor,
  orderSummary,
  removeFromCart,
  requestRevision,
  submitDraft,
  submitLivePost,
  verifyCheckout,
} from './orders.service';

const buyerOnly = [authenticate, requireRole('buyer'), requireAudience('web')];
const marketplaceUser = [authenticate, requireRole('buyer', 'creator'), requireAudience('web')];

/** A web address people can open: https only. */
const httpsUrl = (message = 'Enter a full link starting with https://') =>
  z
    .string()
    .trim()
    .max(500)
    .refine((value) => {
      try {
        return new URL(value).protocol === 'https:';
      } catch {
        return false;
      }
    }, message);

const briefSchema = z
  .object({
    requirements: z
      .string()
      .trim()
      .min(20, 'Describe what you need in at least 20 characters')
      .max(3000, 'Keep the brief under 3,000 characters'),
    links: z.array(httpsUrl()).max(5, 'Add up to 5 links').default([]),
  })
  .strict();

// ---------------------------------------------------------------------------
// /cart (brands)
// ---------------------------------------------------------------------------

export const cartRouter = Router();

cartRouter.get('/', ...buyerOnly, async (req, res) => {
  res.json(await getCartView(req.auth!.userId));
});

cartRouter.post('/items', ...buyerOnly, async (req, res) => {
  const { serviceId } = parse(z.object({ serviceId: z.string().trim() }).strict(), req.body);
  res.status(201).json(await addToCart(req.auth!.userId, serviceId));
});

cartRouter.delete('/items/:serviceId', ...buyerOnly, async (req, res) => {
  res.json(await removeFromCart(req.auth!.userId, String(req.params.serviceId)));
});

// ---------------------------------------------------------------------------
// /checkout (brands)
// ---------------------------------------------------------------------------

export const checkoutRouter = Router();

checkoutRouter.post('/', checkoutLimiter, ...buyerOnly, async (req, res) => {
  const { brief } = parse(z.object({ brief: briefSchema }).strict(), req.body);
  res.status(201).json(await createCheckout(req.auth!.userId, brief, req));
});

checkoutRouter.get('/:id', ...buyerOnly, async (req, res) => {
  res.json(await getCheckout(req.auth!.userId, String(req.params.id)));
});

const verifySchema = z
  .object({
    razorpayOrderId: z.string().trim().min(1).max(100),
    razorpayPaymentId: z.string().trim().min(1).max(100),
    razorpaySignature: z.string().trim().min(1).max(200),
  })
  .strict();

/** Called by the website with what Razorpay Checkout returns on success. */
checkoutRouter.post('/:id/verify', checkoutLimiter, ...buyerOnly, async (req, res) => {
  const input = parse(verifySchema, req.body);
  res.json(
    await verifyCheckout(req.auth!.userId, String(req.params.id), {
      gatewayOrderId: input.razorpayOrderId,
      gatewayPaymentId: input.razorpayPaymentId,
      signature: input.razorpaySignature,
    }),
  );
});

/** Development only: completes a checkout with the mock gateway. 404 with Razorpay. */
checkoutRouter.post('/:id/mock-pay', ...buyerOnly, async (req, res) => {
  res.json(await mockPay(req.auth!.userId, String(req.params.id)));
});

// ---------------------------------------------------------------------------
// /orders (brands and creators)
// ---------------------------------------------------------------------------

export const ordersRouter = Router();

const listQuery = z.object({
  status: z.enum([...ORDER_STATUSES, ...Object.keys(STATUS_GROUPS)] as [string, ...string[]]).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

const viewerOf = (req: Request) => req.auth!.role as 'buyer' | 'creator';

/** The signed-in user's orders: as the brand for buyers, as the creator for creators. */
ordersRouter.get('/', ...marketplaceUser, async (req, res) => {
  res.json(await listOrdersFor(req.auth!.userId, viewerOf(req), parse(listQuery, req.query)));
});

ordersRouter.get('/:id', ...marketplaceUser, async (req, res) => {
  const id = String(req.params.id);
  const field = viewerOf(req) === 'buyer' ? 'buyerId' : 'creatorId';
  const order = isValidObjectId(id) ? await OrderModel.findOne({ _id: id, [field]: req.auth!.userId }) : null;
  if (!order) throw new AppError(404, 'NOT_FOUND', 'Order not found');
  res.json({ order: await orderDetailFor(order, viewerOf(req)) });
});

const creatorOnly = [authenticate, requireRole('creator'), requireAudience('web')];
const noteSchema = z.object({ note: z.string().trim().max(1000).optional() }).strict();

ordersRouter.post('/:id/accept', ...creatorOnly, async (req, res) => {
  res.json({ order: await orderDetailFor(await acceptOrder(String(req.params.id), req.auth!.userId, req), 'creator') });
});

ordersRouter.post('/:id/decline', ...creatorOnly, async (req, res) => {
  const { note } = parse(noteSchema, req.body ?? {});
  res.json({ order: await orderDetailFor(await declineOrder(String(req.params.id), req.auth!.userId, note, req), 'creator') });
});

const draftSchema = z
  .object({
    url: httpsUrl('Share a link to the draft (Google Drive, Dropbox, WeTransfer...) starting with https://').optional(),
    uploadIds: z.array(z.string().trim().max(40)).max(MAX_FILES_PER_DRAFT, `Attach up to ${MAX_FILES_PER_DRAFT} files`).optional(),
    note: z.string().trim().max(1000).optional(),
  })
  .strict()
  .refine((d) => Boolean(d.url) || Boolean(d.uploadIds?.length), { message: 'Upload a file or share a link to the draft', path: ['url'] });

const uploadSchema = z
  .object({
    fileName: z.string().trim().min(1).max(200),
    contentType: z.string().trim().toLowerCase().max(100),
    sizeBytes: z.number().int().min(1, 'The file is empty'),
  })
  .strict();

/** Starts a draft upload; the browser PUTs the file to target.url with target.headers. */
ordersRouter.post('/:id/uploads', uploadLimiter, ...creatorOnly, async (req, res) => {
  res.status(201).json(await createDraftUpload(String(req.params.id), req.auth!.userId, parse(uploadSchema, req.body), req));
});

const fileQuery = z.object({ download: z.enum(['true', 'false']).optional().transform((v) => v === 'true') });

/** A 15-minute link to view (or, with ?download=true, download) a draft file. */
ordersRouter.get('/:id/drafts/:draftId/files/:index', ...marketplaceUser, async (req, res) => {
  const id = String(req.params.id);
  const field = viewerOf(req) === 'buyer' ? 'buyerId' : 'creatorId';
  const order = isValidObjectId(id) ? await OrderModel.findOne({ _id: id, [field]: req.auth!.userId }) : null;
  if (!order) throw new AppError(404, 'NOT_FOUND', 'Order not found');
  const { download } = parse(fileQuery, req.query);
  res.json(await draftFileLink(order, String(req.params.draftId), Number(req.params.index), download));
});

ordersRouter.post('/:id/drafts', ...creatorOnly, async (req, res) => {
  const draft = parse(draftSchema, req.body);
  res.json({ order: await orderDetailFor(await submitDraft(String(req.params.id), req.auth!.userId, draft, req), 'creator') });
});

const liveSchema = z
  .object({
    url: httpsUrl().refine((value) => /^https:\/\/(www\.)?instagram\.com\//i.test(value), 'Share the link to the post on instagram.com'),
  })
  .strict();

ordersRouter.post('/:id/live', ...creatorOnly, async (req, res) => {
  const { url } = parse(liveSchema, req.body);
  res.json({ order: await orderDetailFor(await submitLivePost(String(req.params.id), req.auth!.userId, url, req), 'creator') });
});

/** Starts paying an accepted order's balance; complete it with POST /checkout/{paymentId}/verify. */
ordersRouter.post('/:id/pay', checkoutLimiter, ...buyerOnly, async (req, res) => {
  res.status(201).json(await createBalancePayment(String(req.params.id), req.auth!.userId, req));
});

ordersRouter.post('/:id/approve', ...buyerOnly, async (req, res) => {
  res.json({ order: await orderDetailFor(await approveOrder(String(req.params.id), req.auth!.userId, req), 'buyer') });
});

const revisionSchema = z
  .object({ feedback: z.string().trim().min(10, 'Tell the creator what to change (at least 10 characters)').max(2000) })
  .strict();

ordersRouter.post('/:id/request-revision', ...buyerOnly, async (req, res) => {
  const { feedback } = parse(revisionSchema, req.body);
  res.json({ order: await orderDetailFor(await requestRevision(String(req.params.id), req.auth!.userId, feedback, req), 'buyer') });
});

ordersRouter.post('/:id/cancel', ...buyerOnly, async (req, res) => {
  const { note } = parse(noteSchema, req.body ?? {});
  res.json({ order: await orderDetailFor(await buyerCancel(String(req.params.id), req.auth!.userId, note, req), 'buyer') });
});

// ---------------------------------------------------------------------------
// /payments/razorpay/webhook (Razorpay servers)
// ---------------------------------------------------------------------------

export const paymentWebhookRouter = Router();

paymentWebhookRouter.post('/razorpay/webhook', paymentWebhookLimiter, async (req, res) => {
  const signature = req.get('x-razorpay-signature') ?? '';
  if (!req.rawBody || !signature || !getPaymentGateway().verifyWebhookSignature(req.rawBody, signature)) {
    await audit({ action: 'payment.webhook.signature_invalid', outcome: 'failure' }, req);
    throw new AppError(400, 'INVALID_SIGNATURE', 'Invalid signature');
  }
  const result = await handleGatewayWebhook(req.body);
  res.json({ received: true, result });
});

// ---------------------------------------------------------------------------
// /admin/orders and /admin/settings
// ---------------------------------------------------------------------------

export const adminOrdersRouter = Router();

const adminListQuery = listQuery.extend({
  q: z.string().trim().max(100).optional(),
  /** Only orders where the creator is past the delivery or posting date */
  late: z.enum(['true']).optional(),
  /** Only cancelled orders whose refund is pending or failed */
  refund: z.enum(['pending', 'failed']).optional(),
});

adminOrdersRouter.get('/', ...adminOnly, async (req, res) => {
  const { status, q, late, refund, page, limit } = parse(adminListQuery, req.query);
  const filter: Record<string, unknown> = {};
  if (status) filter.status = { $in: STATUS_GROUPS[status] ?? [status] };
  if (refund) filter['refund.status'] = refund;
  if (late) {
    const now = new Date();
    filter.$or = [
      { status: { $in: ['in_progress', 'revision_requested'] }, deliverBy: { $lt: now } },
      { status: 'approved', postBy: { $lt: now } },
    ];
  }
  if (q) {
    // Order number, or the brand's or creator's name, email or phone
    const pattern = new RegExp(escapeRegex(q), 'i');
    const users = await UserModel.find({ $or: [{ name: pattern }, { email: pattern }, { phone: pattern }] }).select('_id').limit(200).lean();
    const ids = users.map((u) => u._id);
    filter.$and = [{ $or: [{ number: pattern }, { buyerId: { $in: ids } }, { creatorId: { $in: ids } }] }];
  }
  const [orders, total] = await Promise.all([
    OrderModel.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit),
    OrderModel.countDocuments(filter),
  ]);
  const { creators, buyers } = await namesFor(orders, 'admin');
  res.json({
    data: orders.map((o) => orderSummary(o, 'admin', creators, buyers)),
    pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
  });
});

adminOrdersRouter.get('/:id/drafts/:draftId/files/:index', ...adminOnly, async (req, res) => {
  const id = String(req.params.id);
  const order = isValidObjectId(id) ? await OrderModel.findById(id) : null;
  if (!order) throw new AppError(404, 'NOT_FOUND', 'Order not found');
  const { download } = parse(fileQuery, req.query);
  res.json(await draftFileLink(order, String(req.params.draftId), Number(req.params.index), download));
});

adminOrdersRouter.get('/:id', ...adminOnly, async (req, res) => {
  const id = String(req.params.id);
  const order = isValidObjectId(id) ? await OrderModel.findById(id) : null;
  if (!order) throw new AppError(404, 'NOT_FOUND', 'Order not found');
  const [{ creators, buyers }, payments, people] = await Promise.all([
    namesFor([order], 'admin'),
    PaymentModel.find({ $or: [{ _id: order.paymentId }, { orderId: order._id }] }).sort({ createdAt: 1 }).lean(),
    UserModel.find({ _id: { $in: [order.buyerId, order.creatorId] } }).select('name email phone').lean(),
  ]);
  const contact = new Map(people.map((p) => [String(p._id), { id: String(p._id), name: p.name, email: p.email, phone: p.phone }]));
  res.json({
    order: orderDetail(order, 'admin', creators, buyers),
    contacts: { buyer: contact.get(String(order.buyerId)) ?? null, creator: contact.get(String(order.creatorId)) ?? null },
    // The booking payment (shared by every order in the checkout), then any balance payments for this order
    payments: payments.map((payment) => ({
      id: String(payment._id),
      kind: payment.kind ?? 'booking',
      status: payment.status,
      provider: payment.provider,
      gatewayOrderId: payment.gatewayOrderId,
      gatewayPaymentId: payment.gatewayPaymentId,
      method: payment.method,
      amountPaise: payment.amountPaise,
      orders: payment.kind === 'balance' ? 1 : (payment.lines?.length ?? 0),
      paidAt: payment.paidAt,
      orphanRefund: payment.orphanRefund?.gatewayRefundId || payment.orphanRefund?.lastError ? payment.orphanRefund : undefined,
    })),
  });
});

const adminCancelSchema = z
  .object({
    note: z.string().trim().min(5, 'Give a reason (at least 5 characters)').max(1000),
    /** policy: refund the service price and keep the fee; full: refund everything; none: no refund */
    refund: z.enum(['policy', 'full', 'none']).default('policy'),
  })
  .strict();

adminOrdersRouter.post('/:id/cancel', ...adminOnly, async (req, res) => {
  const input = parse(adminCancelSchema, req.body);
  const order = await adminCancel(String(req.params.id), req.auth!.userId, input, req);
  const { creators, buyers } = await namesFor([order], 'admin');
  res.json({ order: orderDetail(order, 'admin', creators, buyers) });
});

adminOrdersRouter.post('/:id/retry-refund', ...adminOnly, async (req, res) => {
  const order = await adminRetryRefund(String(req.params.id), req.auth!.userId, req);
  const { creators, buyers } = await namesFor([order], 'admin');
  res.json({ order: orderDetail(order, 'admin', creators, buyers) });
});

export const adminSettingsRouter = Router();

adminSettingsRouter.get('/', ...adminOnly, async (_req, res) => {
  res.json({ settings: await getPlatformSettings() });
});

const settingsSchema = z
  .object({
    platformFeeBps: z
      .number()
      .int('Use basis points: 1500 = 15%')
      .min(0)
      .max(MAX_PLATFORM_FEE_BPS, `The fee can be at most ${MAX_PLATFORM_FEE_BPS / 100}%`)
      .optional(),
    bookingAmountPaise: z
      .number()
      .int('Use whole paise: 50000 = ₹500')
      .min(MIN_BOOKING_AMOUNT_PAISE, `The booking amount must be at least ₹${MIN_BOOKING_AMOUNT_PAISE / 100}`)
      .max(MAX_BOOKING_AMOUNT_PAISE, `The booking amount can be at most ₹${(MAX_BOOKING_AMOUNT_PAISE / 100).toLocaleString('en-IN')}`)
      .optional(),
    business: z
      .object({
        legalName: z.string().trim().max(120).optional(),
        address: z.string().trim().max(400).optional(),
        email: z.union([z.literal(''), z.email('Enter a valid email').max(120)]).optional(),
        gstin: z
          .union([z.literal(''), z.string().trim().toUpperCase().regex(/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, 'Enter a valid 15-character GSTIN')])
          .optional(),
      })
      .strict()
      .optional(),
  })
  .strict()
  .refine(
    (body) => body.platformFeeBps !== undefined || body.bookingAmountPaise !== undefined || body.business !== undefined,
    'Send platformFeeBps, bookingAmountPaise or business',
  );

adminSettingsRouter.patch('/', ...adminOnly, async (req, res) => {
  const patch = parse(settingsSchema, req.body);
  const previous = await getPlatformSettings();
  const settings = await updatePlatformSettings(patch, req.auth!.userId);
  await audit(
    {
      action: 'settings.platform.updated',
      actorId: req.auth!.userId,
      actorRole: 'admin',
      targetType: 'settings',
      targetId: 'platform',
      metadata: {
        from: { platformFeeBps: previous.platformFeeBps, bookingAmountPaise: previous.bookingAmountPaise, business: previous.business },
        to: { platformFeeBps: settings.platformFeeBps, bookingAmountPaise: settings.bookingAmountPaise, business: settings.business },
      },
    },
    req,
  );
  res.json({ settings });
});
