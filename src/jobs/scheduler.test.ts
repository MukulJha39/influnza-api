import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { clearDatabase, startTestDatabase, stopTestDatabase } from '../test/helpers';
import { JobLockModel } from './jobLock.model';
import { runJobIfDue, startScheduler, type JobDefinition } from './scheduler';

before(startTestDatabase);
after(stopTestDatabase);
beforeEach(clearDatabase);

const MINUTE = 60_000;

function countingJob(overrides: Partial<JobDefinition> = {}) {
  const job: { runs: number; definition: JobDefinition } = {
    runs: 0,
    definition: {
      name: 'test-job',
      everyMs: 5 * MINUTE,
      leaseMs: 10 * MINUTE,
      async run() {
        job.runs++;
        return { runs: job.runs };
      },
      ...overrides,
    },
  };
  return job;
}

describe('runJobIfDue', () => {
  test('runs a new job straight away, then waits for the interval', async () => {
    const job = countingJob();
    const now = new Date('2027-01-01T10:00:00Z');

    assert.deepEqual(await runJobIfDue(job.definition, 'w1', now), { outcome: 'ran', error: undefined });
    assert.equal(job.runs, 1);

    const lock = await JobLockModel.findById('test-job').lean();
    assert.equal(lock?.nextRunAt.toISOString(), '2027-01-01T10:05:00.000Z');
    assert.equal(lock?.lockedUntil.getTime(), 0, 'released after the run');
    assert.deepEqual(lock?.lastResult, { runs: 1 });
    assert.equal(lock?.lastError, null);

    const tooSoon = new Date('2027-01-01T10:04:59Z');
    assert.equal((await runJobIfDue(job.definition, 'w1', tooSoon)).outcome, 'skipped');
    const due = new Date('2027-01-01T10:05:00Z');
    assert.equal((await runJobIfDue(job.definition, 'w2', due)).outcome, 'ran');
    assert.equal(job.runs, 2);
  });

  test('two workers at the same moment run the job once', async () => {
    let runs = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const job: JobDefinition = {
      name: 'test-job',
      everyMs: 5 * MINUTE,
      leaseMs: 10 * MINUTE,
      async run() {
        runs++;
        await gate;
      },
    };
    const now = new Date();
    const first = runJobIfDue(job, 'w1', now);
    // Wait until w1 holds the claim, then let w2 try while w1 is still running
    while (!(await JobLockModel.findOne({ _id: 'test-job', lockedBy: 'w1' }).lean())) {
      await new Promise((r) => setTimeout(r, 5));
    }
    const second = await runJobIfDue(job, 'w2', now);
    release();
    assert.equal((await first).outcome, 'ran');
    assert.equal(second.outcome, 'skipped');
    assert.equal(runs, 1);
  });

  test('many workers racing to create the job document run it once', async () => {
    const job = countingJob();
    const now = new Date();
    const results = await Promise.all(['a', 'b', 'c', 'd', 'e'].map((w) => runJobIfDue(job.definition, w, now)));
    assert.equal(results.filter((r) => r.outcome === 'ran').length, 1);
    assert.equal(job.runs, 1);
  });

  test('records a failure, releases the lock and retries sooner', async () => {
    const job: JobDefinition = {
      name: 'test-job',
      everyMs: 60 * MINUTE,
      leaseMs: 10 * MINUTE,
      retryMs: 2 * MINUTE,
      async run() {
        throw new Error('Instagram is down');
      },
    };
    const now = new Date('2027-01-01T10:00:00Z');
    assert.deepEqual(await runJobIfDue(job, 'w1', now), { outcome: 'failed', error: 'Instagram is down' });

    const lock = await JobLockModel.findById('test-job').lean();
    assert.equal(lock?.lastError, 'Instagram is down');
    assert.equal(lock?.lockedUntil.getTime(), 0);
    assert.equal(lock?.nextRunAt.toISOString(), '2027-01-01T10:02:00.000Z');
    assert.equal(lock?.lastSucceededAt, undefined);
  });

  test('a crashed worker’s claim lapses and another worker takes over', async () => {
    const job = countingJob();
    // w1 claimed the job at 10:00 and then crashed without releasing it
    await JobLockModel.create({
      _id: 'test-job',
      nextRunAt: new Date('2027-01-01T10:00:00Z'),
      lockedUntil: new Date('2027-01-01T10:10:00Z'),
      lockedBy: 'w1',
    });
    assert.equal((await runJobIfDue(job.definition, 'w2', new Date('2027-01-01T10:09:00Z'))).outcome, 'skipped');
    assert.equal((await runJobIfDue(job.definition, 'w2', new Date('2027-01-01T10:10:00Z'))).outcome, 'ran');
    assert.equal(job.runs, 1);
  });

  test('a worker whose claim lapsed does not overwrite the new owner', async () => {
    const job = countingJob();
    let takeOver!: () => Promise<void>;
    job.definition.run = async () => {
      await takeOver();
      return 'late';
    };
    takeOver = async () => {
      await JobLockModel.updateOne({ _id: 'test-job' }, { $set: { lockedBy: 'w2', lockedUntil: new Date(Date.now() + MINUTE) } });
    };
    await runJobIfDue(job.definition, 'w1', new Date());
    const lock = await JobLockModel.findById('test-job').lean();
    assert.equal(lock?.lockedBy, 'w2');
    assert.ok(lock!.lockedUntil.getTime() > Date.now(), 'w2 still holds its claim');
  });
});

describe('startScheduler', () => {
  test('runs due jobs on start and stops cleanly', async () => {
    const a = countingJob({ name: 'job-a' });
    const b = countingJob({ name: 'job-b' });
    const seen: string[] = [];
    const scheduler = startScheduler([a.definition, b.definition], {
      tickMs: 20,
      onRun: (job, outcome) => seen.push(`${job.name}:${outcome}`),
    });
    for (let i = 0; i < 100 && seen.length < 2; i++) await new Promise((r) => setTimeout(r, 10));
    await scheduler.stop();

    assert.deepEqual(seen.sort(), ['job-a:ran', 'job-b:ran']);
    // Not due again for 5 minutes, so repeated ticks did not run them twice
    assert.equal(a.runs, 1);
    assert.equal(b.runs, 1);
  });
});
