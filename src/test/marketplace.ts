import request from 'supertest';
import app from '../app';
import { hashPassword } from '../modules/auth/auth.service';
import { NicheModel, ServiceCategoryModel } from '../modules/catalog/catalog.models';
import { CreatorProfileModel } from '../modules/creators/creatorProfile.model';
import { InstagramConnectionModel } from '../modules/instagram/instagramConnection.model';
import { CreatorServiceModel } from '../modules/services/creatorService.model';
import { UserModel } from '../modules/users/user.model';
import type { FakePaymentGateway } from './fakePaymentGateway';

/**
 * Helpers for tests that need people, listed creators and paid orders.
 * `gateway()` returns the FakePaymentGateway the test file installed.
 */
export function marketplace(gateway: () => FakePaymentGateway, phonePrefix: string) {
  const api = request(app);
  let counter = 0;
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
  const BRIEF = { requirements: 'Show our new monsoon jacket in a 30 second reel, outdoors, upbeat music.', links: [] };

  async function signUp(role: 'creator' | 'buyer', name = `Test ${role}`) {
    const phone = `${phonePrefix}${String(10000000 + ++counter).padStart(8, '0')}`;
    const reg = await api.post('/api/v1/auth/register').send({ role, name, phone }).expect(201);
    const res = await api.post('/api/v1/auth/verify-otp').send({ phone, purpose: 'register', code: reg.body.otp.devCode }).expect(200);
    return { token: res.body.accessToken as string, userId: res.body.user.id as string, phone: `+91${phone}` };
  }

  async function adminToken(): Promise<string> {
    const email = `ops${++counter}@influenzaa.test`;
    await UserModel.create({ role: 'admin', status: 'active', name: 'Ops', email, passwordHash: await hashPassword('admin password 123') });
    const res = await api.post('/api/v1/admin/auth/login').send({ email, password: 'admin password 123' }).expect(200);
    return res.body.accessToken;
  }

  async function listedCreator(services: Array<{ slug: string; pricePaise: number; revisions?: number; days?: number }>, name = 'Priya Sharma') {
    const user = await signUp('creator', name);
    const fashion = await NicheModel.findOne({ slug: 'fashion' });
    await CreatorProfileModel.create({
      userId: user.userId,
      bio: 'Fashion creator making honest reels for young Indian audiences every week.',
      nicheIds: [fashion!._id],
      city: 'Mumbai',
      state: 'Maharashtra',
      languages: ['Hindi'],
      review: { status: 'approved' },
      verification: { status: 'approved', method: 'instagram_oauth', igUserId: `ig-${user.userId}` },
    });
    await InstagramConnectionModel.create({ userId: user.userId, provider: 'mock', status: 'active', igUserId: `ig-${user.userId}`, username: `creator.${phonePrefix}.${counter}`, followersCount: 50_000 });
    const serviceIds: string[] = [];
    for (const s of services) {
      const category = await ServiceCategoryModel.findOne({ slug: s.slug });
      const created = await CreatorServiceModel.create({
        creatorId: user.userId, categoryId: category!._id, title: `${category!.name} package`, pricePaise: s.pricePaise,
        deliveryDays: s.days ?? 5, revisionsIncluded: s.revisions ?? 1, status: 'active',
      });
      serviceIds.push(String(created._id));
    }
    return { ...user, serviceIds };
  }

  /** Cart → checkout → booking paid. Returns the orders (brand view) and the booking payment id. */
  async function buy(token: string, serviceIds: string[]) {
    for (const id of serviceIds) await api.post('/api/v1/cart/items').set(bearer(token)).send({ serviceId: id }).expect(201);
    const checkout = await api.post('/api/v1/checkout').set(bearer(token)).send({ brief: BRIEF }).expect(201);
    const paid = gateway().pay(checkout.body.gateway.orderId);
    const verified = await api.post(`/api/v1/checkout/${checkout.body.payment.id}/verify`).set(bearer(token)).send(paid).expect(200);
    return { paymentId: checkout.body.payment.id as string, orders: verified.body.orders as Array<{ id: string; number: string }> };
  }

  /** Creator accepts and the brand pays the balance: the order is in progress. Returns the balance payment id. */
  async function acceptAndPay(creatorToken: string, buyerToken: string, orderId: string) {
    await api.post(`/api/v1/orders/${orderId}/accept`).set(bearer(creatorToken)).expect(200);
    const session = (await api.post(`/api/v1/orders/${orderId}/pay`).set(bearer(buyerToken)).expect(201)).body;
    const paid = gateway().pay(session.gateway.orderId);
    await api.post(`/api/v1/checkout/${session.payment.id}/verify`).set(bearer(buyerToken)).send(paid).expect(200);
    return session.payment.id as string;
  }

  /** In progress → draft → approved → completed (services that need posting share a live link). */
  async function complete(creatorToken: string, buyerToken: string, orderId: string) {
    await api.post(`/api/v1/orders/${orderId}/drafts`).set(bearer(creatorToken)).send({ url: 'https://drive.google.com/file/d/abc' }).expect(200);
    const approved = await api.post(`/api/v1/orders/${orderId}/approve`).set(bearer(buyerToken)).expect(200);
    if (approved.body.order.status === 'approved') {
      await api.post(`/api/v1/orders/${orderId}/live`).set(bearer(creatorToken)).send({ url: 'https://www.instagram.com/reel/abc/' }).expect(200);
    }
  }

  return { api, bearer, signUp, adminToken, listedCreator, buy, acceptAndPay, complete };
}
