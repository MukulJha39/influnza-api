import fs from 'node:fs';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import type { Response } from 'supertest';

let mongod: MongoMemoryServer | undefined;

/** Common Windows install path, used when MONGOMS_SYSTEM_BINARY is not set. */
const WINDOWS_MONGOD = 'C:\\Program Files\\MongoDB\\Server\\8.0\\bin\\mongod.exe';

/**
 * Starts an in-memory MongoDB for a test file. Set MONGOMS_SYSTEM_BINARY to
 * reuse a locally installed mongod; otherwise mongodb-memory-server downloads one.
 */
export async function startTestDatabase(): Promise<void> {
  const systemBinary =
    process.env.MONGOMS_SYSTEM_BINARY || (fs.existsSync(WINDOWS_MONGOD) ? WINDOWS_MONGOD : undefined);
  mongod = await MongoMemoryServer.create(systemBinary ? { binary: { systemBinary } } : {});
  await mongoose.connect(mongod.getUri());
  await mongoose.connection.syncIndexes();
}

export async function stopTestDatabase(): Promise<void> {
  await mongoose.disconnect();
  await mongod?.stop();
}

export async function clearDatabase(): Promise<void> {
  const collections = await mongoose.connection.db!.collections();
  await Promise.all(collections.map((c) => c.deleteMany({})));
}

/** Extracts "name=value" for a Set-Cookie header, for replaying on the next request. */
export function getCookie(res: Response, name: string): string | undefined {
  const raw = res.headers['set-cookie'] as unknown as string[] | undefined;
  const match = raw?.find((c) => c.startsWith(`${name}=`));
  return match?.split(';')[0];
}

export function getSetCookieHeader(res: Response, name: string): string | undefined {
  const raw = res.headers['set-cookie'] as unknown as string[] | undefined;
  return raw?.find((c) => c.startsWith(`${name}=`));
}
