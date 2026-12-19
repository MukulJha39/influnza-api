import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import app from '../../app';
import { disconnectRedis } from '../../config/redis';

after(async () => {
  await disconnectRedis();
});

test('GET /api/v1/health returns a health payload', async () => {
  const response = await request(app).get('/api/v1/health');
  assert.ok([200, 503].includes(response.status));
  assert.ok(['healthy', 'degraded'].includes(response.body.status));
  assert.ok(response.body.services.mongo);
  assert.ok(response.body.services.redis);
});

test('unknown /api/v1 route returns 404 JSON', async () => {
  const response = await request(app).get('/api/v1/does-not-exist');
  assert.equal(response.status, 404);
  assert.equal(response.body.error.code, 'NOT_FOUND');
});
