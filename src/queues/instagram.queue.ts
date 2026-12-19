import { Queue, type Job } from 'bullmq';
import { findConnectionsDueForSync, syncConnection } from '../modules/instagram/instagram.service';
import { createProducerConnection, withTimeout } from './connection';

export const INSTAGRAM_QUEUE = 'instagram';

export type InstagramJob =
  | { name: 'sync'; data: { connectionId: string } }
  /** Repeating: marks expired tokens and queues syncs/refreshes that are due */
  | { name: 'scan'; data: Record<string, never> };

let queue: Queue | undefined;

export function getInstagramQueue(): Queue {
  queue ??= new Queue(INSTAGRAM_QUEUE, {
    connection: createProducerConnection(),
    defaultJobOptions: {
      attempts: 5,
      backoff: { type: 'exponential', delay: 60_000 },
      removeOnComplete: { age: 24 * 60 * 60, count: 1000 },
      removeOnFail: { age: 7 * 24 * 60 * 60 },
    },
  });
  // Without a listener BullMQ prints every reconnect failure; warn at most once a minute
  let lastWarned = 0;
  queue.on('error', (error) => {
    if (Date.now() - lastWarned < 60_000) return;
    lastWarned = Date.now();
    console.warn(`[instagram queue] Redis unavailable: ${error.message}`);
  });
  return queue;
}

/** Queues a sync. Returns false (instead of hanging) if Redis is unavailable. */
export async function enqueueInstagramSync(connectionId: string): Promise<boolean> {
  try {
    // jobId de-duplicates syncs for the same connection while one is waiting
    await withTimeout(getInstagramQueue().add('sync', { connectionId }, { jobId: `sync-${connectionId}` }), 2000);
    return true;
  } catch (error) {
    console.warn('[instagram] could not queue sync:', (error as Error).message);
    return false;
  }
}

export async function processInstagramJob(job: Pick<Job, 'name' | 'data'>): Promise<unknown> {
  if (job.name === 'sync') {
    return syncConnection((job.data as { connectionId: string }).connectionId);
  }
  if (job.name === 'scan') {
    const ids = await findConnectionsDueForSync();
    const q = getInstagramQueue();
    await q.addBulk(ids.map((connectionId) => ({ name: 'sync', data: { connectionId }, opts: { jobId: `sync-${connectionId}` } })));
    return { queued: ids.length };
  }
  throw new Error(`Unknown instagram job ${job.name}`);
}

export async function closeInstagramQueue(): Promise<void> {
  await queue?.close();
  queue = undefined;
}
