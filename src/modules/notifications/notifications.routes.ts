import { Router } from 'express';
import { z } from 'zod';
import { authenticate, requireAudience, requireRole } from '../../middlewares/authenticate';
import { parse } from '../../utils/validation';
import { listNotifications, markAllRead, markRead, unreadCount } from './notifications.service';

/** /api/v1/notifications: the signed-in brand's or creator's inbox. */
const router = Router();
const marketplaceUser = [authenticate, requireRole('buyer', 'creator'), requireAudience('web')];

const listQuery = z.object({
  unread: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

router.get('/', ...marketplaceUser, async (req, res) => {
  res.json(await listNotifications(req.auth!.userId, parse(listQuery, req.query)));
});

/** Cheap enough to poll for the bell badge. */
router.get('/unread-count', ...marketplaceUser, async (req, res) => {
  res.json({ unreadCount: await unreadCount(req.auth!.userId) });
});

router.post('/read-all', ...marketplaceUser, async (req, res) => {
  res.json(await markAllRead(req.auth!.userId));
});

router.post('/:id/read', ...marketplaceUser, async (req, res) => {
  res.json(await markRead(req.auth!.userId, String(req.params.id)));
});

export default router;
