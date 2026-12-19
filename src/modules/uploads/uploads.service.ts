import crypto from 'node:crypto';
import type { Request } from 'express';
import { Types, isValidObjectId } from 'mongoose';
import { getFileStorage } from '../../integrations/storage';
import { AppError } from '../../utils/AppError';
import { audit } from '../audit/audit.service';
import { OrderModel, type OrderDocument } from '../orders/orders.models';
import {
  MAX_FILES_PER_DRAFT,
  MAX_IMAGE_BYTES,
  MAX_VIDEO_BYTES,
  UPLOAD_TTL_HOURS,
  UPLOAD_TYPES,
  UPLOAD_URL_SECONDS,
  UploadModel,
} from './upload.model';

/** Drafts can be uploaded while the creator is working on them. */
const UPLOADABLE = ['in_progress', 'revision_requested'];
/** Unused slots one order may have at once. */
const MAX_PENDING_PER_ORDER = 20;
/** Download links for drafts last this long. */
const DOWNLOAD_URL_SECONDS = 15 * 60;

/** Keeps the original name readable but harmless: no paths, no control characters. */
export function cleanFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? 'file';
  const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, 150);
  return cleaned || 'file';
}

export interface UploadRequest {
  fileName: string;
  contentType: string;
  sizeBytes: number;
}

/** Creates an upload slot and a signed URL the browser PUTs the file to. */
export async function createDraftUpload(orderId: string, creatorId: string, input: UploadRequest, req: Request) {
  const type = UPLOAD_TYPES[input.contentType];
  if (!type) throw new AppError(400, 'UNSUPPORTED_FILE_TYPE', 'Upload an MP4, MOV or WebM video, or a JPG, PNG or WebP image');
  const max = type.kind === 'video' ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES;
  if (input.sizeBytes > max) {
    throw new AppError(400, 'FILE_TOO_LARGE', `${type.kind === 'video' ? 'Videos' : 'Images'} can be up to ${Math.round(max / 1024 / 1024)} MB`);
  }
  const order = isValidObjectId(orderId) ? await OrderModel.findOne({ _id: orderId, creatorId }).select('status number dispute') : null;
  if (!order) throw new AppError(404, 'NOT_FOUND', 'Order not found');
  if (!UPLOADABLE.includes(order.status) || order.dispute?.status === 'open') {
    throw new AppError(409, 'INVALID_ORDER_STATE', 'You can upload drafts while you are working on this order', { status: order.status });
  }
  const pending = await UploadModel.countDocuments({ orderId: order._id, status: 'pending' });
  if (pending >= MAX_PENDING_PER_ORDER) throw new AppError(429, 'TOO_MANY_UPLOADS', 'Too many unfinished uploads. Submit your draft or try again tomorrow.');

  const fileName = cleanFileName(input.fileName);
  const key = `drafts/${order._id}/${crypto.randomUUID()}.${type.ext}`;
  const upload = await UploadModel.create({
    orderId: order._id,
    creatorId,
    key,
    fileName,
    contentType: input.contentType,
    sizeBytes: input.sizeBytes,
    expiresAt: new Date(Date.now() + UPLOAD_TTL_HOURS * 60 * 60 * 1000),
  });
  const target = getFileStorage().uploadTarget(key, input.contentType, input.sizeBytes, UPLOAD_URL_SECONDS);
  await audit({ action: 'upload.created', actorId: creatorId, actorRole: 'creator', targetType: 'order', targetId: String(order._id), metadata: { number: order.number, uploadId: String(upload._id), contentType: input.contentType, sizeBytes: input.sizeBytes } }, req);
  return {
    upload: { id: String(upload._id), fileName, contentType: input.contentType, sizeBytes: input.sizeBytes },
    target: { url: target.url, method: target.method, headers: target.headers, expiresAt: target.expiresAt },
  };
}

/**
 * Checks that every upload belongs to this order, is unused and is really in
 * storage with the size the creator declared. Returns the draft's files.
 */
export async function filesForDraft(order: OrderDocument, uploadIds: string[]) {
  if (!uploadIds.length) return [];
  if (uploadIds.length > MAX_FILES_PER_DRAFT) throw new AppError(400, 'TOO_MANY_FILES', `Attach up to ${MAX_FILES_PER_DRAFT} files to a draft`);
  const ids = [...new Set(uploadIds)];
  if (!ids.every(isValidObjectId)) throw new AppError(400, 'UPLOAD_NOT_FOUND', 'One of the files was not found. Upload it again.');
  const uploads = await UploadModel.find({ _id: { $in: ids }, orderId: order._id, creatorId: order.creatorId, status: 'pending' });
  if (uploads.length !== ids.length) throw new AppError(400, 'UPLOAD_NOT_FOUND', 'One of the files was not found or was already used. Upload it again.');
  const storage = getFileStorage();
  for (const upload of uploads) {
    const stored = await storage.head(upload.key);
    if (!stored || stored.sizeBytes !== upload.sizeBytes) {
      throw new AppError(400, 'UPLOAD_INCOMPLETE', `"${upload.fileName}" has not finished uploading. Wait for it to finish, or upload it again.`);
    }
  }
  const byId = new Map(uploads.map((u) => [String(u._id), u]));
  return ids.map((id) => {
    const u = byId.get(id)!;
    return { uploadId: u._id, key: u.key, name: u.fileName, contentType: u.contentType, sizeBytes: u.sizeBytes };
  });
}

/** Marks uploads as used once the draft is saved. */
export async function markAttached(uploadIds: Types.ObjectId[]): Promise<void> {
  if (uploadIds.length) await UploadModel.updateMany({ _id: { $in: uploadIds }, status: 'pending' }, { $set: { status: 'attached', attachedAt: new Date() } });
}

/** A short-lived link to one draft file, for the order's brand, creator or an admin. */
export async function draftFileLink(order: OrderDocument, draftId: string, index: number, download: boolean) {
  const draft = order.drafts.find((d) => String(d._id) === draftId);
  const file = draft?.files?.[index];
  if (!file) throw new AppError(404, 'NOT_FOUND', 'File not found');
  const url = getFileStorage().downloadUrl(file.key, file.name, file.contentType, DOWNLOAD_URL_SECONDS, !download);
  return { url, expiresAt: new Date(Date.now() + DOWNLOAD_URL_SECONDS * 1000), name: file.name, contentType: file.contentType, sizeBytes: file.sizeBytes };
}

/** Worker: deletes files that were uploaded but never attached to a draft. */
export async function deleteExpiredUploads(now = new Date()): Promise<{ deleted: number }> {
  const expired = await UploadModel.find({ status: 'pending', expiresAt: { $lte: now } }).limit(200);
  let deleted = 0;
  const storage = getFileStorage();
  for (const upload of expired) {
    try {
      await storage.delete(upload.key);
      const result = await UploadModel.updateOne({ _id: upload._id, status: 'pending' }, { $set: { status: 'deleted' } });
      deleted += result.modifiedCount;
    } catch (error) {
      console.warn(`[uploads] could not delete ${upload.key}: ${(error as Error).message}`);
    }
  }
  return { deleted };
}
