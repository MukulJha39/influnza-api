import crypto from 'node:crypto';
import { hmacMatches } from './razorpayGateway';
import {
  PaymentGatewayError,
  type GatewayOrder,
  type GatewayPayment,
  type GatewayRefund,
  type PaymentGateway,
} from './types';

export const MOCK_SECRET = 'mock-payment-secret';

/**
 * Local stand-in for Razorpay (PAYMENT_PROVIDER=mock). Stateless: the amount
 * is encoded in the order id, and a payment id is "pay_mock_<order id>", so
 * it keeps working across API restarts. Every payment is captured.
 */
export class MockPaymentGateway implements PaymentGateway {
  readonly provider = 'mock' as const;
  readonly keyId = 'rzp_mock';

  async createOrder(input: { amountPaise: number }): Promise<GatewayOrder> {
    const id = `order_mock_${crypto.randomBytes(6).toString('hex')}_${input.amountPaise}`;
    return { id, amountPaise: input.amountPaise, currency: 'INR' };
  }

  /** The payment id the mock checkout produces for an order. */
  static paymentIdFor(orderId: string): string {
    return `pay_mock_${orderId}`;
  }

  static signatureFor(orderId: string, paymentId: string): string {
    return crypto.createHmac('sha256', MOCK_SECRET).update(`${orderId}|${paymentId}`).digest('hex');
  }

  verifyPaymentSignature(input: { orderId: string; paymentId: string; signature: string }): boolean {
    return hmacMatches(MOCK_SECRET, `${input.orderId}|${input.paymentId}`, input.signature);
  }

  async fetchPayment(paymentId: string): Promise<GatewayPayment> {
    const orderId = paymentId.replace(/^pay_mock_/, '');
    const amount = Number(orderId.split('_').pop());
    if (!paymentId.startsWith('pay_mock_order_mock_') || !Number.isInteger(amount)) {
      throw new PaymentGatewayError('Unknown payment', 400, 'BAD_REQUEST_ERROR');
    }
    return { id: paymentId, orderId, status: 'captured', amountPaise: amount, method: 'mock' };
  }

  async capturePayment(paymentId: string): Promise<GatewayPayment> {
    return this.fetchPayment(paymentId);
  }

  async refund(_paymentId: string, amountPaise: number): Promise<GatewayRefund> {
    return { id: `rfnd_mock_${crypto.randomBytes(6).toString('hex')}`, status: 'processed', amountPaise };
  }

  verifyWebhookSignature(rawBody: Buffer, signature: string): boolean {
    return hmacMatches(MOCK_SECRET, rawBody, signature);
  }
}
