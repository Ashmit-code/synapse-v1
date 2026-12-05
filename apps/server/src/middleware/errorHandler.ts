import type { NextFunction, Request, Response } from 'express';
import type { ApiErrorResponse } from '@synapse/shared';
import { logger } from '../lib/logger.js';

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function notFoundHandler(req: Request, _res: Response, next: NextFunction): void {
  next(new AppError(404, 'NOT_FOUND', `Route not found: ${req.method} ${req.originalUrl}`));
}

export function errorHandler(
  err: unknown,
  req: Request,
  res: Response<ApiErrorResponse>,
  _next: NextFunction,
): void {
  const requestId = req.requestId;

  if (err instanceof AppError) {
    logger.warn('Handled application error', {
      requestId,
      code: err.code,
      statusCode: err.statusCode,
      message: err.message,
    });
    res.status(err.statusCode).json({
      error: {
        code: err.code,
        message: err.message,
        requestId,
      },
    });
    return;
  }

  if (err instanceof SyntaxError && 'status' in err && err.status === 400) {
    logger.warn('Malformed JSON request body', {
      requestId,
      message: err.message,
    });
    res.status(400).json({
      error: {
        code: 'BAD_REQUEST',
        message: 'Invalid JSON request body.',
        requestId,
      },
    });
    return;
  }

  const message = err instanceof Error ? err.message : 'An unexpected internal error occurred';
  logger.error('Unhandled server error', {
    requestId,
    message,
    stack: err instanceof Error ? err.stack : undefined,
  });

  res.status(500).json({
    error: {
      code: 'INTERNAL_SERVER_ERROR',
      message: 'An unexpected internal error occurred.',
      requestId,
    },
  });
}
