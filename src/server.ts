import app from './app';
import env from './config/env';
import { connectDatabase, disconnectDatabase } from './config/database';
import { ensureCatalogSeeded } from './modules/catalog/catalog.service';

async function start(): Promise<void> {
  try {
    await connectDatabase();
    console.log('MongoDB connected');
    await ensureCatalogSeeded();
  } catch (error) {
    if (env.isProduction) {
      console.error(`MongoDB unavailable, refusing to start: ${(error as Error).message}`);
      process.exit(1);
    }
    console.warn(`MongoDB unavailable: ${(error as Error).message}`);
  }

  const server = app.listen(env.port, () => {
    console.log(`API listening on http://localhost:${env.port}/api/v1`);
  });

  function shutdown(): void {
    server.close(async () => {
      await disconnectDatabase();
      process.exit(0);
    });
  }

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

void start();
