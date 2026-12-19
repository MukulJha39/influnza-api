import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { clearDatabase, startTestDatabase, stopTestDatabase } from '../../test/helpers';
import { marketplace } from '../../test/marketplace';
import { FakePaymentGateway } from '../../test/fakePaymentGateway';
import { ContactMessageModel } from './contactMessage.model';

const { api, bearer, signUp, adminToken } = marketplace(() => new FakePaymentGateway(), '94');

before(startTestDatabase);
after(stopTestDatabase);
beforeEach(clearDatabase);

const message = { name: 'Riya Shah', email: 'Riya@Example.com', topic: 'brand', message: 'We want to book five food creators in Pune next month.' };

test('contact info lists the topics and the business name', async () => {
  const res = await api.get('/api/v1/contact').expect(200);
  assert.equal(res.body.legalName, 'Influnza');
  assert.ok(res.body.topics.some((t: { value: string }) => t.value === 'payments'));
});

test('anyone can send a message; admins list and resolve it', async () => {
  const sent = await api.post('/api/v1/contact').send(message).expect(201);
  assert.ok(sent.body.message.id);
  const saved = await ContactMessageModel.findById(sent.body.message.id);
  assert.equal(saved?.email, 'riya@example.com');
  assert.equal(saved?.status, 'new');

  const admin = await adminToken();
  const list = await api.get('/api/v1/admin/contact-messages?status=new').set(bearer(admin)).expect(200);
  assert.equal(list.body.counts.new, 1);
  assert.equal(list.body.data[0].topicLabel, 'Booking creators (brands)');

  const resolved = await api.patch(`/api/v1/admin/contact-messages/${sent.body.message.id}`).set(bearer(admin)).send({ status: 'resolved', note: 'Called back' }).expect(200);
  assert.equal(resolved.body.message.status, 'resolved');
  const after = await api.get('/api/v1/admin/contact-messages').set(bearer(admin)).expect(200);
  assert.equal(after.body.counts.new, 0);
});

test('invalid messages are rejected with field errors', async () => {
  const res = await api.post('/api/v1/contact').send({ ...message, email: 'nope', message: 'hi' }).expect(400);
  const paths = res.body.error.details.map((d: { path: string }) => d.path);
  assert.ok(paths.includes('email'));
  assert.ok(paths.includes('message'));
});

test('honeypot submissions look accepted but are not stored', async () => {
  await api.post('/api/v1/contact').send({ ...message, website: 'http://spam.example' }).expect(201);
  assert.equal(await ContactMessageModel.countDocuments(), 0);
});

test('only admins can read messages', async () => {
  const brand = await signUp('buyer', 'Acme');
  await api.get('/api/v1/admin/contact-messages').set(bearer(brand.token)).expect(403);
  await api.get('/api/v1/admin/contact-messages').expect(401);
});
