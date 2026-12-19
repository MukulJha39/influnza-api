import env from '../../config/env';

export interface EmailMessage {
  to: string;
  subject: string;
  /** Plain text; every message also has a link to the website */
  text: string;
}

export interface SmsMessage {
  /** E.164, e.g. +919876543210 */
  to: string;
  text: string;
}

/**
 * Sends order notifications by email and SMS. Real providers (for example
 * Amazon SES or Resend for email, MSG91 for SMS) implement this interface;
 * Indian SMS also needs DLT-registered templates.
 */
export interface MessageSender {
  readonly provider: string;
  /** False when this sender does not deliver the channel at all (nothing is attempted) */
  readonly channels: { email: boolean; sms: boolean };
  sendEmail(message: EmailMessage): Promise<void>;
  sendSms(message: SmsMessage): Promise<void>;
}

/** Development: prints messages in the terminal. Refused in production by env.ts. */
export class ConsoleMessageSender implements MessageSender {
  readonly provider = 'console';
  readonly channels = { email: true, sms: true };

  async sendEmail(message: EmailMessage): Promise<void> {
    if (env.nodeEnv === 'test') return;
    console.log(`[email] to ${message.to}: ${message.subject}\n${message.text.replace(/^/gm, '        ')}`);
  }

  async sendSms(message: SmsMessage): Promise<void> {
    if (env.nodeEnv === 'test') return;
    console.log(`[sms] to ${message.to}: ${message.text}`);
  }
}

/** In-app notifications only. */
export class NoMessageSender implements MessageSender {
  readonly provider = 'none';
  readonly channels = { email: false, sms: false };
  async sendEmail(): Promise<void> {}
  async sendSms(): Promise<void> {}
}

let sender: MessageSender = env.messagingProvider === 'none' ? new NoMessageSender() : new ConsoleMessageSender();

export function getMessageSender(): MessageSender {
  return sender;
}

/** Replace the sender (tests, or a real provider). */
export function setMessageSender(next: MessageSender): void {
  sender = next;
}
