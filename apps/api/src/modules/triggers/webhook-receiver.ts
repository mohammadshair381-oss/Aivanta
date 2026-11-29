// Inbound webhooks (P6-06, P6-09): POST /hooks/<token>. Mounted before the JSON parser so the raw
// body is available for signature checks; no session, no CSRF (callers are other servers).
//   1. size limit (WEBHOOK_MAX_BODY_KB) and a per-trigger rate limit
//   2. token → trigger (matched by SHA-256, so tokens are not stored in clear)
//   3. optional HMAC-SHA256 signature over "<timestamp>.<body>"
//   4. Idempotency-Key header → at most one run per key
//   5. 202 Accepted with the run ID
import { randomUUID } from 'node:crypto';
import { SIGNATURE_HEADER, TIMESTAMP_HEADER, verifyWebhookSignature } from '@triggerx/core';
import { FiringError, fireTrigger, type Repositories } from '@triggerx/db';
import type { WebhookAccepted } from '@triggerx/shared';
import express, { type Request, type RequestHandler, Router } from 'express';
import { type JobQueue, runJob } from '@triggerx/queue';
import type { Logger } from 'pino';
import type { ApiConfig } from '../../config';
import { AppError, ConflictError, NotFoundError, UnauthorizedError, ValidationError } from '../../errors';
import { createRateLimiter } from '../../http/rate-limit';
import { sha256 } from './triggers.service';

const IDEMPOTENCY_HEADER = 'idempotency-key';

class UnsupportedMediaTypeError extends AppError {
  constructor() {
    super(415, 'bad_request', 'Send the payload as application/json or text/plain');
  }
}

/** Parse the raw body: JSON (empty → {}), or plain text as { text }. */
function parsePayload(req: Request): unknown {
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  const type = (req.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  if (raw.length === 0) return {};
  if (type === 'application/json' || type.endsWith('+json')) {
    try {
      return JSON.parse(raw.toString('utf8')) as unknown;
    } catch {
      throw new ValidationError(
        [{ path: 'body', message: 'The body is not valid JSON' }],
        'Invalid JSON payload',
      );
    }
  }
  if (type === 'text/plain') return { text: raw.toString('utf8') };
  throw new UnsupportedMediaTypeError();
}

export function webhookRouter({
  repos,
  config,
  logger,
  now = () => new Date(),
  queue,
}: {
  repos: Repositories;
  config: ApiConfig;
  logger: Logger;
  now?: () => Date;
  queue: JobQueue;
}): Router {
  const router = Router();
  const limiter = createRateLimiter({
    counters: repos.counters,
    name: 'webhook',
    windowMs: 60_000,
    limit: config.triggers.webhooksPerMinute,
    message: 'Too many webhook calls for this trigger. Slow down and retry later.',
    // Per trigger (token), so one noisy sender cannot exhaust another trigger's budget.
    keyGenerator: (req) => sha256(String(req.params.token ?? '')),
  });

  const receive: RequestHandler = async (req, res) => {
    const token = String(req.params.token ?? '');
    const trigger = /^[A-Za-z0-9_-]{20,100}$/.test(token)
      ? await repos.triggers.findByWebhookTokenHash(sha256(token))
      : null;
    if (!trigger?.webhook) throw new NotFoundError('Unknown webhook');
    if (!trigger.enabled) throw new ConflictError('This trigger is disabled');
    const ctx = { workspaceId: trigger.workspaceId.toString() };

    if (trigger.webhook.requireSignature) {
      if (!config.keyring) throw new UnauthorizedError('Signature verification is not available');
      const secret = config.keyring.decrypt(
        trigger.webhook.encryptedSecret,
        `triggers:${ctx.workspaceId}:${trigger._id.toString()}:secret`,
      );
      const check = verifyWebhookSignature({
        secret,
        body: Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0),
        signature: req.get(SIGNATURE_HEADER),
        timestamp: req.get(TIMESTAMP_HEADER),
        now: now(),
      });
      if (!check.ok) throw new UnauthorizedError(`Invalid signature: ${check.message}`);
    }

    const payload = parsePayload(req);
    const key = req.get(IDEMPOTENCY_HEADER)?.trim();
    if (key !== undefined && (key.length === 0 || key.length > 200)) {
      throw new ValidationError([{ path: 'headers.idempotency-key', message: 'Use 1–200 characters' }]);
    }
    try {
      const { run, duplicate } = await fireTrigger(repos, ctx, {
        trigger,
        source: 'webhook',
        idempotencyKey: `webhook:${trigger._id.toString()}:${key ?? randomUUID()}`,
        firedAt: now(),
        payload,
      });
      await queue.enqueue(
        runJob({
          id: run._id.toString(),
          workspaceId: trigger.workspaceId.toString(),
          maxAttempts: run.maxAttempts,
          targetType: run.target.type,
        }),
      );
      logger.info(
        { triggerId: trigger._id.toString(), runId: run._id.toString(), duplicate },
        'webhook accepted',
      );
      const body: WebhookAccepted = { runId: run._id.toString(), status: run.status, duplicate };
      res.status(202).json(body);
    } catch (error) {
      if (error instanceof FiringError) {
        // 422: the request was understood, but its payload cannot fill the target's inputs.
        throw new AppError(
          422,
          'validation_failed',
          error.message,
          error.issues.map((i) => ({
            path: i.variable ? `payload.${i.variable}` : 'payload',
            message: i.message,
          })),
        );
      }
      throw error;
    }
  };

  router.post(
    '/hooks/:token',
    limiter,
    express.raw({ type: () => true, limit: config.triggers.webhookMaxBytes }),
    receive,
  );
  return router;
}
