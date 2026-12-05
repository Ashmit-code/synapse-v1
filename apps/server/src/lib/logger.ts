import { env } from '../config/env.js';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVEL_PRIORITY: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

export interface LogContext {
  requestId?: string;
  [key: string]: unknown;
}

const SENSITIVE_KEY_RE =
  /^(?:.*(?:password|passwd|secret|token|cookie|authorization|apikey|api_key|credential|csrf|session_?id|raw_?token|database_?url).*)$/i;

const POSTGRES_URL_SECRET_RE = /(postgres(?:ql)?:\/\/[^:\s]+:)([^@\s]+)(@)/gi;
const BEARER_OR_BASIC_RE = /\b(Bearer|Basic)\s+[A-Za-z0-9\-._~+/]+=*/gi;

export function redactSensitiveString(value: string): string {
  return value
    .replace(POSTGRES_URL_SECRET_RE, '$1[REDACTED]$3')
    .replace(BEARER_OR_BASIC_RE, '$1 [REDACTED]');
}

export function redactLogValue(value: unknown, seen = new WeakSet<object>()): unknown {
  if (value === null || value === undefined) {
    return value;
  }
  if (typeof value === 'string') {
    return redactSensitiveString(value);
  }
  if (typeof value !== 'object') {
    return value;
  }

  if (seen.has(value)) {
    return '[Circular]';
  }
  seen.add(value);

  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactSensitiveString(value.message),
      ...(value.stack ? { stack: redactSensitiveString(value.stack) } : {}),
    };
  }

  if (Array.isArray(value)) {
    return value.map((item) => redactLogValue(item, seen));
  }

  const output: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (SENSITIVE_KEY_RE.test(key)) {
      output[key] = '[REDACTED]';
    } else {
      output[key] = redactLogValue(entry, seen);
    }
  }
  return output;
}

function shouldLog(level: LogLevel): boolean {
  return LEVEL_PRIORITY[level] >= LEVEL_PRIORITY[env.logLevel];
}

function formatMessage(level: LogLevel, message: string, context?: LogContext): string {
  const timestamp = new Date().toISOString();
  const safeMessage = redactSensitiveString(message);
  const safeContext = context ? (redactLogValue(context) as LogContext) : undefined;

  if (env.nodeEnv === 'production') {
    return JSON.stringify({
      timestamp,
      level,
      message: safeMessage,
      ...safeContext,
    });
  }

  const ctxString =
    safeContext && Object.keys(safeContext).length > 0 ? ` ${JSON.stringify(safeContext)}` : '';
  return `[${timestamp}] ${level.toUpperCase().padEnd(5)} ${safeMessage}${ctxString}`;
}

export const logger = {
  debug(message: string, context?: LogContext): void {
    if (shouldLog('debug')) {
      console.debug(formatMessage('debug', message, context));
    }
  },
  info(message: string, context?: LogContext): void {
    if (shouldLog('info')) {
      console.info(formatMessage('info', message, context));
    }
  },
  warn(message: string, context?: LogContext): void {
    if (shouldLog('warn')) {
      console.warn(formatMessage('warn', message, context));
    }
  },
  error(message: string, context?: LogContext): void {
    if (shouldLog('error')) {
      console.error(formatMessage('error', message, context));
    }
  },
};
