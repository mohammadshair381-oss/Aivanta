import { z } from 'zod';

/** Connection settings. Callers build this from their own validated env (packages never read env). */
export const dbConfigSchema = z.object({
  uri: z.string().min(1),
  dbName: z.string().min(1),
  appName: z.string().min(1).default('aivanta'),
  maxPoolSize: z.number().int().positive().default(20),
  minPoolSize: z.number().int().nonnegative().default(0),
  serverSelectionTimeoutMS: z.number().int().positive().default(10_000),
  connectTimeoutMS: z.number().int().positive().default(10_000),
  socketTimeoutMS: z.number().int().positive().default(45_000),
  /** Total connection attempts at startup (1 = no retry). */
  connectRetries: z.number().int().min(1).default(5),
  /** Base delay between startup attempts; doubles each attempt, capped at 30 s. */
  connectRetryDelayMs: z.number().int().nonnegative().default(2_000),
  /**
   * DNS servers for the SRV and TXT lookups of a mongodb+srv:// URI (MONGODB_DNS_SERVERS).
   * Empty: the system's DNS servers, as before. See dns.ts for the scope of this setting.
   */
  dnsServers: z.array(z.string().min(1)).default([]),
  /** Build indexes automatically when models initialise. Off outside tests — use `db:indexes`. */
  autoIndex: z.boolean().default(false),
});

export type DbConfigInput = z.input<typeof dbConfigSchema>;
export type DbConfig = z.output<typeof dbConfigSchema>;
