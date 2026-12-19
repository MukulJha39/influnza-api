import { Queue } from 'bullmq';
import { createProducerConnection } from './connection';

export const sandboxQueue = new Queue('sandbox', {
  connection: createProducerConnection(),
});

export async function closeSandboxQueue(): Promise<void> {
  await sandboxQueue.close();
}
