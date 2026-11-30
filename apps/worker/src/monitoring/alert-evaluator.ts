// Alert evaluation (P11-03). One worker at a time (a lease) evaluates every enabled rule on an
// interval. A rule changes state with a compare-and-set, so each "firing" and each "resolved"
// notice is created once, even when two evaluators overlap after a lease handover. Every change
// lands in the in-app notification center; webhook and email channels get a queued send.
import type { AlertRuleDoc, Repositories } from '@triggerx/db';
import { type JobQueue, notificationJob } from '@triggerx/queue';
import { type AlertParams, alertParamsSchema } from '@triggerx/shared';
import type { Logger } from 'pino';

export const ALERT_LEASE = 'alert-evaluator';
const STREAK_LOOKBACK_MS = 7 * 86_400_000;

export interface AlertEvaluatorDependencies {
  repos: Repositories;
  queue: JobQueue;
  log: Logger;
  workerId: string;
  intervalMs: number;
  now?: () => Date;
}

export interface Evaluation {
  firing: boolean;
  /** What was measured, in words, e.g. "3 of 4 runs failed (75%) in the last 60 min". */
  value: string;
}

const money = (micro: number) => `$${(micro / 1_000_000).toFixed(2)}`;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

export function createAlertEvaluator(deps: AlertEvaluatorDependencies) {
  const { repos, queue } = deps;
  const now = deps.now ?? (() => new Date());
  const log = deps.log.child({ component: 'alerts' });
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<void> | null = null;

  async function measure(rule: AlertRuleDoc, params: AlertParams, at: Date): Promise<Evaluation> {
    const ctx = { workspaceId: rule.workspaceId.toString() };
    const since = (minutes: number) => new Date(at.getTime() - minutes * 60_000);
    switch (params.type) {
      case 'consecutive_failures': {
        const streaks = await repos.insights.failingStreaks(
          ctx,
          params.count,
          new Date(at.getTime() - STREAK_LOOKBACK_MS),
          params.triggerId,
        );
        return streaks.length
          ? {
              firing: true,
              value: `${streaks.map((s) => `"${s.name}"`).join(', ')} failed ${params.count} times in a row`,
            }
          : { firing: false, value: `No trigger has failed ${params.count} times in a row` };
      }
      case 'failure_rate': {
        const { finished, failed } = await repos.insights.finishedSince(ctx, since(params.windowMinutes));
        const rate = finished ? (failed / finished) * 100 : 0;
        return {
          firing: finished >= params.minRuns && rate >= params.percent,
          value: `${failed} of ${plural(finished, 'run')} failed (${Math.round(rate)}%) in the last ${params.windowMinutes} min`,
        };
      }
      case 'worker_offline': {
        const cutoff = since(params.minutes);
        const silent = (await repos.execution.workers()).filter(
          (w) => w.status === 'running' && w.lastHeartbeatAt < cutoff,
        );
        return silent.length
          ? {
              firing: true,
              value: `No heartbeat for ${params.minutes} min from ${silent.map((w) => w._id).join(', ')}`,
            }
          : { firing: false, value: 'Every worker is sending heartbeats' };
      }
      case 'scheduler_lag': {
        const state = await repos.scheduler.state();
        if (!state) return { firing: true, value: 'The scheduler has never run' };
        const silentMs = at.getTime() - state.lastTickAt.getTime();
        const limitMs = params.seconds * 1000;
        if (silentMs > Math.max(limitMs, 30_000)) {
          return { firing: true, value: `No scheduler tick for ${Math.round(silentMs / 1000)} s` };
        }
        return {
          firing: state.lagMs > limitMs,
          value: `Scheduler lag ${(state.lagMs / 1000).toFixed(1)} s`,
        };
      }
      case 'queue_backlog': {
        const stats = await queue.stats();
        const ageMin = stats.oldestReadyAt ? (at.getTime() - stats.oldestReadyAt.getTime()) / 60_000 : 0;
        return {
          firing: stats.ready >= params.depth || ageMin >= params.oldestMinutes,
          value: `${plural(stats.ready, 'job')} waiting, oldest ${Math.floor(ageMin)} min`,
        };
      }
      case 'dead_letters': {
        const n = await repos.insights.deadLetteredSince(ctx, since(params.windowMinutes));
        return {
          firing: n >= params.count,
          value: `${plural(n, 'run')} dead-lettered in the last ${params.windowMinutes} min`,
        };
      }
      case 'provider_auth_errors': {
        const n = await repos.insights.providerAuthErrorsSince(ctx, since(params.windowMinutes));
        return {
          firing: n > 0,
          value: `${plural(n, 'run')} failed with a provider authentication error in the last ${params.windowMinutes} min`,
        };
      }
      case 'daily_cost': {
        // The budget is per UTC day.
        const dayStart = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
        const cost = await repos.insights.costBetween(ctx, dayStart, new Date(at.getTime() + 1));
        return {
          firing: cost >= params.budgetMicroUsd,
          value: `${money(cost)} spent today (UTC) of a ${money(params.budgetMicroUsd)} budget`,
        };
      }
    }
  }

  async function announce(rule: AlertRuleDoc, evaluation: Evaluation, at: Date) {
    const ctx = { workspaceId: rule.workspaceId.toString() };
    const kind = evaluation.firing ? 'firing' : 'resolved';
    const title = evaluation.firing ? `Alert: ${rule.name}` : `Resolved: ${rule.name}`;
    const base = { ruleId: rule._id, kind, title, message: evaluation.value } as const;
    await repos.alerts.createNotification(ctx, { ...base, channelId: null, channelType: 'in_app' }, at);
    for (const channel of await repos.alerts.channelsByIds(ctx, rule.channelIds)) {
      if (channel.type === 'in_app') continue;
      const n = await repos.alerts.createNotification(
        ctx,
        { ...base, channelId: channel._id, channelType: channel.type },
        at,
      );
      await queue.enqueue(notificationJob({ id: n._id.toString(), workspaceId: ctx.workspaceId }));
    }
    log.info({ ruleId: rule._id.toString(), kind, value: evaluation.value }, 'alert state changed');
  }

  /** Evaluate every enabled rule once. Returns the rules whose state changed. */
  async function evaluateAll(): Promise<string[]> {
    const at = now();
    const changed: string[] = [];
    for (const rule of await repos.alerts.enabledRules()) {
      const parsed = alertParamsSchema.safeParse({ ...rule.params, type: rule.type });
      if (!parsed.success) {
        log.warn({ ruleId: rule._id.toString() }, 'alert rule has invalid parameters; skipped');
        continue;
      }
      try {
        const evaluation = await measure(rule, parsed.data, at);
        const next = {
          state: evaluation.firing ? ('firing' as const) : ('ok' as const),
          value: evaluation.value,
        };
        if (await repos.alerts.recordEvaluation(rule, next, at)) {
          await announce(rule, evaluation, at);
          changed.push(rule._id.toString());
        }
      } catch (err) {
        log.error({ err, ruleId: rule._id.toString() }, 'alert rule evaluation failed');
      }
    }
    return changed;
  }

  async function tick() {
    const lease = await repos.leases.acquire(ALERT_LEASE, deps.workerId, deps.intervalMs * 3, now());
    if (!lease) return;
    await evaluateAll();
  }

  return {
    evaluateAll,
    tick,
    start() {
      if (timer) return;
      const run = () => {
        if (running) return;
        running = tick()
          .catch((err: unknown) => log.error({ err }, 'alert evaluation failed'))
          .finally(() => {
            running = null;
          });
      };
      timer = setInterval(run, deps.intervalMs);
      timer.unref();
      run();
    },
    async stop() {
      clearInterval(timer);
      timer = undefined;
      await running;
    },
  };
}

export type AlertEvaluator = ReturnType<typeof createAlertEvaluator>;
