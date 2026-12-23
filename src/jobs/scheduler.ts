import crypto from 'node:crypto';
import os from 'node:os';
import { JobLockModel } from './jobLock.model';

/**
 * A small MongoDB-backed scheduler for repeating background jobs.
 *
 * Each job has a document in `jobLocks`. A worker runs a job only after
 * claiming that document with one atomic update, so with several workers each
 * job still runs once per interval. A claim lasts `leaseMs`: if a worker
 * crashes mid-run, another one takes the job over once the claim lapses.
 * Jobs must be safe to run again, because a run that outlasts its lease can
 * overlap with the next one.
 */
export interface JobDefinition {
  name: string;
  /** Time between the start of one run and the next */
  everyMs: number;
  /** How long a claim lasts; longer than the job normally takes */
  leaseMs: number;
  /** After a failure, try again this soon instead of waiting a full interval */
  retryMs?: number;
  run: () => Promise<unknown>;
}

export type RunOutcome = 'ran' | 'failed' | 'skipped';

export interface RunReport {
  outcome: RunOutcome;
  /** The job's error message when outcome is 'failed' */
  error?: string;
}

const EPOCH = new Date(0);

/** Identifies this process in `lockedBy`, for debugging. */
export function workerId(): string {
  return `${os.hostname()}:${process.pid}:${crypto.randomBytes(3).toString('hex')}`;
}

async function ensureJobDocument(name: string): Promise<void> {
  try {
    await JobLockModel.updateOne(
      { _id: name },
      { $setOnInsert: { nextRunAt: EPOCH, lockedUntil: EPOCH } },
      { upsert: true },
    );
  } catch (error) {
    // Two workers creating the same document at once: the other one won, which is fine
    if ((error as { code?: number }).code !== 11000) throw error;
  }
}

/**
 * Runs the job if it is due and no other worker holds it. Returns what
 * happened; errors from the job itself are recorded, not thrown.
 */
export async function runJobIfDue(job: JobDefinition, owner: string, now = new Date()): Promise<RunReport> {
  await ensureJobDocument(job.name);

  const claimed = await JobLockModel.findOneAndUpdate(
    { _id: job.name, nextRunAt: { $lte: now }, lockedUntil: { $lte: now } },
    { $set: { lockedUntil: new Date(now.getTime() + job.leaseMs), lockedBy: owner, lastStartedAt: now } },
    { returnDocument: 'after' },
  ).lean();
  if (!claimed) return { outcome: 'skipped' };

  const started = Date.now();
  let outcome: RunOutcome = 'ran';
  let result: unknown;
  let errorMessage: string | undefined;
  try {
    result = await job.run();
  } catch (error) {
    outcome = 'failed';
    errorMessage = (error as Error).message || String(error);
  }

  const finished = new Date();
  const wait = outcome === 'failed' ? Math.min(job.retryMs ?? job.everyMs, job.everyMs) : job.everyMs;
  // Only release a claim we still hold: if it lapsed and another worker took over, leave theirs alone
  await JobLockModel.updateOne(
    { _id: job.name, lockedBy: owner },
    {
      $set: {
        lockedUntil: EPOCH,
        nextRunAt: new Date(now.getTime() + wait),
        lastFinishedAt: finished,
        lastDurationMs: Date.now() - started,
        lastError: errorMessage ?? null,
        ...(outcome === 'ran' ? { lastSucceededAt: finished, lastResult: result ?? null } : {}),
      },
    },
  );
  return { outcome, error: errorMessage };
}

export interface SchedulerOptions {
  /** How often to check whether jobs are due */
  tickMs?: number;
  owner?: string;
  onRun?: (job: JobDefinition, outcome: Exclude<RunOutcome, 'skipped'>, error?: string) => void;
}

export interface RunningScheduler {
  /** Stops checking for due jobs and waits for any run in progress to finish. */
  stop: () => Promise<void>;
}

/** Checks every `tickMs` (default 30 seconds) and runs whichever jobs are due. */
export function startScheduler(jobs: JobDefinition[], options: SchedulerOptions = {}): RunningScheduler {
  const owner = options.owner ?? workerId();
  const tickMs = options.tickMs ?? 30_000;
  let stopped = false;
  let current: Promise<void> = Promise.resolve();
  let ticking = false;

  async function tick(): Promise<void> {
    if (ticking || stopped) return; // the previous tick is still running a long job
    ticking = true;
    try {
      for (const job of jobs) {
        if (stopped) break;
        try {
          const { outcome, error } = await runJobIfDue(job, owner);
          if (outcome !== 'skipped') options.onRun?.(job, outcome, error);
        } catch (error) {
          // MongoDB unreachable: try again next tick
          console.error(`[jobs] could not check ${job.name}:`, (error as Error).message);
        }
      }
    } finally {
      ticking = false;
    }
  }

  const run = () => {
    current = tick();
  };
  run();
  const timer = setInterval(run, tickMs);

  return {
    async stop() {
      stopped = true;
      clearInterval(timer);
      await current;
    },
  };
}

/** Last run details for each job, for the health check. */
export async function getJobStates(names: string[]) {
  const docs = await JobLockModel.find({ _id: { $in: names } }).lean();
  return new Map(docs.map((d) => [d._id, d]));
}
