import env from './config/env';
import { connectDatabase, disconnectDatabase } from './config/database';
import { JOBS } from './jobs';
import { startScheduler, workerId } from './jobs/scheduler';

/**
 * Background worker: runs the repeating jobs in src/jobs. Their schedule and
 * locks live in MongoDB (`jobLocks`), so several workers can run side by side
 * and each job still runs once per interval.
 */
async function main(): Promise<void> {
  await connectDatabase();

  const scheduler = startScheduler(JOBS, {
    owner: workerId(),
    onRun: (job, outcome, error) => {
      if (outcome === 'failed') console.error(`[jobs] ${job.name} failed: ${error}`);
      else console.log(`[jobs] ${job.name} completed`);
    },
  });

  async function shutdown(): Promise<void> {
    await scheduler.stop();
    await disconnectDatabase();
    process.exit(0);
  }
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  console.log(`Worker started (${env.nodeEnv}): ${JOBS.map((j) => j.name).join(', ')}`);
}

main().catch((error: Error) => {
  console.error('Worker failed to start:', error.message);
  process.exit(1);
});
