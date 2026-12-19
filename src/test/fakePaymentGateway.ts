import crypto from 'node:crypto';
import {
  hmacMatches,
  PaymentGatewayError,
  type GatewayOrder,
  type GatewayPayment,
  type GatewayRefund,
  type GatewayRefundStatus,
  type PaymentGateway,
} from '../integrations/payments';

const sign = (secret: string, payload: string) => crypto.createHmac('sha256', secret).update(payload).digest('hex');

/**
 * Controllable stand-in for Razorpay. Tests create a payment with pay(),
 * which returns what Razorpay Checkout would hand the browser.
 */
export class FakePaymentGateway implements PaymentGateway {
  readonly provider = 'razorpay' as const;
  readonly keyId = 'rzp_test_fake';
  readonly keySecret = 'fake-key-secret';
  readonly webhookSecret = 'fake-webhook-secret';

  orders = new Map<string, number>();
  payments = new Map<string, GatewayPayment>();
  refunds: Array<{ paymentId: string; amountPaise: number; id: string }> = [];
  captures = 0;
  createOrderError: Error | null = null;
  refundError: Error | null = null;
  refundStatus: GatewayRefundStatus = 'pending';
  private counter = 0;

  async createOrder(input: { amountPaise: number }): Promise<GatewayOrder> {
    if (this.createOrderError) throw this.createOrderError;
    const id = `order_fake${++this.counter}`;
    this.orders.set(id, input.amountPaise);
    return { id, amountPaise: input.amountPaise, currency: 'INR' };
  }

  /** Simulates a customer paying for a gateway order. */
  pay(orderId: string, options: { status?: GatewayPayment['status']; amountPaise?: number } = {}) {
    const id = `pay_fake${++this.counter}`;
    this.payments.set(id, {
      id,
      orderId,
      status: options.status ?? 'captured',
      amountPaise: options.amountPaise ?? this.orders.get(orderId)!,
      method: 'upi',
    });
    return { razorpayOrderId: orderId, razorpayPaymentId: id, razorpaySignature: sign(this.keySecret, `${orderId}|${id}`) };
  }

  verifyPaymentSignature(input: { orderId: string; paymentId: string; signature: string }): boolean {
    return hmacMatches(this.keySecret, `${input.orderId}|${input.paymentId}`, input.signature);
  }

  async fetchPayment(paymentId: string): Promise<GatewayPayment> {
    const payment = this.payments.get(paymentId);
    if (!payment) throw new PaymentGatewayError('The id provided does not exist', 400, 'BAD_REQUEST_ERROR');
    return { ...payment };
  }

  async capturePayment(paymentId: string): Promise<GatewayPayment> {
    const payment = this.payments.get(paymentId)!;
    if (payment.status !== 'authorized') throw new PaymentGatewayError('This payment has already been captured', 400);
    payment.status = 'captured';
    this.captures++;
    return { ...payment };
  }

  async refund(paymentId: string, amountPaise: number): Promise<GatewayRefund> {
    if (this.refundError) throw this.refundError;
    const id = `rfnd_fake${++this.counter}`;
    this.refunds.push({ paymentId, amountPaise, id });
    return { id, status: this.refundStatus, amountPaise };
  }

  verifyWebhookSignature(rawBody: Buffer, signature: string): boolean {
    return hmacMatches(this.webhookSecret, rawBody, signature);
  }

  /** A signed webhook body, as Razorpay would send it. */
  webhook(body: unknown): { raw: string; signature: string } {
    const raw = JSON.stringify(body);
    return { raw, signature: sign(this.webhookSecret, raw) };
  }
}
