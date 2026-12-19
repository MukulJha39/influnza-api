/**
 * Payment gateway boundary. The rest of the API only uses this interface, so
 * Razorpay can be swapped for the mock gateway in development and tests.
 * All amounts are integer paise.
 */

export type GatewayPaymentStatus = 'created' | 'authorized' | 'captured' | 'refunded' | 'failed';
export type GatewayRefundStatus = 'pending' | 'processed' | 'failed';

export interface GatewayOrder {
  id: string;
  amountPaise: number;
  currency: 'INR';
}

export interface GatewayPayment {
  id: string;
  orderId: string;
  status: GatewayPaymentStatus;
  amountPaise: number;
  method?: string;
}

export interface GatewayRefund {
  id: string;
  status: GatewayRefundStatus;
  amountPaise: number;
}

export interface PaymentGateway {
  readonly provider: 'razorpay' | 'mock';
  /** Public key the browser checkout needs (never the secret). */
  readonly keyId: string;
  createOrder(input: { amountPaise: number; receipt: string; notes: Record<string, string> }): Promise<GatewayOrder>;
  /** Checks the signature the browser checkout returns after payment. */
  verifyPaymentSignature(input: { orderId: string; paymentId: string; signature: string }): boolean;
  fetchPayment(paymentId: string): Promise<GatewayPayment>;
  capturePayment(paymentId: string, amountPaise: number): Promise<GatewayPayment>;
  refund(paymentId: string, amountPaise: number, notes: Record<string, string>): Promise<GatewayRefund>;
  /** Checks the X-Razorpay-Signature header of a webhook against the raw body. */
  verifyWebhookSignature(rawBody: Buffer, signature: string): boolean;
}

export class PaymentGatewayError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly code?: string,
  ) {
    super(message);
    this.name = 'PaymentGatewayError';
  }
}
