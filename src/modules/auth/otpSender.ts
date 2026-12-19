import env from '../../config/env';
import type { OtpChannel, OtpPurpose } from './otp.model';

export interface OtpMessage {
  channel: OtpChannel;
  destination: string;
  code: string;
  purpose: OtpPurpose;
  expiresInSeconds: number;
}

export interface OtpSender {
  send(message: OtpMessage): Promise<void>;
}

/**
 * Development sender: prints the code to the API console.
 * env.ts refuses OTP_PROVIDER=console in production.
 */
class ConsoleOtpSender implements OtpSender {
  async send(message: OtpMessage): Promise<void> {
    if (env.nodeEnv === 'test') return;
    console.log(
      `[otp] ${message.purpose} code for ${message.destination} via ${message.channel}: ${message.code} (valid ${Math.round(message.expiresInSeconds / 60)} min)`,
    );
  }
}

let sender: OtpSender = new ConsoleOtpSender();

export function getOtpSender(): OtpSender {
  return sender;
}

/** Swap the provider (SMS/email gateway once selected, or a stub in tests). */
export function setOtpSender(next: OtpSender): void {
  sender = next;
}
