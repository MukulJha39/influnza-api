import IORedis from 'ioredis';
import env from './env';

let redis: IORedis | undefined;

export function getRedis(): IORedis {
  if (!redis) {
    redis = new IORedis(env.redisUrl, {
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      lazyConnect: true,
      retryStrategy: () => null,
    });
    redis.on('error', () => {});
  }
  return redis;
}

export async function pingRedis(): Promise<string> {
  const client = getRedis();
  if (client.status === 'wait' || client.status === 'end') {
    await client.connect();
  }
  return client.ping();
}

export async function disconnectRedis(): Promise<void> {
  if (!redis) return;
  redis.disconnect();
  redis = undefined;
}
