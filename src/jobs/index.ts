import { findConnectionsDueForSync, syncConnection } from '../modules/instagram/instagram.service';
import { processPendingDeliveries } from '../modules/notifications/notifications.service';
import { processDueDeadlines } from '../modules/orders/orders.service';
import { deleteExpiredUploads } from '../modules/uploads/uploads.service';
import type { JobDefinition } from './scheduler';

const MINUTE = 60 * 1000;

/** How often the worker checks order deadlines and stuck refunds. */
export const ORDER_SWEEP_EVERY_MS = 5 * MINUTE;

/** At most this many Instagram syncs run at once, to stay well inside Meta's rate limits. */
const INSTAGRAM_SYNC_CONCURRENCY = 3;

/** Runs `task` for every item, `limit` at a time. Failures are counted, not thrown. */
async function forEachLimited<T>(items: T[], limit: number, task: (item: T) => Promise<unknown>) {
  let next = 0;
  let failed = 0;
  async function lane(): Promise<void> {
    while (next < items.length) {
      const item = items[next++];
      try {
        await task(item);
      } catch {
        failed++;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
  return { done: items.length - failed, failed };
}

/**
 * Cancels and refunds orders not accepted or paid in time, auto-approves
 * drafts not reviewed in time, retries refunds that did not start, sends
 * deadline reminders, retries emails and SMS that did not go out and deletes
 * uploads never attached to a draft. Every step is idempotent.
 */
export const ordersSweepJob: JobDefinition = {
  name: 'orders-sweep',
  everyMs: ORDER_SWEEP_EVERY_MS,
  leaseMs: 15 * MINUTE,
  retryMs: MINUTE,
  async run() {
    const deadlines = await processDueDeadlines();
    const notifications = await processPendingDeliveries();
    const uploads = await deleteExpiredUploads();
    return { ...deadlines, notificationsRetried: notifications.retried, uploadsDeleted: uploads.deleted };
  },
};

/**
 * Marks lapsed Instagram tokens expired, then syncs every connection that is
 * due (not synced for INSTAGRAM_SYNC_INTERVAL_HOURS, or token due for refresh).
 * A sync that fails stays due, so the next hourly run retries it.
 */
export const instagramSyncJob: JobDefinition = {
  name: 'instagram-sync',
  everyMs: 60 * MINUTE,
  leaseMs: 60 * MINUTE,
  retryMs: 10 * MINUTE,
  async run() {
    const ids = await findConnectionsDueForSync();
    const { done, failed } = await forEachLimited(ids, INSTAGRAM_SYNC_CONCURRENCY, (id) => syncConnection(id));
    return { due: ids.length, synced: done, failed };
  },
};

export const JOBS: JobDefinition[] = [ordersSweepJob, instagramSyncJob];
