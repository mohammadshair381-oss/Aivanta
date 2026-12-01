import { describeMongoHost, redactText } from '@aivanta/core';
import mongoose, { type Connection, type ConnectOptions, type Mongoose } from 'mongoose';
import { type DbConfig, type DbConfigInput, dbConfigSchema } from './config';
import { applyMongoDnsServers } from './dns';
import { type DbLogger, silentLogger } from './logger';
import { type Models, registerModels } from './models';

/** Raised when the database cannot be reached. The message never contains credentials. */
export class DatabaseConnectionError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'DatabaseConnectionError';
  }
}

export interface PingResult {
  latencyMs: number;
}

export interface ServerInfo {
  version: string | null;
}

export interface Database {
  /** Isolated Mongoose instance (settings never leak into the global `mongoose` singleton). */
  readonly mongoose: Mongoose;
  readonly connection: Connection;
  readonly models: Models;
  readonly config: DbConfig;
  /** Host list without credentials, safe to log. */
  readonly host: string;
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  ping(): Promise<PingResult>;
  serverInfo(): Promise<ServerInfo>;
  isConnected(): boolean;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Create the per-process database handle. Call `connect()` once at startup and
 * `disconnect()` during graceful shutdown. Never create one per request.
 */
export function createDatabase(input: DbConfigInput, logger: DbLogger = silentLogger): Database {
  const config = dbConfigSchema.parse(input);
  const host = describeMongoHost(config.uri);
  const redact = (text: string) => redactText(text, [config.uri]);

  const instance = new mongoose.Mongoose();
  instance.set('strictQuery', true);
  instance.set('sanitizeFilter', true);
  instance.set('runValidators', true);
  instance.set('autoIndex', config.autoIndex);
  instance.set('autoCreate', false);
  instance.set('bufferCommands', false);
  instance.set('translateAliases', true);

  const connection = instance.createConnection();
  const models = registerModels(connection);

  let closing = false;
  let established = false;
  connection.on('connected', () => {
    established = true;
    logger.info({ host, dbName: config.dbName }, 'database connected');
  });
  connection.on('reconnected', () => logger.info({ host }, 'database reconnected'));
  connection.on('disconnected', () => {
    // Failed startup attempts are already reported by connect(); only warn about lost live connections.
    if (established && !closing) logger.warn({ host }, 'database disconnected');
  });
  connection.on('error', (err: unknown) =>
    logger.error({ host, error: redact(err instanceof Error ? err.message : String(err)) }, 'database error'),
  );

  const options: ConnectOptions = {
    dbName: config.dbName,
    appName: config.appName,
    maxPoolSize: config.maxPoolSize,
    minPoolSize: config.minPoolSize,
    serverSelectionTimeoutMS: config.serverSelectionTimeoutMS,
    connectTimeoutMS: config.connectTimeoutMS,
    socketTimeoutMS: config.socketTimeoutMS,
    retryWrites: true,
    retryReads: true,
  };

  const requireDb = () => {
    const db = connection.db;
    if (!db || connection.readyState !== 1) throw new DatabaseConnectionError('Database is not connected');
    return db;
  };

  return {
    mongoose: instance,
    connection,
    models,
    config,
    host,

    async connect() {
      closing = false;
      // Before the driver resolves a mongodb+srv:// URI (it does so inside openUri).
      const dnsChange = applyMongoDnsServers(config.uri, config.dnsServers);
      if (dnsChange === 'applied') {
        logger.info(
          { host, dnsServers: config.dnsServers },
          'MongoDB SRV lookups use the configured DNS servers',
        );
      } else if (dnsChange === 'ignored-not-srv') {
        logger.warn(
          { host },
          'MONGODB_DNS_SERVERS is ignored: the connection string does not use mongodb+srv://',
        );
      }
      let lastError: unknown;
      for (let attempt = 1; attempt <= config.connectRetries; attempt += 1) {
        try {
          await connection.openUri(config.uri, options);
          return;
        } catch (err) {
          lastError = err;
          const message = redact(err instanceof Error ? err.message : String(err));
          const final = attempt === config.connectRetries;
          logger.warn(
            { host, attempt, maxAttempts: config.connectRetries, error: message },
            final ? 'database connection failed' : 'database connection attempt failed; retrying',
          );
          await connection.close(true).catch(() => undefined);
          if (!final) {
            await sleep(Math.min(config.connectRetryDelayMs * 2 ** (attempt - 1), 30_000));
          }
        }
      }
      const reason = redact(lastError instanceof Error ? lastError.message : String(lastError));
      throw new DatabaseConnectionError(
        `Could not connect to MongoDB at ${host} after ${config.connectRetries} attempt(s): ${reason}`,
      );
    },

    async disconnect() {
      closing = true;
      established = false;
      if (connection.readyState === 0) return;
      await connection.close();
      logger.info({ host }, 'database connection closed');
    },

    async ping() {
      const db = requireDb();
      const started = performance.now();
      await db.command({ ping: 1 });
      return { latencyMs: Math.round((performance.now() - started) * 100) / 100 };
    },

    async serverInfo() {
      const db = requireDb();
      try {
        const info = await db.admin().command({ buildInfo: 1 });
        return { version: typeof info.version === 'string' ? info.version : null };
      } catch {
        return { version: null };
      }
    },

    isConnected() {
      return connection.readyState === 1;
    },
  };
}
