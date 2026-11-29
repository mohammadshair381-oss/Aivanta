// Live run updates (P8-11). One change stream on `runs` serves every subscriber; when change
// streams are unavailable (or the stream fails) each subscriber falls back to polling its
// workspace for recently updated runs. Events only say "this run changed"; clients re-read.
import type { Database } from '@triggerx/db';
import type { RunEvent } from '@triggerx/shared';
import type { Response } from 'express';
import type { Logger } from 'pino';

interface Subscriber {
  workspaceId: string;
  runId: string | null;
  send: (event: RunEvent) => void;
}

export interface RunEvents {
  /** Stream events to an SSE response until the client disconnects. */
  stream(res: Response, filter: { workspaceId: string; runId?: string }): void;
  close(): Promise<void>;
}

export function createRunEvents(deps: {
  db: Database;
  logger: Logger;
  pollMs?: number;
  heartbeatMs?: number;
  changeStreams?: boolean;
  now?: () => Date;
}): RunEvents {
  const subscribers = new Set<Subscriber>();
  const pollMs = deps.pollMs ?? 2_000;
  const heartbeatMs = deps.heartbeatMs ?? 15_000;
  const now = deps.now ?? (() => new Date());
  const log = deps.logger.child({ component: 'run-events' });
  let watching = false;
  let stream: ReturnType<Database['models']['Run']['watch']> | null = null;
  let poller: NodeJS.Timeout | null = null;
  let since = now();

  function publish(workspaceId: string, event: RunEvent) {
    for (const sub of subscribers) {
      if (sub.workspaceId === workspaceId && (!sub.runId || sub.runId === event.id)) sub.send(event);
    }
  }

  /** Fallback: every subscribed workspace is polled for runs updated since the last poll. */
  function startPolling() {
    if (poller) return;
    poller = setInterval(() => {
      const until = now();
      const workspaces = new Set([...subscribers].map((s) => s.workspaceId));
      for (const workspaceId of workspaces) {
        void deps.db.models.Run.find({
          workspaceId,
          updatedAt: deps.db.mongoose.trusted({ $gt: since, $lte: until }),
        })
          .select('_id status updatedAt')
          .limit(500)
          .lean()
          .then((runs) => {
            for (const run of runs) {
              publish(workspaceId, {
                id: run._id.toString(),
                status: run.status,
                updatedAt: run.updatedAt.toISOString(),
              });
            }
          })
          .catch((err: unknown) => log.warn({ err }, 'run polling failed'));
      }
      since = until;
    }, pollMs);
    poller.unref();
  }

  function startWatching() {
    if (watching) return;
    watching = true;
    if (deps.changeStreams === false) {
      startPolling();
      return;
    }
    try {
      stream = deps.db.models.Run.watch([], { fullDocument: 'updateLookup' });
      stream.on(
        'change',
        (change: {
          fullDocument?: {
            _id: { toString(): string };
            workspaceId: { toString(): string };
            status: RunEvent['status'];
            updatedAt: Date;
          };
        }) => {
          const doc = change.fullDocument;
          if (!doc) return;
          publish(doc.workspaceId.toString(), {
            id: doc._id.toString(),
            status: doc.status,
            updatedAt: doc.updatedAt.toISOString(),
          });
        },
      );
      stream.on('error', (err: unknown) => {
        log.warn({ err }, 'run change stream failed; falling back to polling');
        stream = null;
        startPolling();
      });
    } catch (err) {
      log.warn({ err }, 'change streams unavailable; polling for run updates');
      startPolling();
    }
  }

  return {
    stream(res, filter) {
      startWatching();
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.write('retry: 3000\n\n');
      const subscriber: Subscriber = {
        workspaceId: filter.workspaceId,
        runId: filter.runId ?? null,
        send: (event) => res.write(`event: run\ndata: ${JSON.stringify(event)}\n\n`),
      };
      subscribers.add(subscriber);
      const heartbeat = setInterval(() => res.write(': keep-alive\n\n'), heartbeatMs);
      res.on('close', () => {
        clearInterval(heartbeat);
        subscribers.delete(subscriber);
      });
    },

    async close() {
      subscribers.clear();
      if (poller) clearInterval(poller);
      await stream?.close().catch(() => undefined);
    },
  };
}
