// The browser executor (Phase 9): runs a browser task version in an isolated context of the
// pooled browser, step by step, under the network guard. Every step is recorded (with a screenshot
// on failure); screenshots and HTML go to the artifact store; secrets are masked everywhere.
import { type ArtifactStore, type Keyring, type ResolveHost, validateJsonOutput } from '@triggerx/core';
import { type Repositories, type RunDoc, browserSessionAad, secretAad, toObjectId } from '@triggerx/db';
import {
  type BrowserStep,
  type BrowserTaskContent,
  type StorageState,
  browserStepSchema,
} from '@triggerx/shared';
import { Types } from 'mongoose';
import type { BrowserContext, Page } from 'playwright';
import {
  type ExecutionContext,
  ExecutionError,
  type ExecutionResult,
  type Executor,
} from '../engine/executor';
import { createNetworkGuard, guardRoute } from './network-guard';
import type { BrowserPool } from './pool';
import { StepFailure, maskSecrets, runStep } from './steps';

export const BROWSER_NETWORK_SETTING = 'browserNetwork';
const SECRET_REF = /secrets\.([A-Z][A-Z0-9_]*)/g;

export interface BrowserExecutorDependencies {
  repos: Repositories;
  pool: BrowserPool;
  store: ArtifactStore;
  keyring: Keyring | null;
  retentionDays: number;
  /** Runs ai_extract steps through a prompt (the prompt executor's provider path). */
  promptExecutor: Executor;
  resolveHost?: ResolveHost;
  now?: () => Date;
}

export function createBrowserExecutor(deps: BrowserExecutorDependencies): Executor {
  const now = deps.now ?? (() => new Date());
  const { repos } = deps;

  function decrypt(value: string, aad: string, what: string): string {
    if (!deps.keyring)
      throw new ExecutionError(
        'auth',
        `TRIGGERX_MASTER_KEY is not configured on the worker (needed for ${what})`,
        false,
      );
    try {
      return deps.keyring.decrypt(value, aad);
    } catch {
      throw new ExecutionError('auth', `The stored ${what} could not be decrypted`, false);
    }
  }

  async function loadSecrets(
    ctx: { workspaceId: string },
    content: BrowserTaskContent,
  ): Promise<Record<string, string>> {
    const names = new Set<string>();
    for (const match of JSON.stringify(content.steps).matchAll(SECRET_REF)) names.add(match[1] as string);
    if (names.size === 0) return {};
    const docs = await repos.secrets.withValues(ctx, [...names]);
    const missing = [...names].filter((n) => !docs.some((d) => d.name === n));
    if (missing.length)
      throw new ExecutionError(
        'validation',
        `Unknown secret${missing.length > 1 ? 's' : ''}: ${missing.join(', ')}`,
        false,
      );
    return Object.fromEntries(
      docs.map((d) => [
        d.name,
        decrypt(d.encryptedValue, secretAad(ctx.workspaceId, d.name), `secret ${d.name}`),
      ]),
    );
  }

  return {
    async execute({ run, attempt, signal, log }: ExecutionContext): Promise<ExecutionResult> {
      const ctx = { workspaceId: run.workspaceId.toString() };
      const version = await repos.browserTasks.getVersion(
        ctx,
        run.target.id.toString(),
        run.target.version ?? 0,
      );
      if (!version)
        throw new ExecutionError(
          'validation',
          `Version ${run.target.version} of the browser task no longer exists`,
          false,
        );
      const content = version.snapshot as unknown as BrowserTaskContent;
      const steps: BrowserStep[] = (content.steps as unknown[]).map((s) => browserStepSchema.parse(s));
      const upToStep = typeof run.context.upToStep === 'number' ? run.context.upToStep : null;
      const secrets = await loadSecrets(ctx, content);
      let storageState: StorageState | undefined;
      if (content.sessionProfileId) {
        const session = await repos.browserSessions.getWithState(ctx, content.sessionProfileId.toString());
        if (!session)
          throw new ExecutionError('validation', 'The task’s session profile no longer exists', false);
        storageState = JSON.parse(
          decrypt(session.encryptedState, browserSessionAad(ctx.workspaceId, session._id), 'session profile'),
        ) as StorageState;
      }
      const network = await repos.settings.get(ctx, BROWSER_NETWORK_SETTING, {
        allowedPrivateHosts: [] as string[],
      });
      const guard = createNetworkGuard({
        startUrl: content.startUrl,
        allowedDomains: content.allowedDomains,
        allowedPrivateHosts: network.allowedPrivateHosts,
        resolve: deps.resolveHost,
      });
      const expiresAt = new Date(now().getTime() + deps.retentionDays * 86_400_000);
      let artifactCount = 0;

      async function saveArtifact(
        kind: 'screenshot' | 'html',
        data: Buffer,
        stepIndex: number | null,
        name: string,
      ) {
        const id = new Types.ObjectId();
        artifactCount += 1;
        const ext = kind === 'screenshot' ? 'png' : 'html';
        const storageKey = `${ctx.workspaceId}/${run._id.toString()}/${id.toString()}.${ext}`;
        const { sizeBytes } = await deps.store.put(storageKey, data);
        await repos.artifacts.create(ctx, {
          _id: id,
          runId: run._id,
          attempt,
          kind,
          name: name.slice(0, 200),
          contentType: kind === 'screenshot' ? 'image/png' : 'text/html; charset=utf-8',
          sizeBytes,
          storageKey,
          stepIndex,
          expiresAt,
        });
        return id.toString();
      }

      const lease = await deps.pool.acquire();
      let context: BrowserContext | null = null;
      let heapMb: number | undefined;
      // Hard timeout (P9-05): the whole context is closed, whatever the page is doing.
      let timedOut = false;
      const killer = setTimeout(() => {
        timedOut = true;
        void context?.close().catch(() => undefined);
      }, content.timeoutSeconds * 1000);
      const onAbort = () => void context?.close().catch(() => undefined);
      signal.addEventListener('abort', onAbort);
      const vars: Record<string, unknown> = {};
      let page: Page | null = null;
      try {
        context = await lease.browser.newContext({
          viewport: content.viewport,
          acceptDownloads: false,
          ...(storageState ? { storageState } : {}),
        });
        await context.route('**/*', (route) => guardRoute(route, guard).catch(() => undefined));
        page = await context.newPage();
        page.on('download', (download) => void download.cancel().catch(() => undefined));
        page.setDefaultTimeout(content.stepTimeoutMs);
        log('info', `Opening ${content.startUrl}`);
        try {
          await page.goto(content.startUrl, {
            waitUntil: 'domcontentloaded',
            timeout: content.stepTimeoutMs,
          });
        } catch (err) {
          const blocked = guard.blocked()[0];
          throw new ExecutionError(
            blocked ? 'invalid_request' : 'network',
            blocked
              ? `The start page was blocked: ${blocked.reason}`
              : `The start page did not load: ${(err as Error).message.split('\n')[0]}`,
            !blocked,
          );
        }
        const last = upToStep ? Math.min(upToStep, steps.length) : steps.length;
        for (let i = 0; i < last; i += 1) {
          const step = steps[i] as BrowserStep;
          const index = i + 1;
          const startedAt = now();
          try {
            const outcome = await runStep(
              {
                page,
                input: run.input,
                vars,
                secrets,
                defaultTimeoutMs: content.stepTimeoutMs,
                saveScreenshot: async (data, stepIndex, name) => {
                  const id = await saveArtifact('screenshot', data, stepIndex, name);
                  if (content.captureHtml && page)
                    await saveArtifact(
                      'html',
                      Buffer.from(await page.content()),
                      stepIndex,
                      `${name} (HTML)`,
                    );
                  return id;
                },
                aiExtract: async (aiStep, text) => {
                  const prompt = await repos.prompts.get(ctx, aiStep.promptId);
                  if (!prompt) throw new Error('The prompt for AI extraction no longer exists');
                  const result = await deps.promptExecutor.execute({
                    run: {
                      ...run,
                      target: {
                        type: 'prompt',
                        id: prompt._id,
                        name: prompt.name,
                        version: prompt.latestVersion,
                      },
                      input: { [aiStep.inputVariable]: text },
                    } as RunDoc,
                    attempt,
                    signal,
                    log,
                    leaseToken: `${run._id.toString()}:${attempt}:${index}`,
                  });
                  if (result.output.format !== 'json')
                    throw new Error('AI extraction needs a prompt with JSON output');
                  const check = validateJsonOutput(result.output.text ?? '', null);
                  return result.output.json ?? check.value;
                },
              },
              step,
              index,
            );
            await repos.artifacts.recordStep(ctx, {
              runId: run._id,
              attempt,
              index,
              type: step.type,
              label: maskSecrets(step.label, secrets),
              status: 'succeeded',
              startedAt,
              durationMs: now().getTime() - startedAt.getTime(),
              detail: outcome.detail,
              error: null,
              selector: null,
              screenshotId: outcome.screenshotId ? toObjectId(outcome.screenshotId) : null,
              expiresAt,
            });
          } catch (err) {
            if (signal.aborted || timedOut) throw signal.aborted ? signal.reason : err;
            const failure =
              err instanceof StepFailure ? err : new StepFailure(index, null, (err as Error).message);
            const blocked = guard.blocked().at(-1);
            const message =
              blocked && /ERR_BLOCKED|blocked/i.test(failure.message)
                ? `Blocked: ${blocked.reason}`
                : failure.message;
            let screenshotId: string | null = null;
            if (!page.isClosed()) {
              const shot = await page.screenshot({ fullPage: false, timeout: 5_000 }).catch(() => null);
              if (shot) screenshotId = await saveArtifact('screenshot', shot, index, `Step ${index} failed`);
              if (content.captureHtml) {
                const html = await page.content().catch(() => null);
                if (html) await saveArtifact('html', Buffer.from(html), index, `Step ${index} failed (HTML)`);
              }
            }
            await repos.artifacts.recordStep(ctx, {
              runId: run._id,
              attempt,
              index,
              type: step.type,
              label: maskSecrets(step.label, secrets),
              status: 'failed',
              startedAt,
              durationMs: now().getTime() - startedAt.getTime(),
              detail: null,
              error: message,
              selector: failure.selector,
              screenshotId: screenshotId ? toObjectId(screenshotId) : null,
              expiresAt,
            });
            for (let j = i + 1; j < last; j += 1) {
              const skipped = steps[j] as BrowserStep;
              await repos.artifacts.recordStep(ctx, {
                runId: run._id,
                attempt,
                index: j + 1,
                type: skipped.type,
                label: maskSecrets(skipped.label, secrets),
                status: 'skipped',
                startedAt: now(),
                durationMs: 0,
                detail: null,
                error: null,
                selector: null,
                screenshotId: null,
                expiresAt,
              });
            }
            throw new ExecutionError(
              blocked ? 'invalid_request' : 'validation',
              `Step ${index}${failure.selector ? ` (${failure.selector})` : ''} failed: ${message}`,
              false,
            );
          }
        }
        for (const b of guard.blocked()) log('warn', `Blocked request: ${b.reason}`, { url: b.url });
        const metrics = await page
          .evaluate(
            () =>
              (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? 0,
          )
          .catch(() => 0);
        heapMb = Math.round(metrics / 1_048_576);
        log(
          'info',
          `Finished ${last} step${last === 1 ? '' : 's'}; ${artifactCount} file${artifactCount === 1 ? '' : 's'} saved`,
        );
        return {
          output: { format: 'json', text: null, json: vars },
          renderedPrompt: null,
          provider: null,
          model: null,
          inputTokens: null,
          outputTokens: null,
          costMicroUsd: null,
        };
      } catch (err) {
        if (signal.aborted) throw signal.reason;
        if (timedOut) {
          throw new ExecutionError(
            'timeout',
            `The task took longer than ${content.timeoutSeconds} s and was stopped`,
            false,
          );
        }
        throw err;
      } finally {
        clearTimeout(killer);
        signal.removeEventListener('abort', onAbort);
        await context?.close().catch(() => undefined);
        await lease.release(heapMb);
      }
    },
  };
}
