import { Router, type Request } from 'express';
import { isValidObjectId } from 'mongoose';
import { z } from 'zod';
import { adminOnly, authenticate, requireAudience, requireRole } from '../../middlewares/authenticate';
import { commentLimiter, socialLimiter } from '../../middlewares/rateLimiters';
import { parse } from '../../utils/validation';
import { addComment, deleteComment, getEngagement, listComments, listCommentsForAdmin, moderateComment, reportComment, setReaction } from './engagement.service';
import { follow, followStatus, listFollows, unfollow, type Viewer } from './follows.service';
import { COMMENT_MAX_LENGTH, REPORT_REASONS, TARGET_TYPES } from './social.models';

const member = [authenticate, requireRole('buyer', 'creator'), requireAudience('web')];
const viewerOf = (req: Request): Viewer => ({ userId: req.auth!.userId, role: req.auth!.role });

const pageQuery = z.object({
  page: z.coerce.number().int().min(1).max(500).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

/** /api/v1/follows */
export const followsRouter = Router();

followsRouter.get('/followers', ...member, async (req, res) => {
  res.json(await listFollows(viewerOf(req), 'followers', parse(pageQuery, req.query)));
});
followsRouter.get('/following', ...member, async (req, res) => {
  res.json(await listFollows(viewerOf(req), 'following', parse(pageQuery, req.query)));
});
followsRouter.get('/:userId', ...member, async (req, res) => {
  res.json(await followStatus(viewerOf(req), String(req.params.userId)));
});
followsRouter.put('/:userId', socialLimiter, ...member, async (req, res) => {
  res.json(await follow(viewerOf(req), String(req.params.userId)));
});
followsRouter.delete('/:userId', socialLimiter, ...member, async (req, res) => {
  res.json(await unfollow(viewerOf(req), String(req.params.userId)));
});

/** /api/v1/engagement: likes, saves and comments on creators and campaign posts */
export const engagementRouter = Router();

const targetParams = z.object({ type: z.enum(TARGET_TYPES), id: z.string() });
const target = (req: Request) => parse(targetParams, req.params);

const reportSchema = z.object({ reason: z.enum(REPORT_REASONS) }).strict();
engagementRouter.post('/comments/:id/report', socialLimiter, ...member, async (req, res) => {
  res.json(await reportComment(viewerOf(req), String(req.params.id), parse(reportSchema, req.body).reason));
});
engagementRouter.delete('/comments/:id', socialLimiter, ...member, async (req, res) => {
  await deleteComment(viewerOf(req), String(req.params.id), req);
  res.status(204).end();
});

engagementRouter.get('/:type/:id', ...member, async (req, res) => {
  const { type, id } = target(req);
  res.json(await getEngagement(viewerOf(req), type, id));
});

for (const kind of ['like', 'save'] as const) {
  engagementRouter.put(`/:type/:id/${kind}`, socialLimiter, ...member, async (req, res) => {
    const { type, id } = target(req);
    res.json(await setReaction(viewerOf(req), type, id, kind, true));
  });
  engagementRouter.delete(`/:type/:id/${kind}`, socialLimiter, ...member, async (req, res) => {
    const { type, id } = target(req);
    res.json(await setReaction(viewerOf(req), type, id, kind, false));
  });
}

const commentsQuery = z.object({
  before: z.string().refine((v) => isValidObjectId(v), 'Invalid cursor').optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
engagementRouter.get('/:type/:id/comments', ...member, async (req, res) => {
  const { type, id } = target(req);
  res.json(await listComments(viewerOf(req), type, id, parse(commentsQuery, req.query)));
});

const commentSchema = z
  .object({ body: z.string().trim().min(1, 'Write a comment').max(COMMENT_MAX_LENGTH, `Keep comments under ${COMMENT_MAX_LENGTH} characters`) })
  .strict();
engagementRouter.post('/:type/:id/comments', commentLimiter, ...member, async (req, res) => {
  const { type, id } = target(req);
  res.status(201).json(await addComment(viewerOf(req), type, id, parse(commentSchema, req.body).body));
});

/** /api/v1/admin/comments */
export const adminCommentsRouter = Router();

const adminQuery = z.object({
  filter: z.enum(['all', 'reported', 'hidden']).default('all'),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
adminCommentsRouter.get('/', ...adminOnly, async (req, res) => {
  res.json(await listCommentsForAdmin(parse(adminQuery, req.query)));
});

const moderateSchema = z
  .object({
    hidden: z.boolean(),
    reason: z.string().trim().min(5, 'Give a reason (at least 5 characters)').max(500).optional(),
  })
  .strict()
  .refine((v) => !v.hidden || Boolean(v.reason), { message: 'Give a reason for hiding this comment', path: ['reason'] });
adminCommentsRouter.patch('/:id', ...adminOnly, async (req, res) => {
  res.json(await moderateComment(req.auth!.userId, String(req.params.id), parse(moderateSchema, req.body), req));
});
