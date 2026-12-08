import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Keyring, createLocalArtifactStore, findWorkspaceRoot, generateMasterKey } from '@aivanta/core';
import { createLogger } from '@aivanta/core/logger';
import { createRepositories, ensureIndexes } from '@aivanta/db';
import { type TestDatabase, createTestDatabase } from '@aivanta/db/testing';
import { CSRF_HEADER, type MeResponse, apiRoutes } from '@aivanta/shared';
import type { Express } from 'express';
import { type JobQueue, createMongoJobQueue } from '@aivanta/queue';
import type { Db } from 'mongodb';
import type { Logger } from 'pino';
import { createRunEvents } from './modules/triggers/run-events';
import request from 'supertest';
import { type AppDependencies, createApp } from './app';
import { type ApiConfig, DEFAULT_PROVIDER_SETTINGS, DEFAULT_TRIGGER_SETTINGS } from './config';
import { createPasswordHasher } from './modules/auth/passwords';

export const silentLogger = createLogger({ service: 'api-test', level: 'silent' });
export const WEB_ORIGIN = 'http://localhost:5173';
/** A throwaway master key for the whole test run. */
export const TEST_KEYRING = Keyring.fromStrings(generateMasterKey('test'));
export const STRONG_PASSWORD = 'correct horse battery staple';

export function testConfig(overrides: Partial<ApiConfig> = {}): ApiConfig {
  return {
    nodeEnv: 'test',
    webOrigins: [WEB_ORIGIN],
    trustProxyHops: 0,
    exposeDocs: false,
    metricsToken: null,
    session: {
      idleTimeoutMs: 60 * 60_000,
      maxAgeMs: 24 * 60 * 60_000,
      touchIntervalMs: 60_000,
      cookieName: 'tx_session',
      cookieSecure: false,
    },
    // Cheap argon2 parameters keep the suite fast; production uses the OWASP baseline.
    password: { memoryCost: 1024, timeCost: 1, parallelism: 1 },
    rateLimits: { authPer15Min: 1_000, apiPerMinute: 10_000, providerCallsPerMinute: 1_000 },
    loginThrottle: { maxFailures: 5, windowMs: 15 * 60_000, lockoutMs: 15 * 60_000 },
    keyring: TEST_KEYRING,
    providers: DEFAULT_PROVIDER_SETTINGS,
    triggers: DEFAULT_TRIGGER_SETTINGS,
    ...overrides,
  };
}

export interface TestApp {
  app: Express;
  routes: ReturnType<typeof createApp>['routes'];
  repos: ReturnType<typeof createRepositories>;
  db: TestDatabase;
  queue: JobQueue;
}

export async function openTestDatabase(uri: string, label: string): Promise<TestDatabase> {
  const db = await createTestDatabase(uri, label);
  await ensureIndexes(db);
  return db;
}

/** Empty every collection, including those without a Mongoose model (e.g. the queue's jobs). */
export async function clearDatabase(db: TestDatabase): Promise<void> {
  const native = db.connection.db;
  if (!native) return;
  const collections = await native.collections();
  await Promise.all(
    collections.filter((c) => !c.collectionName.startsWith('system.')).map((c) => c.deleteMany({})),
  );
}

/** Test artifacts live under .data/test-artifacts in the project (never the system temp folder). */
export const testArtifactStore = createLocalArtifactStore(
  path.join(
    findWorkspaceRoot(path.dirname(fileURLToPath(import.meta.url))),
    '.data',
    'test-artifacts',
    'api',
  ),
);

export async function buildTestApp(
  db: TestDatabase,
  options: Partial<Omit<AppDependencies, 'config'>> & {
    config?: Partial<ApiConfig>;
    logger?: Logger;
    changeStreams?: boolean;
  } = {},
): Promise<TestApp> {
  const config = testConfig(options.config);
  const repos = createRepositories(db);
  const queue =
    options.queue ?? createMongoJobQueue(db.connection.db as unknown as Db, { changeStreams: false });
  const { app, routes } = createApp({
    logger: options.logger ?? silentLogger,
    db: options.db ?? db,
    queue,
    artifacts: options.artifacts ?? testArtifactStore,
    runEvents:
      options.runEvents ??
      createRunEvents({ db, logger: options.logger ?? silentLogger, changeStreams: options.changeStreams }),
    repos,
    passwords: await createPasswordHasher(config.password),
    config,
    version: '0.0.0-test',
    ...(options.now ? { now: options.now } : {}),
    ...(options.configure ? { configure: options.configure } : {}),
    ...(options.resolveHost ? { resolveHost: options.resolveHost } : {}),
    ...(options.random ? { random: options.random } : {}),
    ...(options.createProviderAdapter ? { createProviderAdapter: options.createProviderAdapter } : {}),
    ...(options.jsonBodyLimit ? { jsonBodyLimit: options.jsonBodyLimit } : {}),
    ...(options.facebook ? { facebook: options.facebook } : {}),
  });
  return { app, routes, repos, db, queue };
}

/** A signed-in browser-like client: keeps cookies and sends Origin + CSRF token on writes. */
export class TestClient {
  readonly agent: ReturnType<typeof request.agent>;
  csrfToken = '';
  me: MeResponse | null = null;
  private cookie = '';

  constructor(app: Express) {
    this.agent = request.agent(app);
  }

  /** The session cookie, for requests made outside supertest (e.g. reading an SSE stream). */
  cookies() {
    return this.cookie;
  }

  private remember(body: unknown, headers: Record<string, unknown> = {}) {
    const setCookie = headers['set-cookie'] as string[] | undefined;
    if (setCookie?.length) this.cookie = setCookie.map((c) => c.split(';')[0]).join('; ');
    const me = body as MeResponse;
    if (me?.csrfToken) {
      this.csrfToken = me.csrfToken;
      this.me = me;
    }
  }

  async register(input: { name: string; email: string; password?: string }) {
    const res = await this.agent
      .post(apiRoutes.auth.register)
      .set('origin', WEB_ORIGIN)
      .send({ password: STRONG_PASSWORD, ...input });
    this.remember(res.body, res.headers);
    return res;
  }

  async login(email: string, password = STRONG_PASSWORD) {
    const res = await this.agent
      .post(apiRoutes.auth.login)
      .set('origin', WEB_ORIGIN)
      .send({ email, password });
    this.remember(res.body, res.headers);
    return res;
  }

  get(path: string) {
    return this.agent.get(path).set('origin', WEB_ORIGIN);
  }

  write(method: 'post' | 'patch' | 'put' | 'delete', path: string, body?: object) {
    const req = this.agent[method](path).set('origin', WEB_ORIGIN).set(CSRF_HEADER, this.csrfToken);
    return body === undefined ? req : req.send(body);
  }
}

/** Register the first account (workspace admin) and return a signed-in client. */
export async function bootstrapAdmin(app: Express, email = 'admin@example.com'): Promise<TestClient> {
  const client = new TestClient(app);
  const res = await client.register({ name: 'Ada Admin', email });
  if (res.status !== 201) throw new Error(`bootstrap failed: ${res.status} ${JSON.stringify(res.body)}`);
  return client;
}

/** Create a member as admin and return a signed-in client for them. */
export async function addMember(
  app: Express,
  admin: TestClient,
  role: 'admin' | 'editor' | 'viewer',
  email = `${role}-${Math.random().toString(36).slice(2, 8)}@example.com`,
): Promise<TestClient> {
  const created = await admin.write('post', apiRoutes.users, {
    name: `${role} user`,
    email,
    role,
    password: STRONG_PASSWORD,
  });
  if (created.status !== 201)
    throw new Error(`create member failed: ${created.status} ${JSON.stringify(created.body)}`);
  const client = new TestClient(app);
  const login = await client.login(email);
  if (login.status !== 200) throw new Error(`member login failed: ${login.status}`);
  return client;
}
