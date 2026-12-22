import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import app from '../../app';
import { ORDER_SWEEP_EVERY_MS } from '../../jobs';
import { JobLockModel } from '../../jobs/jobLock.model';
import { clearDatabase, startTestDatabase, stopTestDatabase } from '../../test/helpers';

before(startTestDatabase);
after(stopTestDatabase);
beforeEach(clearDatabase);

test('reports degraded with 200 when the worker has not run', async () => {
  const response = await request(app).get('/api/v1/health').expect(200);
  assert.equal(response.body.status, 'degraded');
  assert.deepEqual(response.body.services, { mongo: 'connected', jobs: 'stopped' });
});

test('reports healthy when the orders sweep ran recently', async () => {
  await JobLockModel.create({
    _id: 'orders-sweep',
    nextRunAt: new Date(),
    lockedUntil: new Date(0),
    lastFinishedAt: new Date(),
  });
  const response = await request(app).get('/api/v1/health').expect(200);
  assert.equal(response.body.status, 'healthy');
  assert.equal(response.body.services.jobs, 'running');
});

test('a sweep that last ran long ago counts as stopped', async () => {
  await JobLockModel.create({
    _id: 'orders-sweep',
    nextRunAt: new Date(),
    lockedUntil: new Date(0),
    lastFinishedAt: new Date(Date.now() - 4 * ORDER_SWEEP_EVERY_MS),
  });
  const response = await request(app).get('/api/v1/health').expect(200);
  assert.equal(response.body.services.jobs, 'stopped');
});

test('unknown /api/v1 route returns 404 JSON', async () => {
  const response = await request(app).get('/api/v1/does-not-exist');
  assert.equal(response.status, 404);
  assert.equal(response.body.error.code, 'NOT_FOUND');
});
