import { Router } from 'express';
import mongoose from 'mongoose';
import { pingRedis } from '../../config/redis';

type ServiceState = 'connected' | 'disconnected';

export interface HealthResponse {
  status: 'healthy' | 'degraded';
  services: { mongo: ServiceState; redis: ServiceState };
  timestamp: string;
}

const router = Router();

router.get('/', async (_req, res) => {
  const services: HealthResponse['services'] = {
    mongo: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected',
    redis: 'disconnected',
  };

  try {
    await pingRedis();
    services.redis = 'connected';
  } catch {
    services.redis = 'disconnected';
  }

  const healthy = services.mongo === 'connected' && services.redis === 'connected';
  const body: HealthResponse = {
    status: healthy ? 'healthy' : 'degraded',
    services,
    timestamp: new Date().toISOString(),
  };
  res.status(healthy ? 200 : 503).json(body);
});

export default router;
