// Per-IP rate limits backed by MongoDB, so limits hold across every API instance (P3-08).
import type { CounterRepository } from '@triggerx/db';
import type { Request, RequestHandler } from 'express';
import { type Options, type Store, rateLimit } from 'express-rate-limit';
import { RateLimitedError } from '../errors';
import { sha256 } from './tokens';

export class MongoRateLimitStore implements Store {
  private windowMs = 60_000;
  readonly localKeys = false;

  constructor(
    private readonly counters: CounterRepository,
    readonly prefix: string,
  ) {}

  init(options: Options): void {
    this.windowMs = options.windowMs;
  }

  private key(key: string) {
    return `rl:${this.prefix}:${sha256(key)}`;
  }

  async increment(key: string) {
    const state = await this.counters.hit(this.key(key), this.windowMs);
    return { totalHits: state.count, resetTime: state.resetAt };
  }

  async decrement(key: string) {
    await this.counters.decrement(this.key(key));
  }

  async resetKey(key: string) {
    await this.counters.reset(this.key(key));
  }
}

export function createRateLimiter(options: {
  counters: CounterRepository;
  name: string;
  windowMs: number;
  limit: number;
  message: string;
  /** Limit by something other than the client IP (e.g. a webhook token). */
  keyGenerator?: (req: Request) => string;
}): RequestHandler {
  return rateLimit({
    ...(options.keyGenerator ? { keyGenerator: options.keyGenerator } : {}),
    windowMs: options.windowMs,
    limit: options.limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    store: new MongoRateLimitStore(options.counters, options.name),
    handler: (_req, _res, next) => next(new RateLimitedError(options.message)),
  });
}
