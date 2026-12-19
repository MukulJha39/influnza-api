import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import app from '../../app';

test('GET / shows the home page', async () => {
  const res = await request(app).get('/');
  assert.equal(res.status, 200);
  assert.match(res.headers['content-type'], /text\/html/);
  assert.match(res.text, /<h1>Influnza API<\/h1>/);
});

test('the API docs are not served', async () => {
  const res = await request(app).get('/api/v1/docs/');
  assert.equal(res.status, 404);
});
