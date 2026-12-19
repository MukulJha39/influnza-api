import IORedis from 'ioredis';
import env from '../config/env';

/**
 * BullMQ needs its own Redis connections (not the health-check client):
 * - workers require maxRetriesPerRequest: null and must reconnect forever;
 * - producers in the API should fail fast when Redis is down so requests
 *   can fall back to doing the work inline.
 */
export function createWorkerConnection(): IORedis {
  return new IORedis(env.redisUrl, { maxRetriesPerRequest: null });
}

export function createProducerConnection(): IORedis {
  const connection = new IORedis(env.redisUrl, {
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    retryStrategy: (times) => Math.min(times * 1000, 10_000),
  });
  connection.on('error', () => {});
  return connection;
}

/** Rejects if the promise has not settled within ms. */
export function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out after ${ms}ms`)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}
