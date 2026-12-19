import { Worker } from 'bullmq';
import env from './config/env';
import { connectDatabase, disconnectDatabase } from './config/database';
import { createWorkerConnection } from './queues/connection';
import { INSTAGRAM_QUEUE, closeInstagramQueue, getInstagramQueue, processInstagramJob } from './queues/instagram.queue';
import { ORDERS_QUEUE, ORDER_SWEEP_EVERY_MS, closeOrdersQueue, getOrdersQueue, processOrdersJob } from './queues/orders.queue';

const SCAN_EVERY_MS = 6 * 60 * 60 * 1000;

async function main(): Promise<void> {
  await connectDatabase();

  const sandbox = new Worker(
    'sandbox',
    async (job) => ({ jobId: job.id, name: job.name, processedAt: new Date().toISOString() }),
    { connection: createWorkerConnection() },
  );

  // Low concurrency keeps us well inside Instagram's per-app rate limits
  const instagram = new Worker(INSTAGRAM_QUEUE, processInstagramJob, {
    connection: createWorkerConnection(),
    concurrency: 3,
  });

  // Order deadlines (48h accept, 72h review) and refund retries; one at a time
  const orders = new Worker(ORDERS_QUEUE, processOrdersJob, { connection: createWorkerConnection(), concurrency: 1 });

  // Repeating scan for due syncs, token refreshes and expired tokens
  await getInstagramQueue().upsertJobScheduler('instagram-scan', { every: SCAN_EVERY_MS }, { name: 'scan', data: {} });
  await getOrdersQueue().upsertJobScheduler('orders-sweep', { every: ORDER_SWEEP_EVERY_MS }, { name: 'sweep', data: {} });

  for (const worker of [sandbox, instagram, orders]) {
    worker.on('completed', (job) => console.log(`[${worker.name}] completed ${job.name} ${job.id}`));
    worker.on('failed', (job, error) =>
      console.error(`[${worker.name}] ${job?.name ?? 'job'} ${job?.id ?? 'unknown'} failed:`, error.message),
    );
  }

  async function shutdown(): Promise<void> {
    await Promise.all([sandbox.close(), instagram.close(), orders.close()]);
    await Promise.all([closeInstagramQueue(), closeOrdersQueue()]);
    await disconnectDatabase();
    process.exit(0);
  }
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  console.log(`BullMQ worker started (${env.nodeEnv})`);
}

main().catch((error: Error) => {
  console.error('Worker failed to start:', error.message);
  process.exit(1);
});
