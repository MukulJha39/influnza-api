import env from '../../config/env';
import { MockPaymentGateway } from './mockGateway';
import { RazorpayGateway } from './razorpayGateway';
import type { PaymentGateway } from './types';

export * from './types';
export { MockPaymentGateway } from './mockGateway';
export { RazorpayGateway, hmacMatches } from './razorpayGateway';

let gateway: PaymentGateway = env.paymentProvider === 'razorpay' ? new RazorpayGateway() : new MockPaymentGateway();

export function getPaymentGateway(): PaymentGateway {
  return gateway;
}

/** Replace the gateway (tests). */
export function setPaymentGateway(next: PaymentGateway): void {
  gateway = next;
}
