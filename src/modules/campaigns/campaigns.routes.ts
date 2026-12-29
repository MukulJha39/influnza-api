import { Router } from 'express';
import { isValidObjectId } from 'mongoose';
import { z } from 'zod';
import { adminOnly, authenticate, requireAudience, requireRole } from '../../middlewares/authenticate';
import { checkoutLimiter, disputeLimiter } from '../../middlewares/rateLimiters';
import { parse } from '../../utils/validation';
import { LANGUAGES, PLATFORM_MAX_PRICE_PAISE, PLATFORM_MIN_PRICE_PAISE } from '../catalog/catalog.constants';
import { MAX_DELIVERY_DAYS, MAX_REVISIONS, MIN_DELIVERY_DAYS } from '../services/creatorService.model';
import {
  CAMPAIGN_STATUSES,
  MAX_APPLY_WINDOW_DAYS,
  MAX_CAMPAIGN_LINKS,
  MAX_CAMPAIGN_NICHES,
  MAX_CREATORS_PER_CAMPAIGN,
} from './campaign.models';
import {
  adminCloseCampaign,
  applyToCampaign,
  closeCampaign,
  createCampaign,
  decideApplication,
  getCampaignForAdmin,
  getCampaignForCreator,
  getOwnCampaign,
  hireApplication,
  listCampaignsForAdmin,
  listMyApplications,
  listOpenCampaigns,
  listOwnCampaigns,
  reviewCampaign,
  updateApplication,
  updateCampaign,
  withdrawApplication,
} from './campaigns.service';

const buyerOnly = [authenticate, requireRole('buyer'), requireAudience('web')];
const creatorOnly = [authenticate, requireRole('creator'), requireAudience('web')];

const DAY_MS = 24 * 60 * 60 * 1000;
const formatRupees = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN')}`;

const httpsUrl = z
  .string()
  .trim()
  .max(500)
  .refine((value) => {
    try {
      return new URL(value).protocol === 'https:';
    } catch {
      return false;
    }
  }, 'Enter a full link starting with https://');

const budget = z
  .number()
  .int('Enter whole rupees')
  .min(PLATFORM_MIN_PRICE_PAISE, `The budget must be at least ${formatRupees(PLATFORM_MIN_PRICE_PAISE)}`)
  .max(PLATFORM_MAX_PRICE_PAISE * 2, 'That budget is too high')
  .optional();

const campaignSchema = z
  .object({
    title: z.string().trim().min(5, 'Give the post a title (at least 5 characters)').max(120, 'Keep the title under 120 characters'),
    categoryId: z.string().refine((v) => isValidObjectId(v), 'Pick a type of content'),
    description: z
      .string()
      .trim()
      .min(30, 'Describe what you need in at least 30 characters')
      .max(3000, 'Keep the description under 3,000 characters'),
    links: z.array(httpsUrl).max(MAX_CAMPAIGN_LINKS, `Add up to ${MAX_CAMPAIGN_LINKS} links`).default([]),
    nicheIds: z.array(z.string()).max(MAX_CAMPAIGN_NICHES, `Pick up to ${MAX_CAMPAIGN_NICHES} niches`).default([]),
    city: z.string().trim().max(80).optional().transform((v) => v || undefined),
    languages: z.array(z.enum(LANGUAGES, { error: 'Pick languages from the list' })).max(5, 'Pick up to 5 languages').default([]),
    budgetMinPaise: budget,
    budgetMaxPaise: budget,
    applyBy: z.coerce.date({ error: 'Pick the last date to apply' }),
    creatorsNeeded: z.number().int().min(1, 'At least 1 creator').max(MAX_CREATORS_PER_CAMPAIGN, `Up to ${MAX_CREATORS_PER_CAMPAIGN} creators`).default(1),
    coverUploadId: z.string().nullable().optional(),
  })
  .strict()
  .refine((v) => v.budgetMinPaise === undefined || v.budgetMaxPaise === undefined || v.budgetMinPaise <= v.budgetMaxPaise, {
    message: 'The lowest budget must not be more than the highest',
    path: ['budgetMaxPaise'],
  })
  .refine((v) => v.applyBy.getTime() > Date.now() + 60 * 60 * 1000, { message: 'Pick a deadline at least an hour from now', path: ['applyBy'] })
  .refine((v) => v.applyBy.getTime() <= Date.now() + MAX_APPLY_WINDOW_DAYS * DAY_MS, {
    message: `Pick a deadline within ${MAX_APPLY_WINDOW_DAYS} days`,
    path: ['applyBy'],
  });

const applicationSchema = z
  .object({
    pricePaise: z
      .number({ error: 'Enter your price' })
      .int('Enter whole rupees')
      .min(PLATFORM_MIN_PRICE_PAISE, `The minimum price is ${formatRupees(PLATFORM_MIN_PRICE_PAISE)}`)
      .max(PLATFORM_MAX_PRICE_PAISE, `The maximum price is ${formatRupees(PLATFORM_MAX_PRICE_PAISE)}`),
    deliveryDays: z
      .number({ error: 'Enter a delivery time' })
      .int()
      .min(MIN_DELIVERY_DAYS, `Delivery takes at least ${MIN_DELIVERY_DAYS} day`)
      .max(MAX_DELIVERY_DAYS, `Delivery can take at most ${MAX_DELIVERY_DAYS} days`),
    revisionsIncluded: z.number().int().min(0).max(MAX_REVISIONS).default(1),
    pitch: z
      .string()
      .trim()
      .min(20, 'Tell the brand why you are a good fit (at least 20 characters)')
      .max(1500, 'Keep your pitch under 1,500 characters'),
  })
  .strict();

const pageQuery = {
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
};
const optionalText = z
  .string()
  .trim()
  .max(80)
  .optional()
  .transform((v) => v || undefined);

/**
 * /api/v1/campaigns
 * Brands: POST /, GET /mine, GET|PUT /mine/:id, POST /mine/:id/close,
 *         PATCH /applications/:id, POST /applications/:id/hire
 * Creators: GET /open, GET /open/:id, POST /open/:id/applications,
 *         GET /my-applications, PUT /my-applications/:id, POST /my-applications/:id/withdraw
 */
export const campaignsRouter = Router();

// --- Brands -----------------------------------------------------------------

campaignsRouter.post('/', disputeLimiter, ...buyerOnly, async (req, res) => {
  res.status(201).json(await createCampaign(req.auth!.userId, parse(campaignSchema, req.body), req));
});

campaignsRouter.get('/mine', ...buyerOnly, async (req, res) => {
  const query = parse(z.object({ ...pageQuery, status: z.enum(CAMPAIGN_STATUSES).optional() }), req.query);
  res.json(await listOwnCampaigns(req.auth!.userId, query));
});

campaignsRouter.get('/mine/:id', ...buyerOnly, async (req, res) => {
  res.json(await getOwnCampaign(req.auth!.userId, String(req.params.id)));
});

campaignsRouter.put('/mine/:id', disputeLimiter, ...buyerOnly, async (req, res) => {
  res.json(await updateCampaign(req.auth!.userId, String(req.params.id), parse(campaignSchema, req.body), req));
});

campaignsRouter.post('/mine/:id/close', ...buyerOnly, async (req, res) => {
  res.json(await closeCampaign(req.auth!.userId, String(req.params.id), req));
});

const decisionSchema = z
  .object({
    status: z.enum(['shortlisted', 'declined']),
    note: z.string().trim().max(500, 'Keep the note under 500 characters').optional().transform((v) => v || undefined),
  })
  .strict();

campaignsRouter.patch('/applications/:id', ...buyerOnly, async (req, res) => {
  res.json(await decideApplication(req.auth!.userId, String(req.params.id), parse(decisionSchema, req.body), req));
});

/** Returns a checkout session; the website completes it with POST /checkout/{paymentId}/verify. */
campaignsRouter.post('/applications/:id/hire', checkoutLimiter, ...buyerOnly, async (req, res) => {
  res.status(201).json(await hireApplication(req.auth!.userId, String(req.params.id), req));
});

// --- Creators ---------------------------------------------------------------

campaignsRouter.get('/open', ...creatorOnly, async (req, res) => {
  const query = parse(z.object({ ...pageQuery, category: optionalText, niche: optionalText, q: optionalText, brand: optionalText }), req.query);
  res.json(await listOpenCampaigns(req.auth!.userId, query));
});

campaignsRouter.get('/open/:id', ...creatorOnly, async (req, res) => {
  res.json(await getCampaignForCreator(req.auth!.userId, String(req.params.id)));
});

campaignsRouter.post('/open/:id/applications', disputeLimiter, ...creatorOnly, async (req, res) => {
  res.status(201).json(await applyToCampaign(req.auth!.userId, String(req.params.id), parse(applicationSchema, req.body), req));
});

campaignsRouter.get('/my-applications', ...creatorOnly, async (req, res) => {
  res.json(await listMyApplications(req.auth!.userId, parse(z.object(pageQuery), req.query)));
});

campaignsRouter.put('/my-applications/:id', disputeLimiter, ...creatorOnly, async (req, res) => {
  res.json(await updateApplication(req.auth!.userId, String(req.params.id), parse(applicationSchema, req.body), req));
});

campaignsRouter.post('/my-applications/:id/withdraw', ...creatorOnly, async (req, res) => {
  res.json(await withdrawApplication(req.auth!.userId, String(req.params.id), req));
});

// --- Admins: /api/v1/admin/campaigns -----------------------------------------

export const adminCampaignsRouter = Router();

adminCampaignsRouter.get('/', ...adminOnly, async (req, res) => {
  const query = parse(z.object({ ...pageQuery, status: z.enum(CAMPAIGN_STATUSES).optional(), q: optionalText }), req.query);
  res.json(await listCampaignsForAdmin(query));
});

adminCampaignsRouter.get('/:id', ...adminOnly, async (req, res) => {
  res.json(await getCampaignForAdmin(String(req.params.id)));
});

const reviewSchema = z
  .object({
    decision: z.enum(['approve', 'reject']),
    reason: z.string().trim().max(1000).optional().transform((v) => v || undefined),
  })
  .strict()
  .refine((v) => v.decision === 'approve' || (v.reason?.length ?? 0) >= 10, {
    message: 'Tell the brand what to change (at least 10 characters)',
    path: ['reason'],
  });

adminCampaignsRouter.post('/:id/review', ...adminOnly, async (req, res) => {
  res.json(await reviewCampaign(req.auth!.userId, String(req.params.id), parse(reviewSchema, req.body), req));
});

const closeSchema = z
  .object({ reason: z.string().trim().min(10, 'Give a reason (at least 10 characters)').max(1000) })
  .strict();

adminCampaignsRouter.post('/:id/close', ...adminOnly, async (req, res) => {
  const { reason } = parse(closeSchema, req.body);
  res.json(await adminCloseCampaign(req.auth!.userId, String(req.params.id), reason, req));
});
