import { Router } from 'express';
import { z } from 'zod';
import { authenticate, requireAudience, requireRole } from '../../middlewares/authenticate';
import { uploadLimiter } from '../../middlewares/rateLimiters';
import { parse } from '../../utils/validation';
import { createImageUpload } from './imageUploads.service';
import { IMAGE_PURPOSES } from './upload.model';

const uploadSchema = z
  .object({
    purpose: z.enum(IMAGE_PURPOSES),
    fileName: z.string().trim().min(1).max(300),
    contentType: z.string().trim().max(100),
    sizeBytes: z.number().int().min(1, 'The file is empty'),
  })
  .strict();

/** /api/v1/uploads/images: slots for a brand's logo and campaign covers. */
const router = Router();

router.post('/images', uploadLimiter, authenticate, requireRole('buyer'), requireAudience('web'), async (req, res) => {
  const { purpose, ...file } = parse(uploadSchema, req.body);
  res.status(201).json(await createImageUpload(req.auth!.userId, purpose, file));
});

export default router;
