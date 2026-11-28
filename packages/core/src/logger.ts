import pino, { type DestinationStream, type Logger, type LoggerOptions } from 'pino';
import { redactText } from './redact';

/** Paths that must never appear in logs (CLAUDE.md §3.3). */
export const REDACTED_LOG_PATHS = [
  'password',
  '*.password',
  'passwordHash',
  '*.passwordHash',
  'token',
  '*.token',
  'apiKey',
  '*.apiKey',
  'encryptedApiKey',
  '*.encryptedApiKey',
  'secret',
  '*.secret',
  'mongoUri',
  '*.mongoUri',
  'uri',
  '*.uri',
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
];

export interface CreateLoggerOptions {
  service: string;
  level?: LoggerOptions['level'];
  pretty?: boolean;
  base?: Record<string, unknown>;
  /** Optional destination (used by tests to capture output). */
  destination?: DestinationStream;
}

export type { Logger };

export function createLogger(options: CreateLoggerOptions): Logger {
  const loggerOptions: LoggerOptions = {
    level: options.level ?? 'info',
    base: { service: options.service, ...options.base },
    timestamp: pino.stdTimeFunctions.isoTime,
    redact: { paths: REDACTED_LOG_PATHS, censor: '[REDACTED]' },
    formatters: {
      level: (label) => ({ level: label }),
    },
    hooks: {
      // Strip credentials from any connection string that ends up in a message.
      logMethod(args, method) {
        const sanitized = args.map((arg) => (typeof arg === 'string' ? redactText(arg) : arg));
        method.apply(this, sanitized as Parameters<typeof method>);
      },
    },
    serializers: {
      err: (err: unknown) => {
        const serialized = pino.stdSerializers.err(err as Error);
        if (serialized.message) serialized.message = redactText(serialized.message);
        if (serialized.stack) serialized.stack = redactText(serialized.stack);
        return serialized;
      },
    },
  };

  if (options.destination) return pino(loggerOptions, options.destination);
  if (options.pretty) {
    return pino({
      ...loggerOptions,
      transport: { target: 'pino-pretty', options: { colorize: true, translateTime: 'SYS:HH:MM:ss.l' } },
    });
  }
  return pino(loggerOptions);
}
