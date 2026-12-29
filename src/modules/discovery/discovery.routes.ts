import { Router } from 'express';
import { isValidObjectId } from 'mongoose';
import { z } from 'zod';
import { authenticate, requireAudience, requireRole } from '../../middlewares/authenticate';
import { discoveryLimiter } from '../../middlewares/rateLimiters';
import { AppError } from '../../utils/AppError';
import { parse } from '../../utils/validation';
import { LANGUAGES, INDIAN_STATES, PLATFORM_MAX_PRICE_PAISE } from '../catalog/catalog.constants';
import { instagramIdentity } from '../creators/creatorIdentity';
import { listCreatorReviews } from '../reviews/reviews.service';
import { DISCOVERY_SORTS, getPublicCreator, isListedCreator, listedCities, searchCreators } from './discovery.service';

/** /api/v1/discovery: public creator search and profiles. No sign-in needed, except to see an Instagram account. */
const router = Router();
router.use(discoveryLimiter);

/** Empty query values ("?city=") count as not given. */
const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? undefined : v), schema.optional());

const slug = z.string().trim().toLowerCase().max(40);
const paise = z.coerce.number().int('Prices are whole paise').min(0).max(PLATFORM_MAX_PRICE_PAISE);
const followers = z.coerce.number().int().min(0).max(1_000_000_000);

const searchQuery = z
  .object({
    q: optional(z.string().trim().max(60)),
    niche: optional(slug),
    category: optional(slug),
    city: optional(z.string().trim().max(60)),
    state: optional(z.enum(INDIAN_STATES, { error: 'Pick a state or union territory' })),
    language: optional(z.enum(LANGUAGES, { error: 'Pick a language from the list' })),
    minPricePaise: optional(paise),
    maxPricePaise: optional(paise),
    minFollowers: optional(followers),
    maxFollowers: optional(followers),
    sort: optional(z.enum(DISCOVERY_SORTS)).transform((v) => v ?? 'followers'),
    page: optional(z.coerce.number().int().min(1).max(500)).transform((v) => v ?? 1),
    limit: optional(z.coerce.number().int().min(1).max(48)).transform((v) => v ?? 24),
  })
  .refine((v) => v.minPricePaise === undefined || v.maxPricePaise === undefined || v.minPricePaise <= v.maxPricePaise, {
    message: 'Minimum price must not exceed maximum price',
    path: ['maxPricePaise'],
  })
  .refine((v) => v.minFollowers === undefined || v.maxFollowers === undefined || v.minFollowers <= v.maxFollowers, {
    message: 'Minimum followers must not exceed maximum followers',
    path: ['maxFollowers'],
  });

/** Listed creators matching the filters. */
router.get('/creators', async (req, res) => {
  const query = parse(searchQuery, req.query);
  res.set('Cache-Control', 'public, max-age=30');
  res.json(await searchCreators(query));
});

/** One listed creator's public profile, services and recent posts. */
router.get('/creators/:id', async (req, res) => {
  const id = String(req.params.id);
  const creator = isValidObjectId(id) ? await getPublicCreator(id) : null;
  if (!creator) throw new AppError(404, 'NOT_FOUND', 'Creator not found');
  res.set('Cache-Control', 'public, max-age=60');
  res.json(creator);
});

/** The creator's Instagram username and link: only for a brand that paid a booking amount to them, or the creator. */
router.get('/creators/:id/instagram', authenticate, requireRole('buyer', 'creator'), requireAudience('web'), async (req, res) => {
  const id = String(req.params.id);
  if (!isValidObjectId(id)) throw new AppError(404, 'NOT_FOUND', 'Creator not found');
  res.set('Cache-Control', 'private, no-store');
  res.json({ instagram: await instagramIdentity(req.auth!, id) });
});

const reviewsQuery = z.object({
  page: optional(z.coerce.number().int().min(1).max(500)).transform((v) => v ?? 1),
  limit: optional(z.coerce.number().int().min(1).max(50)).transform((v) => v ?? 10),
});

/** A listed creator's reviews from brands, newest first, with the rating breakdown. */
router.get('/creators/:id/reviews', async (req, res) => {
  const id = String(req.params.id);
  const listed = isValidObjectId(id) && (await isListedCreator(id));
  if (!listed) throw new AppError(404, 'NOT_FOUND', 'Creator not found');
  res.set('Cache-Control', 'public, max-age=60');
  res.json(await listCreatorReviews(id, parse(reviewsQuery, req.query)));
});

/** Filter options that depend on who is listed (cities). Static lists come from GET /catalog. */
router.get('/filters', async (_req, res) => {
  res.set('Cache-Control', 'public, max-age=300');
  res.json({ cities: await listedCities() });
});

export default router;
