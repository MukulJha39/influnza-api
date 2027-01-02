import { Router } from 'express';
import { Types, isValidObjectId } from 'mongoose';
import { z } from 'zod';
import { authenticate, requireAudience, requireRole } from '../../middlewares/authenticate';
import { AppError } from '../../utils/AppError';
import { parse } from '../../utils/validation';
import { audit } from '../audit/audit.service';
import { INDIAN_STATES, LANGUAGES } from '../catalog/catalog.constants';
import { NicheModel } from '../catalog/catalog.models';
import { InstagramConnectionModel } from '../instagram/instagramConnection.model';
import { claimImage, discardImage } from '../uploads/imageUploads.service';
import { UserModel } from '../users/user.model';
import { creatorDetailFields } from './creatorDetails';
import { assertNoIdentity } from './creatorIdentity';
import {
  BIO_MAX_LENGTH,
  MAX_LANGUAGES,
  MAX_NICHES,
  getOrCreateCreatorProfile,
  type ReviewStatus,
} from './creatorProfile.model';
import { buildCreatorProfileView, countActiveServices, getCompletion, profileJson } from './creatorProfile.service';

const router = Router();
const creatorOnly = [authenticate, requireRole('creator'), requireAudience('web')];

/** Accepts "@handle", "handle" or an instagram.com profile URL. */
const handleSchema = z
  .string()
  .trim()
  .transform((value, ctx) => {
    const fromUrl = value.match(/^(?:https?:\/\/)?(?:www\.)?instagram\.com\/([^/?#]+)/i)?.[1];
    const handle = (fromUrl ?? value).replace(/^@/, '').toLowerCase();
    if (!/^[a-z0-9._]{1,30}$/.test(handle)) {
      ctx.addIssue({ code: 'custom', message: 'Enter a valid Instagram username' });
      return z.NEVER;
    }
    return handle;
  });

const manualSchema = z.object({
  instagramHandle: handleSchema,
  followersClaimed: z.coerce.number().int().min(0).max(1_000_000_000).optional(),
  note: z.string().trim().max(500).optional(),
});

const objectIdSchema = z.string().refine((v) => isValidObjectId(v), 'Invalid id');

const profileUpdateSchema = z
  .object({
    bio: z.string().trim().max(BIO_MAX_LENGTH, `Keep your bio under ${BIO_MAX_LENGTH} characters`),
    nicheIds: z
      .array(objectIdSchema)
      .max(MAX_NICHES, `Pick up to ${MAX_NICHES} niches`)
      .transform((ids) => [...new Set(ids)]),
    ...creatorDetailFields,
    /** From POST /uploads/images; null removes the photo */
    photoUploadId: z.string().nullable(),
    state: z.enum(INDIAN_STATES, { error: 'Pick a state or union territory' }),
    languages: z
      .array(z.enum(LANGUAGES, { error: 'Pick a language from the list' }))
      .max(MAX_LANGUAGES, `Pick up to ${MAX_LANGUAGES} languages`)
      .transform((langs) => [...new Set(langs)]),
  })
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');

/** Own creator profile with completion checklist and public visibility. */
router.get('/me', ...creatorOnly, async (req, res) => {
  res.json(await buildCreatorProfileView(req.auth!.userId));
});

/** Partial update of the profile fields. Approved profiles stay approved but are flagged for admins. */
router.put('/me', ...creatorOnly, async (req, res) => {
  const { email, photoUploadId, ...input } = parse(profileUpdateSchema, req.body);
  const userId = req.auth!.userId;

  if (input.nicheIds?.length) {
    const found = await NicheModel.countDocuments({ _id: { $in: input.nicheIds }, active: true });
    if (found !== input.nicheIds.length) {
      throw new AppError(400, 'VALIDATION_ERROR', 'The request contains invalid fields', [
        { path: 'nicheIds', message: 'One or more niches are not available' },
      ]);
    }
  }

  await assertNoIdentity(userId, { bio: input.bio });
  if (email) {
    const user = await UserModel.findById(userId).select('email').lean();
    if (user?.email && user.email !== email) {
      const message = 'This is the email you sign in with, so it cannot be changed here';
      throw new AppError(400, 'VALIDATION_ERROR', message, [{ path: 'email', message }]);
    }
  }

  const profile = await getOrCreateCreatorProfile(userId);
  const now = new Date();
  const oldPhoto = profile.photo?.key ? { key: profile.photo.key } : null;
  const photo = photoUploadId ? await claimImage(userId, 'creator_photo', photoUploadId) : undefined;
  profile.set({
    ...input,
    ...(email ? { contactEmail: email } : {}),
    ...(photoUploadId !== undefined ? { photo } : {}),
    ...(input.bio !== undefined ? { bio: input.bio || undefined } : {}),
    ...(input.nicheIds ? { nicheIds: input.nicheIds.map((id) => new Types.ObjectId(id)) } : {}),
  });
  profile.set('review.lastEditedAt', now);
  if (profile.review?.status === 'approved') profile.set('review.changedSinceApproval', true);
  await profile.save();
  if (photoUploadId !== undefined) await discardImage(oldPhoto);

  await audit(
    {
      action: 'creator.profile.updated',
      actorId: userId,
      actorRole: 'creator',
      targetType: 'creator',
      targetId: userId,
      metadata: { fields: Object.keys(req.body as object), reviewStatus: profile.review?.status },
    },
    req,
  );
  res.json(await buildCreatorProfileView(userId));
});

const SUBMITTABLE: ReadonlySet<ReviewStatus> = new Set(['draft', 'changes_requested', 'rejected']);

/** Sends the profile to the admin review queue once the checklist is complete. */
router.post('/me/submit', ...creatorOnly, async (req, res) => {
  const userId = req.auth!.userId;
  const profile = await getOrCreateCreatorProfile(userId);
  const status = profile.review!.status as ReviewStatus;

  if (status === 'submitted') throw new AppError(409, 'ALREADY_SUBMITTED', 'Your profile is already waiting for review');
  if (status === 'approved') throw new AppError(409, 'ALREADY_APPROVED', 'Your profile is already approved');
  if (status === 'suspended') throw new AppError(403, 'PROFILE_SUSPENDED', 'Your profile is suspended; contact support');
  if (!SUBMITTABLE.has(status)) throw new AppError(409, 'INVALID_STATUS', 'Your profile cannot be submitted right now');

  const [services, user] = await Promise.all([countActiveServices(userId), UserModel.findById(userId).select('email').lean()]);
  const completion = getCompletion(profile, services, user?.email);
  if (!completion.ready) {
    throw new AppError(
      400,
      'PROFILE_INCOMPLETE',
      'Finish your profile before submitting it',
      completion.items.filter((i) => !i.done).map((i) => ({ path: i.key, message: i.label })),
    );
  }

  profile.set({
    'review.status': 'submitted',
    'review.submittedAt': new Date(),
    'review.reason': undefined,
    'review.changedSinceApproval': false,
  });
  await profile.save();
  await audit(
    {
      action: 'creator.profile.submitted',
      actorId: userId,
      actorRole: 'creator',
      targetType: 'creator',
      targetId: userId,
      metadata: { previousStatus: status },
    },
    req,
  );
  res.json(await buildCreatorProfileView(userId));
});

/**
 * Manual verification fallback, for creators who cannot complete Instagram
 * OAuth (for example before Meta app review is approved).
 */
router.post('/me/manual-verification', ...creatorOnly, async (req, res) => {
  const input = parse(manualSchema, req.body);
  const userId = req.auth!.userId;

  const active = await InstagramConnectionModel.exists({ userId, status: 'active' });
  if (active) {
    throw new AppError(409, 'INSTAGRAM_ALREADY_CONNECTED', 'Your Instagram account is already connected; no manual check is needed');
  }
  const profile = await getOrCreateCreatorProfile(userId);
  if (profile.verification?.status === 'approved') {
    throw new AppError(409, 'ALREADY_VERIFIED', 'Your account is already verified');
  }

  const now = new Date();
  profile.set({
    manualVerification: {
      instagramHandle: input.instagramHandle,
      profileUrl: `https://www.instagram.com/${input.instagramHandle}/`,
      followersClaimed: input.followersClaimed,
      note: input.note,
      submittedAt: now,
    },
    verification: { status: 'pending', method: 'manual', submittedAt: now },
  });
  await profile.save();
  await audit(
    {
      action: 'creator.verification.manual_submitted',
      actorId: userId,
      actorRole: 'creator',
      targetType: 'creator',
      targetId: userId,
      metadata: { instagramHandle: input.instagramHandle },
    },
    req,
  );
  res.status(201).json({ profile: profileJson(profile) });
});

export default router;
