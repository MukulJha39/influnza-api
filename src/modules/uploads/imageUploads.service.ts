import crypto from 'node:crypto';
import { isValidObjectId } from 'mongoose';
import { getFileStorage } from '../../integrations/storage';
import { AppError } from '../../utils/AppError';
import { MAX_WEBSITE_IMAGE_BYTES, UPLOAD_TTL_HOURS, UPLOAD_TYPES, UPLOAD_URL_SECONDS, UploadModel, type ImagePurpose } from './upload.model';
import { cleanFileName, type UploadRequest } from './uploads.service';

/*
 * Brand logos, campaign covers and creator photos. Same flow as draft files: ask for a slot,
 * PUT the file straight to storage, then use the upload id. Slots that are
 * never used are deleted by the same worker sweep.
 */

const MAX_PENDING_PER_OWNER = 20;
/** Long enough for a feed that stays open; every response signs fresh links. */
const IMAGE_LINK_SECONDS = 6 * 60 * 60;

export interface StoredImage {
  key: string;
  name: string;
  contentType: string;
}

export async function createImageUpload(ownerId: string, purpose: ImagePurpose, input: UploadRequest) {
  const type = UPLOAD_TYPES[input.contentType];
  if (type?.kind !== 'image') throw new AppError(400, 'UNSUPPORTED_FILE_TYPE', 'Upload a JPG, PNG or WebP image');
  if (input.sizeBytes > MAX_WEBSITE_IMAGE_BYTES) {
    throw new AppError(400, 'FILE_TOO_LARGE', `Images can be up to ${MAX_WEBSITE_IMAGE_BYTES / 1024 / 1024} MB`);
  }
  if ((await UploadModel.countDocuments({ ownerId, status: 'pending' })) >= MAX_PENDING_PER_OWNER) {
    throw new AppError(429, 'TOO_MANY_UPLOADS', 'Too many unfinished uploads. Please try again tomorrow.');
  }
  const fileName = cleanFileName(input.fileName);
  const key = `images/${purpose}/${ownerId}/${crypto.randomUUID()}.${type.ext}`;
  const upload = await UploadModel.create({
    purpose,
    ownerId,
    key,
    fileName,
    contentType: input.contentType,
    sizeBytes: input.sizeBytes,
    expiresAt: new Date(Date.now() + UPLOAD_TTL_HOURS * 60 * 60 * 1000),
  });
  const target = getFileStorage().uploadTarget(key, input.contentType, input.sizeBytes, UPLOAD_URL_SECONDS);
  return {
    upload: { id: String(upload._id), fileName, contentType: input.contentType, sizeBytes: input.sizeBytes },
    target: { url: target.url, method: target.method, headers: target.headers, expiresAt: target.expiresAt },
  };
}

/** Takes a finished upload for use as an image. Each upload can be used once, by its owner, for its purpose. */
export async function claimImage(ownerId: string, purpose: ImagePurpose, uploadId: string): Promise<StoredImage> {
  const upload = isValidObjectId(uploadId) ? await UploadModel.findOne({ _id: uploadId, ownerId, purpose, status: 'pending' }) : null;
  if (!upload) throw new AppError(400, 'UPLOAD_NOT_FOUND', 'The image was not found. Upload it again.');
  const stored = await getFileStorage().head(upload.key);
  if (!stored || stored.sizeBytes !== upload.sizeBytes) {
    throw new AppError(400, 'UPLOAD_INCOMPLETE', 'The image has not finished uploading. Wait for it to finish, or upload it again.');
  }
  const claimed = await UploadModel.updateOne({ _id: upload._id, status: 'pending' }, { $set: { status: 'attached', attachedAt: new Date() } });
  if (!claimed.modifiedCount) throw new AppError(400, 'UPLOAD_NOT_FOUND', 'The image was already used. Upload it again.');
  return { key: upload.key, name: upload.fileName, contentType: upload.contentType };
}

/** Deletes an image that was replaced or removed. A failure only leaves an unused file behind. */
export async function discardImage(image: { key: string } | null | undefined): Promise<void> {
  if (!image?.key) return;
  try {
    await getFileStorage().delete(image.key);
    await UploadModel.updateOne({ key: image.key }, { $set: { status: 'deleted' } });
  } catch (error) {
    console.warn(`[uploads] could not delete ${image.key}: ${(error as Error).message}`);
  }
}

export function imageUrl(image: StoredImage | null | undefined): string | undefined {
  if (!image?.key) return undefined;
  return getFileStorage().downloadUrl(image.key, image.name, image.contentType, IMAGE_LINK_SECONDS, true);
}
