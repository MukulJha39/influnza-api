import type { NextFunction, Request, Response } from 'express';
import { AppError } from '../utils/AppError';

interface HttpError extends Error {
  status?: number;
  statusCode?: number;
  code?: string | number;
  type?: string;
}

export function notFound(req: Request, res: Response): void {
  res.status(404).json({
    error: {
      code: 'NOT_FOUND',
      message: `Route ${req.method} ${req.originalUrl} was not found`,
    },
  });
}

export function errorHandler(
  error: HttpError,
  _req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (res.headersSent) {
    next(error);
    return;
  }

  if (error instanceof AppError) {
    res.status(error.status).json({
      error: { code: error.code, message: error.message, details: error.details },
    });
    return;
  }

  // Malformed JSON bodies from express.json()
  if (error.type === 'entity.parse.failed') {
    res.status(400).json({ error: { code: 'INVALID_JSON', message: 'Request body is not valid JSON' } });
    return;
  }

  // Mongo duplicate key that escaped service-level handling
  if (error.code === 11000) {
    res.status(409).json({ error: { code: 'CONFLICT', message: 'A record with these details already exists' } });
    return;
  }

  const status = error.status || error.statusCode || 500;
  if (status >= 500) console.error(error);

  res.status(status).json({
    error: {
      code: status >= 500 ? 'INTERNAL_ERROR' : String(error.code || 'REQUEST_ERROR'),
      message: status >= 500 ? 'An unexpected error occurred' : error.message,
    },
  });
}
