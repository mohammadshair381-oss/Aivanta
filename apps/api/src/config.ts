import { DEFAULT_MAX_CHAIN_DEPTH, Keyring } from '@aivanta/core';
import type { ApiEnv } from './env';

const MINUTE = 60_000;

/** Runtime settings derived from the validated env (tests build this directly). */
export interface ApiConfig {
  nodeEnv: 'development' | 'test' | 'production';
  webOrigins: readonly string[];
  trustProxyHops: number;
  exposeDocs: boolean;
  /** Bearer token for /metrics; null = loopback only (P11-02). */
  metricsToken: string | null;
  session: {
    idleTimeoutMs: number;
    maxAgeMs: number;
    /** Minimum time between sliding-expiry refreshes (avoids a write per request). */
    touchIntervalMs: number;
    cookieName: string;
    cookieSecure: boolean;
  };
  password: { memoryCost: number; timeCost: number; parallelism: number };
  rateLimits: { authPer15Min: number; apiPerMinute: number; providerCallsPerMinute: number };
  loginThrottle: { maxFailures: number; windowMs: number; lockoutMs: number };
  /** Encrypts secrets at rest; null when TRIGGERX_MASTER_KEY is not set (development only). */
  keyring: Keyring | null;
  providers: {
    /** Hard timeout for interactive calls such as test connection (P4-06: 30 s). */
    testTimeoutMs: number;
    /** How long a connection's model list stays cached (P4-07: 1 h). */
    modelsCacheTtlMs: number;
    /** Hard timeout for a prompt playground run (P5-07: 60 s). */
    playgroundTimeoutMs: number;
  };
  triggers: {
    /** Base URL for webhook links, e.g. https://api.example.com (no trailing slash). */
    publicApiUrl: string;
    minIntervalSeconds: number;
    webhookMaxBytes: number;
    /** Inbound webhook requests per trigger per minute. */
    webhooksPerMinute: number;
    maxChainDepth: number;
  };
}

export const DEFAULT_TRIGGER_SETTINGS = {
  publicApiUrl: 'http://localhost:4000',
  minIntervalSeconds: 30,
  webhookMaxBytes: 256 * 1024,
  webhooksPerMinute: 60,
  maxChainDepth: DEFAULT_MAX_CHAIN_DEPTH,
};

export const DEFAULT_PROVIDER_SETTINGS = {
  testTimeoutMs: 30_000,
  modelsCacheTtlMs: 60 * MINUTE,
  playgroundTimeoutMs: 60_000,
};

/** OWASP-recommended argon2id baseline: 19 MiB, 2 iterations, 1 lane. */
export const DEFAULT_PASSWORD_PARAMS = { memoryCost: 19_456, timeCost: 2, parallelism: 1 };

export function configFromEnv(env: ApiEnv): ApiConfig {
  const cookieSecure = env.COOKIE_SECURE ?? env.NODE_ENV === 'production';
  return {
    nodeEnv: env.NODE_ENV,
    webOrigins: env.WEB_ORIGINS,
    trustProxyHops: env.TRUST_PROXY_HOPS,
    exposeDocs: env.NODE_ENV === 'development',
    metricsToken: env.METRICS_TOKEN ?? null,
    session: {
      idleTimeoutMs: env.SESSION_IDLE_TIMEOUT_MINUTES * MINUTE,
      maxAgeMs: env.SESSION_MAX_AGE_DAYS * 24 * 60 * MINUTE,
      touchIntervalMs: MINUTE,
      // The __Host- prefix makes browsers reject the cookie unless it is Secure, host-only and Path=/.
      // `tx` (from TriggerX) is kept so a rename does not sign everyone out (docs/REBRAND.md).
      cookieName: cookieSecure ? '__Host-tx_session' : 'tx_session',
      cookieSecure,
    },
    password: DEFAULT_PASSWORD_PARAMS,
    rateLimits: {
      authPer15Min: env.AUTH_RATE_LIMIT_PER_15_MIN,
      apiPerMinute: env.API_RATE_LIMIT_PER_MINUTE,
      providerCallsPerMinute: env.PROVIDER_CALL_RATE_LIMIT_PER_MINUTE,
    },
    loginThrottle: {
      maxFailures: env.LOGIN_MAX_FAILURES,
      windowMs: env.LOGIN_LOCKOUT_MINUTES * MINUTE,
      lockoutMs: env.LOGIN_LOCKOUT_MINUTES * MINUTE,
    },
    keyring: env.TRIGGERX_MASTER_KEY
      ? Keyring.fromStrings(env.TRIGGERX_MASTER_KEY, env.TRIGGERX_MASTER_KEY_PREVIOUS)
      : null,
    providers: DEFAULT_PROVIDER_SETTINGS,
    triggers: {
      publicApiUrl: env.PUBLIC_API_URL.replace(/\/+$/, ''),
      minIntervalSeconds: env.SCHEDULE_MIN_INTERVAL_SECONDS,
      webhookMaxBytes: env.WEBHOOK_MAX_BODY_KB * 1024,
      webhooksPerMinute: env.WEBHOOK_RATE_LIMIT_PER_MINUTE,
      maxChainDepth: DEFAULT_MAX_CHAIN_DEPTH,
    },
  };
}
