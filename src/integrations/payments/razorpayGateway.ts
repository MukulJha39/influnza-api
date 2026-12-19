import crypto from 'node:crypto';
import env from '../../config/env';
import {
  PaymentGatewayError,
  type GatewayOrder,
  type GatewayPayment,
  type GatewayRefund,
  type PaymentGateway,
} from './types';

/** HMAC-SHA256 hex, compared in constant time. */
export function hmacMatches(secret: string, payload: string | Buffer, signature: string): boolean {
  const expected = crypto.createHmac('sha256', secret).update(payload).digest('hex');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(String(signature), 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

interface RazorpayPaymentBody {
  id: string;
  order_id: string;
  status: GatewayPayment['status'];
  amount: number;
  method?: string;
}

interface RazorpayRefundBody {
  id: string;
  status: GatewayRefund['status'];
  amount: number;
}

/**
 * Razorpay Orders API over plain HTTPS (no SDK).
 * https://razorpay.com/docs/api/orders/ and /payments/
 */
export class RazorpayGateway implements PaymentGateway {
  readonly provider = 'razorpay' as const;

  constructor(
    readonly keyId = env.razorpayKeyId,
    private readonly keySecret = env.razorpayKeySecret,
    private readonly webhookSecret = env.razorpayWebhookSecret,
    private readonly baseUrl = env.razorpayApiUrl,
  ) {}

  private async call<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers: {
          Authorization: `Basic ${Buffer.from(`${this.keyId}:${this.keySecret}`).toString('base64')}`,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(15_000),
      });
    } catch (error) {
      throw new PaymentGatewayError(`Razorpay unreachable: ${(error as Error).message}`);
    }
    const payload = (await response.json().catch(() => null)) as { error?: { code?: string; description?: string } } | null;
    if (!response.ok) {
      throw new PaymentGatewayError(
        payload?.error?.description ?? `Razorpay returned ${response.status}`,
        response.status,
        payload?.error?.code,
      );
    }
    return payload as T;
  }

  async createOrder(input: { amountPaise: number; receipt: string; notes: Record<string, string> }): Promise<GatewayOrder> {
    const order = await this.call<{ id: string; amount: number }>('POST', '/orders', {
      amount: input.amountPaise,
      currency: 'INR',
      receipt: input.receipt,
      notes: input.notes,
    });
    return { id: order.id, amountPaise: order.amount, currency: 'INR' };
  }

  verifyPaymentSignature(input: { orderId: string; paymentId: string; signature: string }): boolean {
    return hmacMatches(this.keySecret, `${input.orderId}|${input.paymentId}`, input.signature);
  }

  private static toPayment(p: RazorpayPaymentBody): GatewayPayment {
    return { id: p.id, orderId: p.order_id, status: p.status, amountPaise: p.amount, method: p.method };
  }

  async fetchPayment(paymentId: string): Promise<GatewayPayment> {
    return RazorpayGateway.toPayment(await this.call<RazorpayPaymentBody>('GET', `/payments/${encodeURIComponent(paymentId)}`));
  }

  async capturePayment(paymentId: string, amountPaise: number): Promise<GatewayPayment> {
    return RazorpayGateway.toPayment(
      await this.call<RazorpayPaymentBody>('POST', `/payments/${encodeURIComponent(paymentId)}/capture`, {
        amount: amountPaise,
        currency: 'INR',
      }),
    );
  }

  async refund(paymentId: string, amountPaise: number, notes: Record<string, string>): Promise<GatewayRefund> {
    const refund = await this.call<RazorpayRefundBody>('POST', `/payments/${encodeURIComponent(paymentId)}/refund`, {
      amount: amountPaise,
      speed: 'normal',
      notes,
    });
    return { id: refund.id, status: refund.status, amountPaise: refund.amount };
  }

  verifyWebhookSignature(rawBody: Buffer, signature: string): boolean {
    return hmacMatches(this.webhookSecret, rawBody, signature);
  }
}
