import { Router } from 'express';
import mongoose from 'mongoose';
import { ORDER_SWEEP_EVERY_MS, ordersSweepJob } from '../../jobs';
import { getJobStates } from '../../jobs/scheduler';

type ServiceState = 'connected' | 'disconnected';
/** running: the worker ran the orders sweep recently; stopped: it has not; unknown: no database */
type JobsState = 'running' | 'stopped' | 'unknown';

export interface HealthResponse {
  status: 'healthy' | 'degraded';
  services: { mongo: ServiceState; jobs: JobsState };
  timestamp: string;
}

/** The orders sweep runs every 5 minutes; three missed runs means the worker is not running. */
const JOBS_STALE_AFTER_MS = 3 * ORDER_SWEEP_EVERY_MS;

const router = Router();

/**
 * 503 only when MongoDB is down, since the API cannot serve requests then.
 * A stopped worker reports `degraded` with 200: the API itself still works.
 */
router.get('/', async (_req, res) => {
  const mongo: ServiceState = mongoose.connection.readyState === 1 ? 'connected' : 'disconnected';
  let jobs: JobsState = 'unknown';
  if (mongo === 'connected') {
    try {
      const sweep = (await getJobStates([ordersSweepJob.name])).get(ordersSweepJob.name);
      const lastRun = sweep?.lastFinishedAt?.getTime() ?? 0;
      jobs = Date.now() - lastRun <= JOBS_STALE_AFTER_MS ? 'running' : 'stopped';
    } catch {
      jobs = 'unknown';
    }
  }

  const body: HealthResponse = {
    status: mongo === 'connected' && jobs === 'running' ? 'healthy' : 'degraded',
    services: { mongo, jobs },
    timestamp: new Date().toISOString(),
  };
  res.status(mongo === 'connected' ? 200 : 503).json(body);
});

export default router;
