import env from '../../config/env';
import { MetaInstagramClient } from './metaInstagramClient';
import { MockInstagramClient } from './mockInstagramClient';
import type { InstagramClient } from './types';

export * from './types';
export { parseSignedRequest, buildSignedRequest } from './signedRequest';

let client: InstagramClient = env.instagramProvider === 'meta' ? new MetaInstagramClient() : new MockInstagramClient();

export function getInstagramClient(): InstagramClient {
  return client;
}

/** Replace the client (tests). */
export function setInstagramClient(next: InstagramClient): void {
  client = next;
}
