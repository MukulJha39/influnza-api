import { Router } from 'express';
import { isValidObjectId } from 'mongoose';
import { z } from 'zod';
import { adminOnly } from '../../middlewares/authenticate';
import { AppError } from '../../utils/AppError';
import { parse } from '../../utils/validation';
import { audit } from '../audit/audit.service';
import { PLATFORM_MAX_PRICE_PAISE, PLATFORM_MIN_PRICE_PAISE } from './catalog.constants';
import { NicheModel, ServiceCategoryModel } from './catalog.models';
import { getPublicCatalog } from './catalog.service';

/** Public: GET /api/v1/catalog */
export const publicCatalogRouter = Router();

publicCatalogRouter.get('/', async (_req, res) => {
  res.set('Cache-Control', 'public, max-age=300');
  res.json(await getPublicCatalog());
});

/** Admin: /api/v1/admin/catalog */
export const adminCatalogRouter = Router();

const slugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Use lowercase letters, numbers and dashes')
  .max(40);
const nameSchema = z.string().trim().min(2).max(60);
const paiseSchema = z.number().int('Prices are whole paise').min(PLATFORM_MIN_PRICE_PAISE).max(PLATFORM_MAX_PRICE_PAISE);

const nicheCreate = z.object({ slug: slugSchema, name: nameSchema, sortOrder: z.number().int().min(0).max(10_000).optional() });
const nicheUpdate = z
  .object({ name: nameSchema, active: z.boolean(), sortOrder: z.number().int().min(0).max(10_000) })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');

const categoryBase = z.object({
  slug: slugSchema,
  name: nameSchema,
  description: z.string().trim().max(300).optional(),
  minPricePaise: paiseSchema,
  maxPricePaise: paiseSchema,
  requiresPosting: z.boolean().optional(),
  sortOrder: z.number().int().min(0).max(10_000).optional(),
});
const priceRangeOk = (v: { minPricePaise?: number; maxPricePaise?: number }) =>
  v.minPricePaise === undefined || v.maxPricePaise === undefined || v.minPricePaise <= v.maxPricePaise;
const categoryCreate = categoryBase.refine(priceRangeOk, { message: 'Minimum price must not exceed maximum price', path: ['maxPricePaise'] });
const categoryUpdate = categoryBase
  .omit({ slug: true })
  .extend({ active: z.boolean() })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update')
  .refine(priceRangeOk, { message: 'Minimum price must not exceed maximum price', path: ['maxPricePaise'] });

function idParam(id: unknown): string {
  const value = String(id);
  if (!isValidObjectId(value)) throw new AppError(404, 'NOT_FOUND', 'Not found');
  return value;
}

function duplicateSlug(error: unknown): never {
  if ((error as { code?: number }).code === 11000) {
    throw new AppError(409, 'SLUG_TAKEN', 'That slug is already used', [{ path: 'slug', message: 'Already used' }]);
  }
  throw error;
}

/** Everything, including inactive entries. */
adminCatalogRouter.get('/', ...adminOnly, async (_req, res) => {
  const [niches, serviceCategories] = await Promise.all([
    NicheModel.find().sort({ sortOrder: 1, name: 1 }),
    ServiceCategoryModel.find().sort({ sortOrder: 1, name: 1 }),
  ]);
  res.json({ niches: niches.map((n) => n.toJSON()), serviceCategories: serviceCategories.map((c) => c.toJSON()) });
});

adminCatalogRouter.post('/niches', ...adminOnly, async (req, res) => {
  const input = parse(nicheCreate, req.body);
  const niche = await NicheModel.create(input).catch(duplicateSlug);
  await audit({ action: 'catalog.niche.created', actorId: req.auth!.userId, actorRole: 'admin', targetType: 'niche', targetId: String(niche._id), metadata: input }, req);
  res.status(201).json({ niche: niche.toJSON() });
});

adminCatalogRouter.patch('/niches/:id', ...adminOnly, async (req, res) => {
  const input = parse(nicheUpdate, req.body);
  const niche = await NicheModel.findByIdAndUpdate(idParam(req.params.id), { $set: input }, { returnDocument: 'after' });
  if (!niche) throw new AppError(404, 'NOT_FOUND', 'Niche not found');
  await audit({ action: 'catalog.niche.updated', actorId: req.auth!.userId, actorRole: 'admin', targetType: 'niche', targetId: String(niche._id), metadata: input }, req);
  res.json({ niche: niche.toJSON() });
});

adminCatalogRouter.post('/service-categories', ...adminOnly, async (req, res) => {
  const input = parse(categoryCreate, req.body);
  const category = await ServiceCategoryModel.create(input).catch(duplicateSlug);
  await audit({ action: 'catalog.category.created', actorId: req.auth!.userId, actorRole: 'admin', targetType: 'serviceCategory', targetId: String(category._id), metadata: input }, req);
  res.status(201).json({ serviceCategory: category.toJSON() });
});

adminCatalogRouter.patch('/service-categories/:id', ...adminOnly, async (req, res) => {
  const input = parse(categoryUpdate, req.body);
  const id = idParam(req.params.id);
  const existing = await ServiceCategoryModel.findById(id);
  if (!existing) throw new AppError(404, 'NOT_FOUND', 'Service category not found');
  // Validate the final range when only one side changes
  const min = input.minPricePaise ?? existing.minPricePaise;
  const max = input.maxPricePaise ?? existing.maxPricePaise;
  if (min > max) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Minimum price must not exceed maximum price', [{ path: 'maxPricePaise', message: 'Must be at least the minimum price' }]);
  }
  existing.set(input);
  await existing.save();
  await audit({ action: 'catalog.category.updated', actorId: req.auth!.userId, actorRole: 'admin', targetType: 'serviceCategory', targetId: id, metadata: input }, req);
  res.json({ serviceCategory: existing.toJSON() });
});
