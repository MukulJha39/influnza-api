import { Router } from 'express';
import { Types, isValidObjectId, type PipelineStage } from 'mongoose';
import { z } from 'zod';
import { adminOnly } from '../../middlewares/authenticate';
import { AppError } from '../../utils/AppError';
import { escapeRegex, parse } from '../../utils/validation';
import { AuditLogModel } from '../audit/auditLog.model';
import { audit } from '../audit/audit.service';
import { NicheModel } from '../catalog/catalog.models';
import {
  CreatorProfileModel,
  REVIEW_STATUSES,
  VERIFICATION_STATUSES,
  getOrCreateCreatorProfile,
  type ReviewStatus,
} from '../creators/creatorProfile.model';
import { countActiveServices, getCompletion, getVisibility, profileJson } from '../creators/creatorProfile.service';
import { CreatorServiceModel } from '../services/creatorService.model';
import { CONNECTION_STATUSES, InstagramConnectionModel } from '../instagram/instagramConnection.model';
import { InstagramInsightModel, InstagramMediaSnapshotModel } from '../instagram/instagramSnapshots.model';
import { UserModel } from '../users/user.model';

const router = Router();

const listQuery = z.object({
  verification: z.enum(VERIFICATION_STATUSES).optional(),
  /** Profile review status */
  profile: z.enum(REVIEW_STATUSES).optional(),
  /** Approved profiles edited since approval */
  changed: z.enum(['true']).optional(),
  /** Instagram connection status, or "none" for creators who never connected */
  instagram: z.enum([...CONNECTION_STATUSES, 'none']).optional(),
  q: z.string().trim().max(100).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

/** Fields from instagramConnections that admins may see (never the token). */
const CONNECTION_FIELDS = {
  status: 1, username: 1, name: 1, accountType: 1, profilePictureUrl: 1, followersCount: 1, followsCount: 1,
  mediaCount: 1, engagementRateBp: 1, avgLikes: 1, avgComments: 1, permissions: 1, connectedAt: 1,
  lastSyncedAt: 1, lastSyncError: 1, insightsUnavailable: 1, revokedAt: 1, revokedReason: 1, disconnectedAt: 1,
  tokenExpiresAt: 1, provider: 1, igUserId: 1,
};

/**
 * Creators with verification state and Instagram connection summary.
 * Pending verifications come first (oldest submission first), then newest creators.
 */
router.get('/', ...adminOnly, async (req, res) => {
  const { verification, profile, changed, instagram, q, page, limit } = parse(listQuery, req.query);

  const pipeline: PipelineStage[] = [
    { $match: { role: 'creator' } },
    { $lookup: { from: 'creatorProfiles', localField: '_id', foreignField: 'userId', as: 'profile' } },
    { $lookup: { from: 'instagramConnections', localField: '_id', foreignField: 'userId', as: 'connection', pipeline: [{ $project: CONNECTION_FIELDS }] } },
    {
      $lookup: {
        from: 'creatorServices',
        localField: '_id',
        foreignField: 'creatorId',
        as: 'services',
        pipeline: [{ $match: { status: 'active' } }, { $project: { _id: 1 } }],
      },
    },
    {
      $addFields: {
        profile: { $first: '$profile' },
        connection: { $first: '$connection' },
      },
    },
    {
      $addFields: {
        verificationStatus: { $ifNull: ['$profile.verification.status', 'unverified'] },
        instagramStatus: { $ifNull: ['$connection.status', 'none'] },
        reviewStatus: { $ifNull: ['$profile.review.status', 'draft'] },
        activeServices: { $size: '$services' },
        // Anything waiting on an admin (verification or profile review) comes first
        pendingFirst: {
          $cond: [
            { $or: [{ $eq: ['$profile.verification.status', 'pending'] }, { $eq: ['$profile.review.status', 'submitted'] }] },
            0,
            1,
          ],
        },
        waitingSince: {
          $switch: {
            branches: [
              { case: { $eq: ['$profile.review.status', 'submitted'] }, then: '$profile.review.submittedAt' },
              { case: { $eq: ['$profile.verification.status', 'pending'] }, then: '$profile.verification.submittedAt' },
            ],
            default: null,
          },
        },
      },
    },
  ];
  if (q) {
    // Name, email, phone digits, Instagram username or manually submitted handle
    const pattern = new RegExp(escapeRegex(q.replace(/^@/, '')), 'i');
    const digits = q.replace(/\D/g, '');
    pipeline.push({
      $match: {
        $or: [
          { name: pattern },
          { email: pattern },
          ...(digits.length >= 3 ? [{ phone: new RegExp(escapeRegex(digits)) }] : []),
          { 'connection.username': pattern },
          { 'profile.manualVerification.instagramHandle': pattern },
        ],
      },
    });
  }
  if (verification) pipeline.push({ $match: { verificationStatus: verification } });
  if (instagram) pipeline.push({ $match: { instagramStatus: instagram } });
  if (profile) pipeline.push({ $match: { reviewStatus: profile } });
  if (changed) pipeline.push({ $match: { 'profile.review.changedSinceApproval': true } });
  pipeline.push(
    { $sort: { pendingFirst: 1, waitingSince: 1, createdAt: -1 } },
    {
      $facet: {
        data: [
          { $skip: (page - 1) * limit },
          { $limit: limit },
          {
            $project: {
              _id: 0,
              id: { $toString: '$_id' },
              name: 1,
              phone: 1,
              email: 1,
              status: 1,
              createdAt: 1,
              verification: { $ifNull: ['$profile.verification', { status: 'unverified' }] },
              manualVerification: '$profile.manualVerification',
              review: { $ifNull: ['$profile.review', { status: 'draft' }] },
              city: '$profile.city',
              state: '$profile.state',
              activeServices: 1,
              instagram: '$connection',
            },
          },
        ],
        total: [{ $count: 'count' }],
      },
    },
  );

  const [result] = await UserModel.aggregate<{ data: unknown[]; total: Array<{ count: number }> }>(pipeline);
  const total = result?.total[0]?.count ?? 0;
  res.json({
    data: result?.data ?? [],
    pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
  });
});

async function loadCreator(id: string) {
  if (!isValidObjectId(id)) throw new AppError(404, 'NOT_FOUND', 'Creator not found');
  const user = await UserModel.findOne({ _id: id, role: 'creator' });
  if (!user) throw new AppError(404, 'NOT_FOUND', 'Creator not found');
  return user;
}

/** Everything an admin needs to verify a creator. */
router.get('/:id', ...adminOnly, async (req, res) => {
  const user = await loadCreator(String(req.params.id));
  const [profile, connection] = await Promise.all([
    getOrCreateCreatorProfile(user._id),
    InstagramConnectionModel.findOne({ userId: user._id }).select(Object.keys(CONNECTION_FIELDS).join(' ')).lean(),
  ]);
  const igUserId = connection?.igUserId;
  const [latestInsight, recentMedia, history, services, niches] = await Promise.all([
    igUserId ? InstagramInsightModel.findOne({ igUserId }).sort({ capturedAt: -1 }).select('-_id -userId -connectionId').lean() : null,
    igUserId
      ? InstagramMediaSnapshotModel.find({ igUserId })
          .sort({ postedAt: -1 })
          .limit(12)
          .select('-_id igMediaId caption mediaType mediaProductType permalink thumbnailUrl mediaUrl postedAt likeCount commentsCount')
          .lean()
      : [],
    AuditLogModel.find({ targetId: String(user._id), action: /^creator\.(verification|profile)\./ })
      .sort({ createdAt: -1 })
      .limit(30)
      .select('-_id action actorId actorRole outcome metadata createdAt')
      .lean(),
    CreatorServiceModel.find({ creatorId: user._id, status: { $ne: 'archived' } })
      .sort({ status: 1, createdAt: 1 })
      .populate<{ categoryId: { _id: unknown; name: string; slug: string } }>('categoryId', 'name slug'),
    profile.nicheIds?.length ? NicheModel.find({ _id: { $in: profile.nicheIds } }).select('slug name').lean() : [],
  ]);
  const activeServices = services.filter((s) => s.status === 'active').length;

  res.json({
    user: user.toJSON(),
    profile: profileJson(profile),
    niches: niches.map((n) => ({ id: String(n._id), slug: n.slug, name: n.name })),
    services: services.map((svc) => {
      const category = svc.categoryId;
      return { ...(svc.toJSON() as Record<string, unknown>), categoryId: String(category._id), category: { id: String(category._id), slug: category.slug, name: category.name } };
    }),
    completion: getCompletion(profile, activeServices, user.email),
    visibility: getVisibility(profile, user.status, activeServices, connection?.status),
    instagram: connection ? { ...connection, _id: undefined } : null,
    // lean() returns the insights Map as a plain object
    insights: latestInsight,
    recentMedia,
    history,
  });
});

const decisionSchema = z
  .object({
    decision: z.enum(['approve', 'reject']),
    reason: z.string().trim().max(500).optional(),
  })
  .refine((v) => v.decision === 'approve' || (v.reason?.length ?? 0) >= 5, {
    message: 'Give the creator a reason (at least 5 characters)',
    path: ['reason'],
  });

/** Approve or reject a creator's verification. Audited. */
router.patch('/:id/verification', ...adminOnly, async (req, res) => {
  const { decision, reason } = parse(decisionSchema, req.body);
  const user = await loadCreator(String(req.params.id));
  const profile = await getOrCreateCreatorProfile(user._id);
  const current = profile.verification!;

  if (current.status === 'unverified') {
    throw new AppError(409, 'NOTHING_TO_REVIEW', 'This creator has not connected Instagram or submitted details yet');
  }
  const connection = await InstagramConnectionModel.findOne({ userId: user._id }).lean();
  const viaOAuth = current.method === 'instagram_oauth';
  if (decision === 'approve' && viaOAuth && connection?.status !== 'active') {
    throw new AppError(409, 'INSTAGRAM_NOT_ACTIVE', 'The Instagram connection is not active; ask the creator to reconnect first');
  }

  const previous = current.status;
  const now = new Date();
  await CreatorProfileModel.updateOne(
    { _id: profile._id },
    {
      $set: {
        'verification.status': decision === 'approve' ? 'approved' : 'rejected',
        'verification.reviewedAt': now,
        'verification.reviewedBy': new Types.ObjectId(req.auth!.userId),
        'verification.reason': reason,
        'verification.igUserId': viaOAuth ? connection?.igUserId : current.igUserId,
      },
    },
  );
  await audit(
    {
      action: decision === 'approve' ? 'creator.verification.approved' : 'creator.verification.rejected',
      actorId: req.auth!.userId,
      actorRole: 'admin',
      targetType: 'creator',
      targetId: String(user._id),
      metadata: { previousStatus: previous, reason, method: current.method, igUserId: connection?.igUserId },
    },
    req,
  );

  const updated = await CreatorProfileModel.findById(profile._id);
  res.json({ profile: updated!.toJSON() });
});

const STATUS_ACTIONS = ['approve', 'request_changes', 'reject', 'suspend'] as const;
type StatusAction = (typeof STATUS_ACTIONS)[number];

/** Which profile review statuses each admin action may start from. */
const ALLOWED_FROM: Record<StatusAction, ReviewStatus[]> = {
  approve: ['submitted', 'suspended', 'approved'],
  request_changes: ['submitted', 'approved'],
  reject: ['submitted'],
  suspend: ['approved'],
};
const RESULT: Record<StatusAction, ReviewStatus> = {
  approve: 'approved',
  request_changes: 'changes_requested',
  reject: 'rejected',
  suspend: 'suspended',
};

const statusSchema = z
  .object({
    action: z.enum(STATUS_ACTIONS),
    reason: z.string().trim().max(500).optional(),
  })
  .refine((v) => v.action === 'approve' || (v.reason?.length ?? 0) >= 5, {
    message: 'Tell the creator why (at least 5 characters)',
    path: ['reason'],
  });

/**
 * Profile moderation: approve, request changes, reject or suspend. Audited.
 * Approving an already approved profile re-confirms it after creator edits.
 */
router.patch('/:id/status', ...adminOnly, async (req, res) => {
  const { action, reason } = parse(statusSchema, req.body);
  const user = await loadCreator(String(req.params.id));
  const profile = await getOrCreateCreatorProfile(user._id);
  const previous = profile.review!.status as ReviewStatus;

  const reapproval = action === 'approve' && previous === 'approved';
  if (!ALLOWED_FROM[action].includes(previous) || (reapproval && !profile.review?.changedSinceApproval)) {
    throw new AppError(409, 'INVALID_TRANSITION', `Cannot ${action.replace('_', ' ')} a profile that is ${previous.replace('_', ' ')}`);
  }
  if (action === 'approve') {
    if (profile.verification?.status !== 'approved') {
      throw new AppError(409, 'VERIFICATION_NOT_APPROVED', 'Approve the Instagram verification before the profile');
    }
    // Registration details are required when submitting. Creators who submitted or were approved
    // before those fields existed can still be approved.
    const { items } = getCompletion(profile, await countActiveServices(user._id), user.email);
    const missing = items.filter((i) => !i.done && i.key !== 'details');
    if (missing.length) {
      throw new AppError(
        409,
        'PROFILE_INCOMPLETE',
        'The profile is no longer complete',
        missing.map((i) => ({ path: i.key, message: i.label })),
      );
    }
  }

  const set: Record<string, unknown> = {
    'review.status': RESULT[action],
    'review.reviewedAt': new Date(),
    'review.reviewedBy': new Types.ObjectId(req.auth!.userId),
    'review.changedSinceApproval': false,
  };
  if (action !== 'approve') set['review.reason'] = reason;
  // Matching on the previous status stops two admins acting on the same profile at once
  const result = await CreatorProfileModel.updateOne(
    { _id: profile._id, 'review.status': previous },
    action === 'approve' ? { $set: set, $unset: { 'review.reason': 1 } } : { $set: set },
  );
  if (result.matchedCount === 0) {
    throw new AppError(409, 'CONFLICT', 'The profile changed while you were reviewing it; reload and try again');
  }
  await audit(
    {
      action: `creator.profile.${RESULT[action]}`,
      actorId: req.auth!.userId,
      actorRole: 'admin',
      targetType: 'creator',
      targetId: String(user._id),
      metadata: { previousStatus: previous, reason, reapproval },
    },
    req,
  );

  const updated = await CreatorProfileModel.findById(profile._id);
  res.json({ profile: updated!.toJSON() });
});

export default router;
