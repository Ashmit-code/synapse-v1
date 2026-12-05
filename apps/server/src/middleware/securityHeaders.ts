import type { NextFunction, Request, Response } from 'express';
import { env } from '../config/env.js';

export interface SecurityHeadersOptions {
  isProduction?: boolean;
}

/**
 * Phase 10: Baseline HTTP security headers for the SYNAPSE API server.
 * Protects against MIME sniffing, clickjacking, referrer leakage,
 * and enforces HSTS when running in production.
 */
export function createSecurityHeadersMiddleware(options: SecurityHeadersOptions = {}) {
  const isProduction = options.isProduction ?? env.nodeEnv === 'production';

  return (_req: Request, res: Response, next: NextFunction): void => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-DNS-Prefetch-Control', 'off');
    res.setHeader('X-Download-Options', 'noopen');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader(
      'Permissions-Policy',
      'camera=(), microphone=(), geolocation=(), interest-cohort=()',
    );
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    );

    if (isProduction) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }

    next();
  };
}
