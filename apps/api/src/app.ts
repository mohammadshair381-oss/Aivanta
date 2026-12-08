import type { ArtifactStore, FacebookPageClient, ResolveHost } from '@aivanta/core';
import { type Database, type DatabaseReadiness, type Repositories, createReadinessCheck } from '@aivanta/db';
import type { ProviderAdapter, ProviderConfig } from '@aivanta/providers';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type Express, Router } from 'express';
import helmet from 'helmet';
import type { JobQueue } from '@aivanta/queue';
import type { Logger } from 'pino';
import { pinoHttp } from 'pino-http';
import swaggerUi from 'swagger-ui-express';
import type { ApiConfig } from './config';
import { apiTokenAuth } from './http/api-token-auth';
import { createCsrfGuard } from './http/csrf';
import { createApiMetrics, metricsRouter } from './http/metrics';
import { buildOpenApiDocument } from './http/openapi';
import { createRateLimiter } from './http/rate-limit';
import { type AnyRoute, mountRoutes } from './http/route';
import { createErrorHandler, notFoundHandler } from './middleware/error-handler';
import { REQUEST_ID_HEADER, assignRequestId } from './middleware/request-id';
import { accountRoutes } from './modules/account/account.routes';
import { createAccountService } from './modules/account/account.service';
import { createAuditLog } from './modules/audit';
import { agentTasksRoutes } from './modules/agents/agent-tasks.routes';
import { createAgentTasksService } from './modules/agents/agent-tasks.service';
import { createTaskPlannerService } from './modules/tasks/planner.service';
import { tasksRoutes } from './modules/tasks/tasks.routes';
import { createTasksService } from './modules/tasks/tasks.service';
import { browserRoutes } from './modules/browser/browser.routes';
import { createBrowserTasksService } from './modules/browser/browser-tasks.service';
import { createVaultService } from './modules/browser/vault.service';
import { createAlertsService } from './modules/monitoring/alerts.service';
import { createAuditLogService } from './modules/monitoring/audit-log.service';
import { monitoringRoutes } from './modules/monitoring/monitoring.routes';
import { createMonitoringService } from './modules/monitoring/monitoring.service';
import { workflowsRoutes } from './modules/workflows/workflows.routes';
import { createWorkflowsService } from './modules/workflows/workflows.service';
import { authRoutes } from './modules/auth/auth.routes';
import { createAuthService } from './modules/auth/auth.service';
import type { PasswordHasher } from './modules/auth/passwords';
import { createSecuritySettingsCache } from './modules/auth/security-settings-cache';
import { createSessionService } from './modules/auth/sessions';
import { createPlaygroundService } from './modules/prompts/playground.service';
import { promptsRoutes } from './modules/prompts/prompts.routes';
import { createPromptsService } from './modules/prompts/prompts.service';
import { createPromptTransferService } from './modules/prompts/transfer.service';
import { createPricingService } from './modules/providers/pricing.service';
import type { RunEvents } from './modules/triggers/run-events';
import { createRunsService } from './modules/triggers/runs.service';
import { triggersRoutes } from './modules/triggers/triggers.routes';
import { createTriggersService } from './modules/triggers/triggers.service';
import { automationsRoutes } from './modules/automations/automations.routes';
import { createAutomationsService } from './modules/automations/automations.service';
import { createPublishingAccountsService } from './modules/automations/publishing-accounts.service';
import { webhookRouter } from './modules/triggers/webhook-receiver';
import { providersRoutes } from './modules/providers/providers.routes';
import { createProvidersService } from './modules/providers/providers.service';
import { usersRoutes } from './modules/users/users.routes';
import { createUsersService } from './modules/users/users.service';
import { healthRouter } from './routes/health';

export interface AppDependencies {
  logger: Logger;
  db: Pick<Database, 'isConnected' | 'ping'>;
  repos: Repositories;
  passwords: PasswordHasher;
  config: ApiConfig;
  version: string;
  startedAt?: number;
  now?: () => Date;
  /** Maximum JSON body size (default 1 MB). */
  jsonBodyLimit?: string;
  /** DNS resolution used by the outbound URL guard (tests inject a fake). */
  resolveHost?: ResolveHost;
  /** Random source for schedule jitter (tests inject a fixed one). */
  random?: () => number;
  /** Provider adapter factory (tests may inject one). */
  createProviderAdapter?: (config: ProviderConfig) => ProviderAdapter;
  /** The Graph API client for publishing-account checks (tests inject one). */
  facebook?: FacebookPageClient;
  /** The job queue runs are enqueued on (Phase 8). */
  queue: JobQueue;
  /** Live run updates for server-sent events (Phase 8). */
  runEvents: RunEvents;
  /** Where browser runs keep screenshots and HTML snapshots (Phase 9); served only through the API. */
  artifacts: ArtifactStore;
  /** Readiness checks for /ready (default: built from `db`). */
  readiness?: () => Promise<DatabaseReadiness>;
  /** Hook for registering extra routes before the 404/error handlers (tests). */
  configure?: (app: Express) => void;
}

export interface App {
  app: Express;
  /** Every API route, for OpenAPI and the authorization-matrix test. */
  routes: readonly AnyRoute[];
}

const MINUTE = 60_000;

export function createApp(deps: AppDependencies): App {
  const { config, repos } = deps;
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxyHops);
  const metrics = createApiMetrics(deps.queue, deps.startedAt);
  app.use(metrics.middleware);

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

  // Every route of this app, built from the module registries.
  const audit = createAuditLog(repos);
  const securitySettings = createSecuritySettingsCache(repos);
  const sessions = createSessionService({ repos, config, now: deps.now, securitySettings });
  const authService = createAuthService({
    repos,
    config,
    sessions,
    passwords: deps.passwords,
    audit,
    now: deps.now,
  });
  const usersService = createUsersService({ repos, passwords: deps.passwords, audit });
  const providersService = createProvidersService({
    repos,
    config,
    audit,
    now: deps.now,
    resolveHost: deps.resolveHost,
    createAdapter: deps.createProviderAdapter,
  });
  const pricingService = createPricingService({ repos, audit, now: deps.now });
  const promptsService = createPromptsService({ repos, audit });
  const playgroundService = createPlaygroundService({
    repos,
    config,
    prompts: promptsService,
    providers: providersService,
    pricing: pricingService,
  });
  const transferService = createPromptTransferService({
    repos,
    audit,
    prompts: promptsService,
    now: deps.now,
  });
  const triggersService = createTriggersService({
    repos,
    config,
    audit,
    now: deps.now,
    resolveHost: deps.resolveHost,
    random: deps.random,
    queue: deps.queue,
  });
  const runsService = createRunsService({ repos, queue: deps.queue, audit, now: deps.now });
  const browserTasksService = createBrowserTasksService({
    repos,
    queue: deps.queue,
    audit,
    resolveHost: deps.resolveHost,
  });
  const vaultService = createVaultService({ repos, audit, keyring: config.keyring, store: deps.artifacts });
  const taskPlanner = createTaskPlannerService({
    repos,
    config,
    audit,
    providers: providersService,
    pricing: pricingService,
    now: deps.now,
    resolveHost: deps.resolveHost,
  });
  const routes: AnyRoute[] = [
    ...authRoutes(authService),
    ...accountRoutes(
      createAccountService({
        repos,
        config,
        audit,
        passwords: deps.passwords,
        now: deps.now,
        securitySettings,
      }),
    ),
    ...usersRoutes(usersService),
    ...providersRoutes(providersService, pricingService),
    ...promptsRoutes(promptsService, playgroundService, transferService),
    ...triggersRoutes(triggersService, runsService, deps.runEvents),
    ...browserRoutes(browserTasksService, vaultService),
    ...agentTasksRoutes(createAgentTasksService({ repos, queue: deps.queue, audit })),
    ...tasksRoutes(
      taskPlanner,
      createTasksService({ repos, audit, triggers: triggersService, planner: taskPlanner, now: deps.now }),
      { repos, audit },
    ),
    ...workflowsRoutes(createWorkflowsService({ repos, queue: deps.queue, audit })),
    ...automationsRoutes(
      createAutomationsService({
        repos,
        config,
        audit,
        triggers: triggersService,
        queue: deps.queue,
        now: deps.now,
      }),
      createPublishingAccountsService({
        repos,
        config,
        audit,
        now: deps.now,
        resolveHost: deps.resolveHost,
        facebook: deps.facebook,
      }),
    ),
    ...monitoringRoutes(
      createMonitoringService({
        repos,
        queue: deps.queue,
        runs: runsService,
        triggers: triggersService,
        now: deps.now,
      }),
      createAlertsService({ repos, queue: deps.queue, audit, resolveHost: deps.resolveHost, now: deps.now }),
      createAuditLogService({ repos }),
    ),
  ];

  // Interactive API docs (development only) are mounted before helmet's strict CSP.
  if (config.exposeDocs) {
    const document = buildOpenApiDocument(routes, deps.version);
    app.get('/openapi.json', (_req, res) => {
      res.json(document);
    });
    app.use('/docs', swaggerUi.serve, swaggerUi.setup(document));
  }

  app.use(
    helmet({
      // The API only serves JSON; lock it down completely.
      contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
      crossOriginResourcePolicy: { policy: 'same-site' },
    }),
  );
  app.use(
    cors({
      origin: [...config.webOrigins],
      credentials: true,
      exposedHeaders: [REQUEST_ID_HEADER],
    }),
  );
  // Inbound webhooks read their raw body (for signatures), so they are mounted before the JSON parser.
  app.use(webhookRouter({ repos, config, logger: deps.logger, now: deps.now, queue: deps.queue }));
  app.use(cookieParser());
  app.use(express.json({ limit: deps.jsonBodyLimit ?? '1mb' }));

  app.use(
    healthRouter({
      db: deps.db,
      version: deps.version,
      startedAt: deps.startedAt ?? Date.now(),
      readiness: deps.readiness ?? createReadinessCheck(deps.db),
    }),
  );
  app.use(metricsRouter(metrics, { token: config.metricsToken, behindProxy: config.trustProxyHops > 0 }));

  const apiRouter = Router();
  apiRouter.use(
    '/api',
    createRateLimiter({
      counters: repos.counters,
      name: 'api',
      windowMs: MINUTE,
      limit: config.rateLimits.apiPerMinute,
      message: 'Too many requests. Slow down and try again shortly.',
    }),
    apiTokenAuth(repos, deps.now),
    sessions.middleware(),
  );
  mountRoutes(apiRouter, routes, {
    csrf: createCsrfGuard(config.webOrigins),
    rateLimiters: {
      auth: createRateLimiter({
        counters: repos.counters,
        name: 'auth',
        windowMs: 15 * MINUTE,
        limit: config.rateLimits.authPer15Min,
        message: 'Too many attempts from this network. Try again in a few minutes.',
      }),
      providerCalls: createRateLimiter({
        counters: repos.counters,
        name: 'provider',
        windowMs: MINUTE,
        limit: config.rateLimits.providerCallsPerMinute,
        message: 'Too many provider calls. Wait a minute and try again.',
      }),
    },
  });
  app.use(apiRouter);
  deps.configure?.(app);

  app.use(notFoundHandler);
  app.use(createErrorHandler({ exposeInternals: config.nodeEnv === 'development' }));
  return { app, routes };
}
