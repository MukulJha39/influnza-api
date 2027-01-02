import { Router } from 'express';
import { z } from 'zod';
import { authenticate, requireAudience, requireRole } from '../../middlewares/authenticate';
import { discoveryLimiter } from '../../middlewares/rateLimiters';
import { nameSchema, parse } from '../../utils/validation';
import { BRAND_ABOUT_MAX_LENGTH, MAX_BRAND_NICHES } from './brandProfile.model';
import { getOwnBrand, getPublicBrand, saveBrandProfile } from './brands.service';

const buyerOnly = [authenticate, requireRole('buyer'), requireAudience('web')];
const blankToUndefined = (v: string | undefined) => v || undefined;

const profileSchema = z
  .object({
    name: nameSchema.optional(),
    about: z.string().trim().max(BRAND_ABOUT_MAX_LENGTH, `Keep it under ${BRAND_ABOUT_MAX_LENGTH} characters`).optional().transform(blankToUndefined),
    website: z
      .string()
      .trim()
      .max(300)
      .refine((v) => v === '' || (URL.canParse(v) && new URL(v).protocol === 'https:'), 'Enter a full link starting with https://')
      .optional()
      .transform(blankToUndefined),
    city: z.string().trim().max(60).optional().transform(blankToUndefined),
    nicheIds: z.array(z.string()).min(1, 'Pick at least one niche').max(MAX_BRAND_NICHES, `Pick up to ${MAX_BRAND_NICHES} niches`),
    logoUploadId: z.string().nullable().optional(),
  })
  .strict();

/** /api/v1/brands: a brand's own profile, and the public brand page. */
const router = Router();

router.get('/me', ...buyerOnly, async (req, res) => {
  res.json(await getOwnBrand(req.auth!.userId));
});

router.put('/me', ...buyerOnly, async (req, res) => {
  res.json(await saveBrandProfile(req.auth!.userId, parse(profileSchema, req.body), req));
});

router.get('/:id', discoveryLimiter, async (req, res) => {
  const brand = await getPublicBrand(String(req.params.id));
  res.set('Cache-Control', 'public, max-age=30');
  res.json(brand);
});

export default router;
