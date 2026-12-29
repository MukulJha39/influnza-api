import { Router } from 'express';
import { z } from 'zod';
import { authenticate, requireAudience, requireRole } from '../../middlewares/authenticate';
import { parse } from '../../utils/validation';
import { FEED_TABS, getFeed, getRail } from './feed.service';

const member = [authenticate, requireRole('buyer', 'creator'), requireAudience('web')];

const feedQuery = z.object({
  tab: z.enum(FEED_TABS).default('for_you'),
  cursor: z.string().max(300).optional(),
  limit: z.coerce.number().int().min(1).max(20).default(8),
});

/** /api/v1/feed: creators for brands, campaign posts for approved creators. */
const router = Router();

router.get('/', ...member, async (req, res) => {
  res.json(await getFeed({ userId: req.auth!.userId, role: req.auth!.role }, parse(feedQuery, req.query)));
});

router.get('/rail', ...member, async (req, res) => {
  res.json(await getRail({ userId: req.auth!.userId, role: req.auth!.role }));
});

export default router;
