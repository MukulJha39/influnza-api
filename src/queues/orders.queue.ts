import { Queue } from 'bullmq';
import { processPendingDeliveries } from '../modules/notifications/notifications.service';
import { processDueDeadlines } from '../modules/orders/orders.service';
import { deleteExpiredUploads } from '../modules/uploads/uploads.service';
import { createProducerConnection } from './connection';

export const ORDERS_QUEUE = 'orders';

/** How often the worker checks order deadlines and stuck refunds. */
export const ORDER_SWEEP_EVERY_MS = 5 * 60 * 1000;

let queue: Queue | undefined;

export function getOrdersQueue(): Queue {
  queue ??= new Queue(ORDERS_QUEUE, {
    connection: createProducerConnection(),
    defaultJobOptions: { removeOnComplete: { count: 100 }, removeOnFail: { age: 7 * 24 * 60 * 60 } },
  });
  return queue;
}

/**
 * Repeating "sweep": cancels and refunds orders not accepted or paid in time,
 * auto-approves drafts not reviewed in time, retries refunds that did not
 * start, sends deadline reminders, retries emails and SMS that did not go out
 * and deletes uploads never attached to a draft. Every step is idempotent, so
 * an overlapping run is harmless.
 */
export async function processOrdersJob(job: { name: string }): Promise<unknown> {
  if (job.name === 'sweep') {
    const deadlines = await processDueDeadlines();
    const notifications = await processPendingDeliveries();
    const uploads = await deleteExpiredUploads();
    return { ...deadlines, notificationsRetried: notifications.retried, uploadsDeleted: uploads.deleted };
  }
  throw new Error(`Unknown orders job ${job.name}`);
}

export async function closeOrdersQueue(): Promise<void> {
  await queue?.close();
  queue = undefined;
}
