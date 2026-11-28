import type { ApiEnv } from './env';

const MINUTE = 60_000;

/** Runtime settings derived from the validated env (tests build this directly). */
export interface ApiConfig {
  nodeEnv: 'development' | 'test' | 'production';
  webOrigins: readonly string[];
  trustProxyHops: number;
  exposeDocs: boolean;
  session: {
    idleTimeoutMs: number;
    maxAgeMs: number;
    /** Minimum time between sliding-expiry refreshes (avoids a write per request). */
    touchIntervalMs: number;
    cookieName: string;
    cookieSecure: boolean;
  };
  password: { memoryCost: number; timeCost: number; parallelism: number };
  rateLimits: { authPer15Min: number; apiPerMinute: number };
  loginThrottle: { maxFailures: number; windowMs: number; lockoutMs: number };
}

/** OWASP-recommended argon2id baseline: 19 MiB, 2 iterations, 1 lane. */
export const DEFAULT_PASSWORD_PARAMS = { memoryCost: 19_456, timeCost: 2, parallelism: 1 };

export function configFromEnv(env: ApiEnv): ApiConfig {
  const cookieSecure = env.COOKIE_SECURE ?? env.NODE_ENV === 'production';
  return {
    nodeEnv: env.NODE_ENV,
    webOrigins: env.WEB_ORIGINS,
    trustProxyHops: env.TRUST_PROXY_HOPS,
    exposeDocs: env.NODE_ENV === 'development',
    session: {
      idleTimeoutMs: env.SESSION_IDLE_TIMEOUT_MINUTES * MINUTE,
      maxAgeMs: env.SESSION_MAX_AGE_DAYS * 24 * 60 * MINUTE,
      touchIntervalMs: MINUTE,
      // The __Host- prefix makes browsers reject the cookie unless it is Secure, host-only and Path=/.
      cookieName: cookieSecure ? '__Host-tx_session' : 'tx_session',
      cookieSecure,
    },
    password: DEFAULT_PASSWORD_PARAMS,
    rateLimits: { authPer15Min: env.AUTH_RATE_LIMIT_PER_15_MIN, apiPerMinute: env.API_RATE_LIMIT_PER_MINUTE },
    loginThrottle: {
      maxFailures: env.LOGIN_MAX_FAILURES,
      windowMs: env.LOGIN_LOCKOUT_MINUTES * MINUTE,
      lockoutMs: env.LOGIN_LOCKOUT_MINUTES * MINUTE,
    },
  };
}
