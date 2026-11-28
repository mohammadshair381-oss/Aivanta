import cors from 'cors';
import express, { type Express } from 'express';
import type { Logger } from 'pino';
import { pinoHttp } from 'pino-http';
import { createErrorHandler, notFoundHandler } from './middleware/error-handler';
import { REQUEST_ID_HEADER, assignRequestId } from './middleware/request-id';
import { type HealthDependencies, healthRouter } from './routes/health';

export interface AppDependencies {
  logger: Logger;
  db: HealthDependencies['db'];
  version: string;
  webOrigins: readonly string[];
  nodeEnv: 'development' | 'test' | 'production';
  startedAt?: number;
  /** Maximum JSON body size (default 1 MB). */
  jsonBodyLimit?: string;
  /** Hook for registering extra routes before the 404/error handlers (used by later phases and tests). */
  configure?: (app: Express) => void;
}

export function createApp(deps: AppDependencies): Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', false);

  app.use(
    pinoHttp({
      logger: deps.logger,
      genReqId: assignRequestId,
      customLogLevel: (_req, res, err) =>
        err || res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info',
      // Health checks are polled frequently; keep them out of info-level logs.
      autoLogging: { ignore: (req) => req.url === '/health' },
      serializers: {
        req: (req: { id: unknown; method: string; url: string }) => ({
          id: req.id,
          method: req.method,
          url: req.url,
        }),
        res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
      },
    }),
  );

  app.use(
    cors({
      origin: [...deps.webOrigins],
      credentials: true,
      exposedHeaders: [REQUEST_ID_HEADER],
    }),
  );
  app.use(express.json({ limit: deps.jsonBodyLimit ?? '1mb' }));

  app.use(healthRouter({ db: deps.db, version: deps.version, startedAt: deps.startedAt ?? Date.now() }));
  deps.configure?.(app);

  app.use(notFoundHandler);
  app.use(createErrorHandler({ exposeInternals: deps.nodeEnv === 'development' }));
  return app;
}
