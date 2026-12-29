import { Router } from 'express';
import { isValidObjectId } from 'mongoose';
import { z } from 'zod';
import { authenticate, requireAudience, requireRole } from '../../middlewares/authenticate';
import { AppError } from '../../utils/AppError';
import { parse } from '../../utils/validation';
import { audit } from '../audit/audit.service';
import { PLATFORM_MAX_PRICE_PAISE, PLATFORM_MIN_PRICE_PAISE } from '../catalog/catalog.constants';
import { ServiceCategoryModel } from '../catalog/catalog.models';
import { assertNoIdentity } from '../creators/creatorIdentity';
import {
  CreatorServiceModel,
  MAX_DELIVERY_DAYS,
  MAX_REVISIONS,
  MAX_SERVICES_PER_CREATOR,
  MIN_DELIVERY_DAYS,
  type CreatorServiceDocument,
} from './creatorService.model';

/** /api/v1/creator-services: a creator's own service menu. */
const router = Router();
const creatorOnly = [authenticate, requireRole('creator'), requireAudience('web')];

const formatRupees = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN')}`;

const serviceFields = z.object({
  categoryId: z.string().refine((v) => isValidObjectId(v), 'Pick a service type'),
  title: z.string().trim().min(3, 'Give the service a title (at least 3 characters)').max(80),
  description: z.string().trim().max(1000).optional(),
  pricePaise: z
    .number({ error: 'Enter a price' })
    .int('Price must be a whole number of paise')
    .min(PLATFORM_MIN_PRICE_PAISE, `The minimum price is ${formatRupees(PLATFORM_MIN_PRICE_PAISE)}`)
    .max(PLATFORM_MAX_PRICE_PAISE, `The maximum price is ${formatRupees(PLATFORM_MAX_PRICE_PAISE)}`),
  deliveryDays: z
    .number({ error: 'Enter a delivery time' })
    .int()
    .min(MIN_DELIVERY_DAYS, `Delivery takes at least ${MIN_DELIVERY_DAYS} day`)
    .max(MAX_DELIVERY_DAYS, `Delivery can take at most ${MAX_DELIVERY_DAYS} days`),
  revisionsIncluded: z.number().int().min(0).max(MAX_REVISIONS).optional(),
});
const createSchema = serviceFields.strict();
const updateSchema = serviceFields
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');
const statusSchema = z.object({ status: z.enum(['active', 'paused']) });

/** Checks the category is active and the price is inside its limits. */
async function checkCategoryAndPrice(categoryId: string, pricePaise: number) {
  const category = await ServiceCategoryModel.findById(categoryId).lean();
  if (!category || !category.active) {
    throw new AppError(400, 'VALIDATION_ERROR', 'The request contains invalid fields', [
      { path: 'categoryId', message: 'This service type is not available' },
    ]);
  }
  if (pricePaise < category.minPricePaise || pricePaise > category.maxPricePaise) {
    throw new AppError(400, 'VALIDATION_ERROR', 'The request contains invalid fields', [
      {
        path: 'pricePaise',
        message: `${category.name} must be priced between ${formatRupees(category.minPricePaise)} and ${formatRupees(category.maxPricePaise)}`,
      },
    ]);
  }
  return category;
}

async function loadOwnService(creatorId: string, id: unknown): Promise<CreatorServiceDocument> {
  const value = String(id);
  const service = isValidObjectId(value)
    ? await CreatorServiceModel.findOne({ _id: value, creatorId, status: { $ne: 'archived' } })
    : null;
  if (!service) throw new AppError(404, 'NOT_FOUND', 'Service not found');
  return service;
}

function auditService(action: string, creatorId: string, serviceId: unknown, metadata: Record<string, unknown>, req: Parameters<typeof audit>[1]) {
  return audit({ action, actorId: creatorId, actorRole: 'creator', targetType: 'creatorService', targetId: String(serviceId), metadata }, req);
}

/** The creator's active and paused services (archived ones are hidden). */
router.get('/mine', ...creatorOnly, async (req, res) => {
  const services = await CreatorServiceModel.find({ creatorId: req.auth!.userId, status: { $ne: 'archived' } })
    .sort({ status: 1, createdAt: 1 })
    .populate<{ categoryId: { _id: unknown; slug: string; name: string } }>('categoryId', 'slug name');
  res.json({
    data: services.map((s) => {
      const json = s.toJSON() as Record<string, unknown>;
      const category = s.categoryId;
      return { ...json, categoryId: String(category._id), category: { id: String(category._id), slug: category.slug, name: category.name } };
    }),
    limit: MAX_SERVICES_PER_CREATOR,
  });
});

router.post('/', ...creatorOnly, async (req, res) => {
  const input = parse(createSchema, req.body);
  const creatorId = req.auth!.userId;
  await checkCategoryAndPrice(input.categoryId, input.pricePaise);
  await assertNoIdentity(creatorId, { title: input.title, description: input.description });

  const count = await CreatorServiceModel.countDocuments({ creatorId, status: { $ne: 'archived' } });
  if (count >= MAX_SERVICES_PER_CREATOR) {
    throw new AppError(409, 'SERVICE_LIMIT_REACHED', `You can have up to ${MAX_SERVICES_PER_CREATOR} services; archive one first`);
  }

  const service = await CreatorServiceModel.create({ ...input, creatorId });
  await auditService('creator.service.created', creatorId, service._id, { categoryId: input.categoryId, pricePaise: input.pricePaise }, req);
  res.status(201).json({ service: service.toJSON() });
});

router.put('/:id', ...creatorOnly, async (req, res) => {
  const input = parse(updateSchema, req.body);
  const creatorId = req.auth!.userId;
  const service = await loadOwnService(creatorId, req.params.id);

  if (input.categoryId !== undefined || input.pricePaise !== undefined) {
    await checkCategoryAndPrice(input.categoryId ?? String(service.categoryId), input.pricePaise ?? service.pricePaise);
  }
  await assertNoIdentity(creatorId, { title: input.title, description: input.description });
  const previousPrice = service.pricePaise;
  service.set(input);
  await service.save();
  await auditService('creator.service.updated', creatorId, service._id, { fields: Object.keys(input), previousPricePaise: previousPrice, pricePaise: service.pricePaise }, req);
  res.json({ service: service.toJSON() });
});

/** Pause or re-activate a service. */
router.patch('/:id/status', ...creatorOnly, async (req, res) => {
  const { status } = parse(statusSchema, req.body);
  const creatorId = req.auth!.userId;
  const service = await loadOwnService(creatorId, req.params.id);
  if (status === 'active') {
    // The category may have been disabled or its limits changed while paused
    await checkCategoryAndPrice(String(service.categoryId), service.pricePaise);
  }
  const previous = service.status;
  service.status = status;
  await service.save();
  await auditService('creator.service.status_changed', creatorId, service._id, { previousStatus: previous, status }, req);
  res.json({ service: service.toJSON() });
});

/** Archives the service. Kept for order history; it never comes back. */
router.delete('/:id', ...creatorOnly, async (req, res) => {
  const creatorId = req.auth!.userId;
  const service = await loadOwnService(creatorId, req.params.id);
  service.status = 'archived';
  service.archivedAt = new Date();
  await service.save();
  await auditService('creator.service.archived', creatorId, service._id, {}, req);
  res.status(204).end();
});

export default router;
