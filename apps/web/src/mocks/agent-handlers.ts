// Mock mode for agent tasks: a submitted task is listed as a queued run. Nothing executes it (mock
// mode has no worker and no OpenCode), so it stays queued.
import { type RunDetail, apiRoutes, createAgentTaskSchema } from '@aivanta/shared';
import { http, HttpResponse, type HttpHandler } from 'msw';
import type { MockFixtures } from './fixtures';
import { validationError } from './responses';
import { runSummaryOf } from './trigger-handlers';

interface Context {
  data: MockFixtures;
  at: (path: string) => string;
  wait: () => Promise<unknown>;
}

/** Same naming as the API: the first line, at most 80 characters. */
const mockTaskName = (instruction: string) => {
  const first = instruction.split(/\r?\n/, 1)[0]?.trim() ?? '';
  return first.length > 80 ? `${first.slice(0, 79)}…` : first || 'Agent task';
};

export function agentHandlers({ data, at, wait }: Context): HttpHandler[] {
  return [
    http.post(at(apiRoutes.agentTasks), async ({ request }) => {
      await wait();
      const parsed = createAgentTaskSchema.safeParse(await request.json().catch(() => ({})));
      if (!parsed.success) return validationError(parsed.error);
      const at0 = new Date().toISOString();
      const id = `run_${Date.now().toString(36)}`;
      const run: RunDetail = {
        id,
        status: 'queued',
        trigger: null,
        source: 'manual',
        target: {
          type: 'agent_task',
          id: `agent_${Date.now().toString(36)}`,
          name: mockTaskName(parsed.data.instruction),
          version: null,
        },
        chainDepth: 0,
        attempt: 0,
        maxAttempts: 1,
        createdAt: at0,
        startedAt: null,
        finishedAt: null,
        durationMs: null,
        inputTokens: null,
        outputTokens: null,
        costMicroUsd: null,
        error: null,
        deadLettered: false,
        cancelRequested: false,
        nextAttemptAt: null,
        input: { instruction: parsed.data.instruction, check: parsed.data.check },
        renderedPrompt: null,
        output: null,
        provider: null,
        model: null,
        attempts: [],
        logs: [],
        timeline: [{ status: 'queued', at: at0, attempt: 0, note: null }],
        deliveries: [],
        parentRunId: null,
        payloadsPurged: false,
        steps: [],
        artifacts: [],
        workflowSteps: [],
      };
      data.runs.unshift(run);
      return HttpResponse.json({ run: runSummaryOf(run), duplicate: false }, { status: 201 });
    }),
  ];
}
