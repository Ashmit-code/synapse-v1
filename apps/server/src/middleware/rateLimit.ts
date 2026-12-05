import type { NextFunction, Request, Response } from 'express';
import { AppError } from './errorHandler.js';

export interface RateLimitOptions {
  windowMs: number;
  maxRequests: number;
  keyPrefix?: string;
  keyGenerator?: (req: Request) => string;
}

interface RateLimitBucket {
  count: number;
  resetAt: number;
}

export interface RateLimiterMiddleware {
  (req: Request, res: Response, next: NextFunction): void;
  reset: () => void;
  destroy: () => void;
}

function defaultKeyGenerator(req: Request): string {
  const userId = req.auth?.user.id;
  if (userId) {
    return `user:${userId}`;
  }
  return `ip:${req.ip || req.socket.remoteAddress || 'unknown'}`;
}

/**
 * Phase 10: In-memory fixed-window rate limiter with standard X-RateLimit-* and Retry-After headers.
 */
export function createRateLimiter(options: RateLimitOptions): RateLimiterMiddleware {
  const { windowMs, maxRequests, keyPrefix = 'rl', keyGenerator = defaultKeyGenerator } = options;
  const buckets = new Map<string, RateLimitBucket>();

  const cleanupInterval = setInterval(
    () => {
      const now = Date.now();
      for (const [key, bucket] of buckets.entries()) {
        if (bucket.resetAt <= now) {
          buckets.delete(key);
        }
      }
    },
    Math.max(windowMs, 60_000),
  );
  cleanupInterval.unref();

  const middleware = ((req: Request, res: Response, next: NextFunction): void => {
    const now = Date.now();
    const key = `${keyPrefix}:${keyGenerator(req)}`;
    let bucket = buckets.get(key);

    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + windowMs };
      buckets.set(key, bucket);
    }

    bucket.count += 1;
    const remaining = Math.max(0, maxRequests - bucket.count);
    const resetSeconds = Math.ceil((bucket.resetAt - now) / 1000);

    res.setHeader('X-RateLimit-Limit', String(maxRequests));
    res.setHeader('X-RateLimit-Remaining', String(remaining));
    res.setHeader('X-RateLimit-Reset', String(Math.ceil(bucket.resetAt / 1000)));

    if (bucket.count > maxRequests) {
      res.setHeader('Retry-After', String(Math.max(1, resetSeconds)));
      next(
        new AppError(
          429,
          'RATE_LIMITED',
          'Too many requests. Please wait a moment before trying again.',
        ),
      );
      return;
    }

    next();
  }) as RateLimiterMiddleware;

  middleware.reset = () => {
    buckets.clear();
  };

  middleware.destroy = () => {
    clearInterval(cleanupInterval);
    buckets.clear();
  };

  return middleware;
}
