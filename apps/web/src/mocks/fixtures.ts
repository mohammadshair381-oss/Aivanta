// Deterministic, realistic mock data for VITE_API_MODE=mock (Phase 2). Times are relative to `now`
// so the dashboard always looks live; a seeded PRNG keeps the data identical between runs.
import type {
  BrowserTaskDetail,
  DashboardSummary,
  MonitoringOverview,
  PromptDetail,
  ProviderConnection,
  RunDetail,
  RunStatus,
  TriggerDetail,
  TriggerType,
  User,
  WorkflowDetail,
} from '@triggerx/shared';

function prng(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const iso = (ms: number) => new Date(ms).toISOString();
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export interface MockFixtures {
  users: User[];
  providers: ProviderConnection[];
  prompts: PromptDetail[];
  triggers: TriggerDetail[];
  workflows: WorkflowDetail[];
  browserTasks: BrowserTaskDetail[];
  runs: RunDetail[];
  dashboard: DashboardSummary;
  monitoring: MonitoringOverview;
}

export function createFixtures(nowDate: Date = new Date()): MockFixtures {
  const now = nowDate.getTime();
  const rand = prng(42);
  const pick = <T>(items: readonly T[]): T => items[Math.floor(rand() * items.length)] as T;

  const users: User[] = [
    ['Avery Admin', 'avery@example.com', 'admin'],
    ['Eli Editor', 'eli@example.com', 'editor'],
    ['Sam Viewer', 'sam@example.com', 'viewer'],
    ['Robin Ops', 'robin@example.com', 'editor'],
    ['Former Member', 'former@example.com', 'viewer'],
  ].map(([name, email, role], index) => ({
    id: `usr_${index + 1}`,
    name: name as string,
    email: email as string,
    role: role as User['role'],
    status: index === 4 ? 'disabled' : 'active',
    timezone: index % 2 === 0 ? 'Europe/Berlin' : 'America/New_York',
    createdAt: iso(now - (90 - index * 10) * DAY),
    lastLoginAt: index === 4 ? null : iso(now - (index + 1) * 3 * HOUR),
  }));

  const providers: ProviderConnection[] = [
    {
      name: 'OpenAI production',
      type: 'openai',
      keyPreview: 'sk-…4f2a',
      defaultModel: 'gpt-4.1',
      status: 'ok',
    },
    {
      name: 'Anthropic',
      type: 'anthropic',
      keyPreview: 'sk-ant-…91cd',
      defaultModel: 'claude-sonnet-5-5',
      status: 'ok',
    },
    {
      name: 'Gemini',
      type: 'gemini',
      keyPreview: 'AIza…k3Lm',
      defaultModel: 'gemini-2.5-pro',
      status: 'error',
    },
    {
      name: 'Local Ollama',
      type: 'openai_compatible',
      keyPreview: null,
      defaultModel: 'llama3.1',
      status: 'untested',
    },
  ].map((p, index) => ({
    id: `prov_${index + 1}`,
    name: p.name,
    type: p.type as ProviderConnection['type'],
    baseUrl: p.type === 'openai_compatible' ? 'http://localhost:11434/v1' : null,
    keyPreview: p.keyPreview,
    defaultModel: p.defaultModel,
    defaultParams: { temperature: index === 0 ? 0.2 : null, maxTokens: null, topP: null },
    limits: { maxConcurrent: index === 0 ? 4 : null, requestsPerMinute: index === 0 ? 60 : null },
    enabled: index !== 3,
    status: p.status as ProviderConnection['status'],
    lastTestedAt: p.status === 'untested' ? null : iso(now - (index + 2) * HOUR),
    lastError: p.status === 'error' ? 'Authentication failed: the API key was rejected (401).' : null,
    createdAt: iso(now - (60 - index * 7) * DAY),
    updatedAt: iso(now - (30 - index * 7) * DAY),
  }));

  const promptSeeds = [
    ['Daily news digest', 'Summarise the top stories into a short briefing.', ['news', 'daily'], 'markdown'],
    ['Support ticket triage', 'Classify an incoming ticket by urgency and team.', ['support'], 'json'],
    [
      'Release notes writer',
      'Turn merged PR titles into customer-facing release notes.',
      ['engineering'],
      'markdown',
    ],
    ['Lead enrichment', 'Extract company size and industry from a website summary.', ['sales'], 'json'],
    ['Meeting summary', 'Summarise a transcript into decisions and action items.', ['internal'], 'markdown'],
    ['Sentiment check', 'Score customer feedback sentiment from -1 to 1.', ['support', 'analytics'], 'json'],
    ['SEO title ideas', 'Suggest five SEO-friendly titles for an article.', ['marketing'], 'text'],
    ['Weekly KPI report', 'Write a narrative for this week’s KPI numbers.', ['reporting'], 'markdown'],
    ['Translate to German', 'Translate the given text to German, keeping tone.', ['localization'], 'text'],
    ['Legacy classifier', 'Old classifier kept for reference.', ['archive'], 'json'],
  ] as const;

  const prompts: PromptDetail[] = promptSeeds.map(([name, description, tags, outputFormat], index) => {
    const provider = providers[index % 3] as ProviderConnection;
    const versionsCount = (index % 4) + 1;
    return {
      id: `prm_${index + 1}`,
      name,
      description,
      tags: [...tags],
      latestVersion: versionsCount,
      connection: { id: provider.id, name: provider.name, type: provider.type },
      model: provider.defaultModel,
      outputFormat,
      archived: index === promptSeeds.length - 1,
      updatedAt: iso(now - (index * 9 + 2) * HOUR),
      systemPrompt: 'You are a precise, concise assistant. Never invent facts.',
      template:
        outputFormat === 'json'
          ? `Analyse the following input and answer with JSON only.\n\nInput:\n{{input}}\n\nLanguage: {{ language | default("en") }}`
          : `Write a ${name.toLowerCase()} for {{audience}}.\n\nSource material:\n{{input}}`,
      variables: [
        {
          name: 'input',
          type: 'string',
          required: true,
          defaultValue: null,
          description: 'Source text',
          options: [],
        },
        outputFormat === 'json'
          ? {
              name: 'language',
              type: 'string',
              required: false,
              defaultValue: 'en',
              description: 'Answer language',
              options: [],
            }
          : {
              name: 'audience',
              type: 'string',
              required: true,
              defaultValue: 'the team',
              description: 'Who reads it',
              options: [],
            },
      ],
      settings: {
        connectionId: provider.id,
        model: provider.defaultModel,
        temperature: outputFormat === 'json' ? 0 : 0.7,
        maxTokens: 1024,
        topP: null,
        outputFormat,
        jsonSchema:
          outputFormat === 'json'
            ? {
                type: 'object',
                properties: { summary: { type: 'string' }, score: { type: 'number' } },
                required: ['summary'],
              }
            : null,
      },
      createdAt: iso(now - (index * 9 + 2 + versionsCount * 30) * HOUR),
      versions: Array.from({ length: versionsCount }, (_, v) => ({
        version: versionsCount - v,
        author: (users[v % 2] as User).name,
        note: v === versionsCount - 1 ? 'Initial version' : `Refined wording (rev ${versionsCount - v})`,
        restoredFrom: null,
        createdAt: iso(now - (index * 9 + 2 + v * 30) * HOUR),
      })),
    };
  });

  const triggerSeeds: [string, TriggerType, string | null][] = [
    ['Morning news briefing', 'schedule', 'Every weekday at 07:30 (Europe/Berlin)'],
    ['Ticket webhook', 'webhook', null],
    ['Weekly KPI narrative', 'schedule', 'Every Monday at 09:00 (Europe/Berlin)'],
    ['Lead enrichment on signup', 'webhook', null],
    ['Summarise after triage', 'event', null],
    ['Release notes (manual)', 'manual', null],
    ['Hourly sentiment sweep', 'schedule', 'Every hour at minute 5 (UTC)'],
    ['Competitor price scrape', 'schedule', 'Every day at 06:00 (America/New_York)'],
    ['SEO ideas on demand', 'manual', null],
    ['Paused translation job', 'schedule', 'Every 30 minutes'],
    ['Daily digest workflow', 'schedule', 'Every day at 18:00 (Europe/Berlin)'],
    ['Escalation workflow', 'event', null],
  ];

  const statuses: RunStatus[] = [
    'succeeded',
    'succeeded',
    'succeeded',
    'succeeded',
    'failed',
    'succeeded',
    'running',
    'timed_out',
    'succeeded',
    'queued',
    'cancelled',
    'retry_scheduled',
  ];

  const triggers: TriggerDetail[] = triggerSeeds.map(([name, type, scheduleDescription], index) => {
    const target =
      index === 7
        ? {
            type: 'browser_task' as const,
            id: 'bt_1',
            name: 'Competitor price check',
            versionPolicy: 'latest' as const,
            version: null,
          }
        : index >= 10
          ? {
              type: 'workflow' as const,
              id: `wf_${index - 9}`,
              name: index === 10 ? 'Daily digest' : 'Ticket escalation',
              versionPolicy: 'latest' as const,
              version: null,
            }
          : {
              type: 'prompt' as const,
              id: (prompts[index % 9] as PromptDetail).id,
              name: (prompts[index % 9] as PromptDetail).name,
              versionPolicy: index === 2 ? ('pinned' as const) : ('latest' as const),
              version: index === 2 ? 1 : null,
            };
    const enabled = index !== 9;
    return {
      id: `trg_${index + 1}`,
      name,
      description: `${name} — ${target.type.replace('_', ' ')} trigger.`,
      enabled,
      type,
      target,
      scheduleDescription,
      nextFireAt: type === 'schedule' && enabled ? iso(now + (index + 1) * 47 * MIN) : null,
      lastFiredAt: index === 5 ? null : iso(now - (index + 1) * 53 * MIN),
      lastRunStatus: index === 5 ? null : (statuses[index % statuses.length] as RunStatus),
      tags: index % 3 === 0 ? ['production'] : index % 3 === 1 ? ['beta'] : [],
      updatedAt: iso(now - (index + 3) * 5 * HOUR),
      schedule:
        type !== 'schedule'
          ? null
          : index === 9
            ? {
                kind: 'interval' as const,
                intervalSeconds: 1800,
                timezone: 'Europe/Berlin',
                startAt: null,
                endAt: null,
                maxRuns: null,
                misfirePolicy: 'skip' as const,
                catchUpLimit: 10,
                jitterSeconds: 0,
              }
            : {
                kind: 'cron' as const,
                cron:
                  [
                    '30 7 * * 1-5',
                    '',
                    '0 9 * * 1',
                    '',
                    '',
                    '',
                    '5 * * * *',
                    '0 6 * * *',
                    '',
                    '',
                    '0 18 * * *',
                  ][index] || '0 * * * *',
                timezone: index === 7 ? 'America/New_York' : index === 6 ? 'UTC' : 'Europe/Berlin',
                startAt: null,
                endAt: null,
                maxRuns: null,
                misfirePolicy: index === 6 ? ('catch_up' as const) : ('fire_once' as const),
                catchUpLimit: 10,
                jitterSeconds: index === 6 ? 30 : 0,
              },
      scheduleState:
        type === 'schedule'
          ? {
              misfireCount: index === 7 ? 2 : 0,
              lastMisfireAt: index === 7 ? iso(now - 3 * DAY) : null,
              completedAt: null,
              firedCount: 12 + index,
              lastError: null,
            }
          : null,
      event:
        type === 'event'
          ? { sourceTriggerId: 'trg_2', on: 'success' as const, sourceTriggerName: 'Ticket webhook' }
          : null,
      webhook:
        type === 'webhook'
          ? {
              url: `http://localhost:4000/hooks/demo-token-trg-${index + 1}-0000000000000000`,
              requireSignature: index === 3,
            }
          : null,
      inputMapping:
        type === 'webhook'
          ? { input: { source: 'template' as const, template: '{{ payload.body }}' } }
          : type === 'event'
            ? { input: { source: 'template' as const, template: '{{ upstream.output }}' } }
            : { input: { source: 'static' as const, value: 'Latest items from the feed' } },
      retry: {
        maxAttempts: 3,
        backoff: 'exponential' as const,
        initialDelaySeconds: 30,
        maxDelaySeconds: 600,
      },
      timeoutSeconds: 120,
      concurrencyPolicy: index % 2 === 0 ? 'skip_if_running' : 'allow',
      outputActions:
        index === 1
          ? [
              { type: 'store' as const },
              {
                type: 'webhook' as const,
                url: 'https://hooks.example.com/tickets',
                headers: {},
                bodyTemplate: null,
              },
            ]
          : [{ type: 'store' as const }],
      createdAt: iso(now - (index + 20) * DAY),
      recentRuns: [],
    };
  });

  const workflows: WorkflowDetail[] = mockWorkflowGraphs().map(([name, description, graph], index) => ({
    id: `wf_${index + 1}`,
    name,
    description,
    tags: index < 2 ? ['production'] : [],
    nodeCount: graph.nodes.length,
    latestVersion: (index % 3) + 1,
    lastRunStatus: index === 4 ? null : pick(['succeeded', 'succeeded', 'failed'] as const),
    archived: false,
    updatedAt: iso(now - (index + 1) * 11 * HOUR),
    ...graph,
    variables:
      index === 1
        ? [
            {
              name: 'payload',
              type: 'json' as const,
              required: true,
              defaultValue: null,
              description: '',
              options: [],
            },
          ]
        : [],
    timeoutSeconds: 900,
    versions: Array.from({ length: (index % 3) + 1 }, (_, v) => ({
      version: (index % 3) + 1 - v,
      author: 'Avery Admin',
      note: v === index % 3 ? 'First version' : 'Added a step',
      createdAt: iso(now - (index + 2 + v) * 11 * HOUR),
    })),
    createdAt: iso(now - (index + 30) * DAY),
  }));

  const browserTasks: BrowserTaskDetail[] = (
    [
      ['Competitor price check', 'https://shop.example.com/products', 'shop.example.com'],
      ['Status page snapshot', 'https://status.example.com', 'status.example.com'],
      ['Job board scrape', 'https://jobs.example.com/search?q=ai', 'jobs.example.com'],
      ['Login + export report', 'https://app.example.com/login', 'app.example.com'],
    ] as const
  ).map(([name, startUrl, host], index) => {
    const steps: BrowserTaskDetail['steps'] = [
      {
        id: 's1',
        label: 'Wait for the product grid',
        timeoutMs: null,
        retries: 1,
        type: 'wait_for',
        mode: 'selector',
        selector: { by: 'css', value: '[data-testid="grid"]', name: null },
        url: null,
        ms: null,
      },
      {
        id: 's2',
        label: '',
        timeoutMs: null,
        retries: 0,
        type: 'extract',
        selector: { by: 'css', value: 'table.prices', name: null },
        what: 'table',
        attribute: null,
        saveAs: 'prices',
      },
      {
        id: 's3',
        label: 'Next page',
        timeoutMs: null,
        retries: 0,
        type: 'click',
        selector: { by: 'role', value: 'link', name: 'Next page' },
      },
      {
        id: 's4',
        label: '',
        timeoutMs: null,
        retries: 0,
        type: 'screenshot',
        target: 'page',
        selector: null,
        fullPage: true,
      },
    ];
    return {
      id: `bt_${index + 1}`,
      name,
      description: `Browser automation: ${name.toLowerCase()}.`,
      tags: index === 0 ? ['production'] : [],
      startUrl,
      stepCount: steps.length,
      latestVersion: index + 1,
      lastRunStatus: index === 3 ? 'failed' : 'succeeded',
      archived: false,
      updatedAt: iso(now - (index + 2) * 7 * HOUR),
      steps,
      variables: [],
      viewport: { width: 1280, height: 800 },
      timeoutSeconds: 120,
      stepTimeoutMs: 15_000,
      allowedDomains: [host],
      sessionProfileId: index === 3 ? 'ses_1' : null,
      captureHtml: false,
      sessionProfileName: index === 3 ? 'App admin' : null,
      versions: Array.from({ length: index + 1 }, (_, v) => ({
        version: index + 1 - v,
        author: 'Avery Admin',
        note: v === index ? 'First version' : 'Tightened selectors',
        createdAt: iso(now - (index + 2 + v) * 7 * HOUR),
      })),
      createdAt: iso(now - (index + 20) * DAY),
    };
  });

  // The first succeeded run also shows an outbound webhook delivery (with one retry).
  let deliveryShown = false;
  const runs: RunDetail[] = Array.from({ length: 64 }, (_, index) => {
    const trigger = triggers[index % triggers.length] as TriggerDetail;
    const status =
      index < 2
        ? index === 0
          ? 'running'
          : 'queued'
        : (statuses[(index * 7) % statuses.length] as RunStatus);
    const createdAt = now - index * 37 * MIN - Math.floor(rand() * 10) * MIN;
    const started = status === 'queued' ? null : createdAt + 2_000;
    const durationMs = status === 'queued' || status === 'running' ? null : 800 + Math.floor(rand() * 14_000);
    // Retried runs finish after their last attempt (attempts start 30 s apart).
    const lastStart =
      started === null
        ? null
        : started +
          Math.max(
            0,
            (status === 'retry_scheduled' ? 2 : status === 'failed' || status === 'timed_out' ? 3 : 1) - 1,
          ) *
            30_000;
    const finished = lastStart !== null && durationMs !== null ? lastStart + durationMs : null;
    const isPrompt = trigger.target.type === 'prompt';
    const inputTokens = isPrompt && durationMs ? 300 + Math.floor(rand() * 2_500) : null;
    const outputTokens = isPrompt && durationMs ? 80 + Math.floor(rand() * 900) : null;
    const failed = status === 'failed' || status === 'timed_out';
    const attempt = status === 'retry_scheduled' ? 2 : failed ? 3 : status === 'queued' ? 0 : 1;
    const error = failed
      ? status === 'timed_out'
        ? { category: 'timeout' as const, message: 'Run exceeded its 120 s timeout.' }
        : {
            category: 'rate_limited' as const,
            message: 'Provider rate limit reached (429). Retries exhausted.',
          }
      : status === 'retry_scheduled'
        ? { category: 'provider_unavailable' as const, message: 'Provider returned 503; retrying in 30 s.' }
        : null;
    const runId = `run_${String(1000 - index)}`;
    return {
      id: runId,
      status,
      trigger: { id: trigger.id, name: trigger.name, type: trigger.type },
      source: index % 5 === 4 ? 'manual' : trigger.type,
      target: {
        type: trigger.target.type,
        id: trigger.target.id,
        name: trigger.target.name,
        version: trigger.target.type === 'browser_task' ? null : (trigger.target.version ?? 1),
      },
      chainDepth: trigger.type === 'event' ? 1 : 0,
      attempt,
      maxAttempts: 3,
      createdAt: iso(createdAt),
      startedAt: started === null ? null : iso(started),
      finishedAt: finished === null ? null : iso(finished),
      durationMs,
      inputTokens,
      outputTokens,
      costMicroUsd: inputTokens && outputTokens ? Math.round(inputTokens * 2.5 + outputTokens * 10) : null,
      error,
      deadLettered: status === 'failed' && error?.category === 'rate_limited',
      cancelRequested: false,
      nextAttemptAt: status === 'retry_scheduled' ? iso(now + 30_000) : null,
      input: { input: `Sample payload #${index + 1}`, source: trigger.type },
      renderedPrompt: isPrompt
        ? {
            system: 'You are a precise, concise assistant. Never invent facts.',
            user: `Write a summary for the team.\n\nSource material:\nSample payload #${index + 1}`,
          }
        : null,
      output:
        status === 'succeeded'
          ? index % 2 === 0
            ? { format: 'json', text: null, json: { urgency: 'high', team: 'billing', confidence: 0.92 } }
            : {
                format: 'markdown',
                text: '## Briefing\n\n- Revenue up 4% week over week\n- Two incidents resolved',
              }
          : null,
      provider: isPrompt ? 'OpenAI production' : null,
      model: isPrompt ? 'gpt-4.1' : null,
      attempts: Array.from({ length: attempt }, (_, a) => ({
        number: a + 1,
        status: a + 1 < attempt ? 'failed' : status,
        startedAt: iso(createdAt + 2_000 + a * 30_000),
        finishedAt: a + 1 < attempt || finished ? iso(createdAt + 2_000 + a * 30_000 + 1_500) : null,
        durationMs: a + 1 < attempt ? 1_500 : durationMs,
        workerId: `worker-${(a % 2) + 1}`,
        error:
          a + 1 < attempt ? { category: 'rate_limited' as const, message: 'HTTP 429 from provider' } : error,
        recovered: false,
      })),
      timeline: [
        { status: 'queued' as const, at: iso(createdAt), attempt: 0, note: null },
        ...Array.from({ length: attempt }, (_, a) => [
          { status: 'running' as const, at: iso(createdAt + 2_000 + a * 30_000), attempt: a + 1, note: null },
          ...(a + 1 < attempt
            ? [
                {
                  status: 'retry_scheduled' as const,
                  at: iso(createdAt + 3_500 + a * 30_000),
                  attempt: a + 1,
                  note: `Retry ${a + 2} of 3`,
                },
                {
                  status: 'queued' as const,
                  at: iso(createdAt + 31_000 + a * 30_000),
                  attempt: a + 1,
                  note: null,
                },
              ]
            : []),
        ]).flat(),
        ...(finished === null ? [] : [{ status, at: iso(finished), attempt, note: null }]),
      ],
      deliveries:
        status === 'succeeded' && !deliveryShown && (deliveryShown = true)
          ? [
              {
                id: `dlv_${index}`,
                url: 'https://hooks.example.com/tickets',
                status: 'succeeded' as const,
                attempts: [
                  {
                    at: iso((finished ?? createdAt) + 1_000),
                    httpStatus: 503,
                    error: 'HTTP 503',
                    durationMs: 120,
                  },
                  { at: iso((finished ?? createdAt) + 11_000), httpStatus: 200, error: null, durationMs: 95 },
                ],
              },
            ]
          : [],
      parentRunId: null,
      payloadsPurged: false,
      ...(trigger.target.type === 'browser_task' && started !== null
        ? browserRunExtras(runId, attempt, status, started)
        : { steps: [], artifacts: [] }),
      workflowSteps:
        trigger.target.type === 'workflow' && started !== null
          ? workflowRunSteps(trigger.target.id === 'wf_1' ? 0 : 1, status, started)
          : [],
      logs: [
        { at: iso(createdAt), level: 'info', message: 'Run queued', data: { trigger: trigger.name } },
        ...(started === null
          ? []
          : [
              {
                at: iso(started),
                level: 'info' as const,
                message: 'Run started',
                data: { workerId: 'worker-1' },
              },
              { at: iso(started + 300), level: 'debug' as const, message: 'Rendered prompt (1 variable)' },
            ]),
        ...(failed
          ? [
              {
                at: iso((finished ?? started ?? createdAt) - 10),
                level: 'error' as const,
                message: error?.message ?? 'Failed',
              },
            ]
          : []),
        ...(finished === null
          ? []
          : [
              {
                at: iso(finished),
                level: failed ? ('warn' as const) : ('info' as const),
                message: `Run ${status.replace('_', ' ')}`,
              },
            ]),
      ],
    };
  });

  for (const trigger of triggers)
    trigger.recentRuns = runs.filter((r) => r.trigger?.id === trigger.id).slice(0, 5);

  const dayRuns = runs.filter((r) => now - Date.parse(r.createdAt) < DAY);
  const finishedDay = dayRuns.filter((r) =>
    ['succeeded', 'failed', 'timed_out', 'cancelled'].includes(r.status),
  );
  const succeededDay = finishedDay.filter((r) => r.status === 'succeeded');

  const dashboard: DashboardSummary = {
    stats: {
      runs24h: dayRuns.length,
      failedRuns24h: dayRuns.filter((r) => r.status === 'failed' || r.status === 'timed_out').length,
      successRate24h: finishedDay.length ? succeededDay.length / finishedDay.length : null,
      activeTriggers: triggers.filter((t) => t.enabled).length,
      costTodayMicroUsd: dayRuns.reduce((sum, r) => sum + (r.costMicroUsd ?? 0), 0),
    },
    runsByHour: Array.from({ length: 24 }, (_, h) => {
      const hourStart = now - (23 - h) * HOUR;
      const inHour = dayRuns.filter((r) => Math.abs(Date.parse(r.createdAt) - hourStart) < HOUR / 2);
      return {
        hour: iso(hourStart - (hourStart % HOUR)),
        succeeded: inHour.filter((r) => r.status === 'succeeded').length + Math.floor(rand() * 4),
        failed: inHour.filter((r) => r.status === 'failed' || r.status === 'timed_out').length,
      };
    }),
    recentRuns: runs.slice(0, 8),
    upcomingFires: triggers
      .filter((t) => t.nextFireAt)
      .sort((a, b) => Date.parse(a.nextFireAt as string) - Date.parse(b.nextFireAt as string))
      .slice(0, 6)
      .map((t) => ({ triggerId: t.id, triggerName: t.name, fireAt: t.nextFireAt as string })),
  };

  const monitoring: MonitoringOverview = {
    workers: [
      {
        id: 'worker-1',
        status: 'online',
        version: '0.1.0',
        lastHeartbeatAt: iso(now - 4_000),
        runsInFlight: 2,
      },
      {
        id: 'worker-2',
        status: 'online',
        version: '0.1.0',
        lastHeartbeatAt: iso(now - 9_000),
        runsInFlight: 1,
      },
      {
        id: 'worker-3',
        status: 'stale',
        version: '0.1.0',
        lastHeartbeatAt: iso(now - 75_000),
        runsInFlight: 0,
      },
    ],
    queue: { depth: 7, oldestAgeSeconds: 42, deadLettered: 1 },
    scheduler: { leaderId: 'worker-1', lastTickAt: iso(now - 600), lagMs: 180 },
    providers: providers.slice(0, 3).map((p, index) => ({
      connectionId: p.id,
      name: p.name,
      type: p.type,
      requests24h: [412, 188, 23][index] as number,
      errorRate24h: [0.012, 0.004, 0.35][index] as number,
      p95LatencyMs: [2_400, 3_100, null][index] as number | null,
    })),
  };

  return { users, providers, prompts, triggers, workflows, browserTasks, runs, dashboard, monitoring };
}

/** Steps and screenshots of a mock browser run: all succeed, or the third step fails. */
function browserRunExtras(
  runId: string,
  attempt: number,
  status: RunDetail['status'],
  started: number,
): Pick<RunDetail, 'steps' | 'artifacts'> {
  const failed = status === 'failed' || status === 'timed_out';
  const at = (ms: number) => new Date(started + ms).toISOString();
  const plan = [
    { type: 'wait_for', label: 'Wait for the product grid', detail: 'Found [data-testid="grid"]' },
    { type: 'extract', label: '', detail: 'prices = 10 rows' },
    { type: 'click', label: 'Next page', detail: null },
    { type: 'screenshot', label: '', detail: 'Saved a screenshot' },
  ];
  const shot = `art_${runId}_shot`;
  const steps: RunDetail['steps'] = plan.map((p, i) => {
    const state = failed ? (i < 2 ? 'succeeded' : i === 2 ? 'failed' : 'skipped') : 'succeeded';
    return {
      index: i + 1,
      attempt: Math.max(1, attempt),
      type: p.type,
      label: p.label,
      status: state,
      startedAt: at(400 + i * 900),
      durationMs: state === 'skipped' ? 0 : 300 + i * 150,
      detail: state === 'succeeded' ? p.detail : null,
      error: state === 'failed' ? 'Timed out after 15 s waiting for the element' : null,
      selector: state === 'failed' ? 'role=link[name="Next page"]' : null,
      screenshotId: (failed && i === 2) || (!failed && i === 3) ? shot : null,
    };
  });
  return {
    steps,
    artifacts: [
      {
        id: shot,
        kind: 'screenshot',
        name: failed ? 'Step 3 failed' : 'Step 4',
        contentType: 'image/svg+xml',
        sizeBytes: 48_213,
        stepIndex: failed ? 3 : 4,
        createdAt: at(4_000),
      },
    ],
  };
}

type Graph = Pick<WorkflowDetail, 'nodes' | 'edges'>;
type WfNode = WorkflowDetail['nodes'][number];
const wfNode = (
  id: string,
  type: WfNode['type'],
  label: string,
  x: number,
  y: number,
  config: Record<string, unknown> = {},
): WfNode => ({
  id,
  type,
  label,
  config,
  retries: 0,
  timeoutSeconds: null,
  continueOnError: false,
  position: { x, y },
});
const wfEdge = (source: string, target: string, handle = 'next') => ({
  id: `${source}:${handle}->${target}`,
  source,
  target,
  handle,
});

/** Five sample workflows with real graphs (the builder and the run overlay draw them). */
function mockWorkflowGraphs(): Array<[string, string, Graph]> {
  return [
    [
      'Daily digest',
      'Scrape sources, summarise with AI, post to a webhook.',
      {
        nodes: [
          wfNode('start', 'start', 'Start', 0, 0),
          wfNode('scrape', 'browser_task', 'Scrape sources', 0, 130, { targetId: 'bt_1', input: {} }),
          wfNode('summarise', 'prompt', 'Summarise', 0, 260, {
            targetId: 'prm_1',
            input: { input: '{{ steps.scrape.output }}' },
          }),
          wfNode('post', 'notify', 'Post to webhook', 0, 390, {
            channel: 'webhook',
            url: 'https://hooks.example.com/digest',
            body: '{{ steps.summarise.output }}',
          }),
          wfNode('done', 'end', 'Done', 0, 520, { output: '{{ steps.summarise.output }}' }),
        ],
        edges: [
          wfEdge('start', 'scrape'),
          wfEdge('scrape', 'summarise'),
          wfEdge('summarise', 'post'),
          wfEdge('post', 'done'),
        ],
      },
    ],
    [
      'Ticket escalation',
      'Classify tickets and notify the on-call channel for urgent ones.',
      {
        nodes: [
          wfNode('start', 'start', 'Incoming ticket', 0, 0),
          wfNode('classify', 'prompt', 'Classify ticket', 0, 130, {
            targetId: 'prm_2',
            input: { input: '{{ input.payload }}' },
          }),
          wfNode('urgent', 'condition', 'Is urgent?', 0, 260, {
            left: '{{ steps.classify.output.urgency }}',
            operator: 'equals',
            right: 'high',
          }),
          wfNode('page', 'notify', 'Page on-call', -150, 390, {
            channel: 'webhook',
            url: 'https://hooks.example.com/oncall',
            body: '',
          }),
          wfNode('note', 'set_variable', 'Mark routine', 150, 390, { name: 'route', value: 'routine' }),
          wfNode('done', 'end', 'Done', 0, 520, { output: '{{ steps.classify.output }}' }),
        ],
        edges: [
          wfEdge('start', 'classify'),
          wfEdge('classify', 'urgent'),
          wfEdge('urgent', 'page', 'true'),
          wfEdge('urgent', 'note', 'false'),
          wfEdge('page', 'done'),
          wfEdge('note', 'done'),
        ],
      },
    ],
    [
      'Lead enrichment pipeline',
      'For each new lead: enrich with AI, POST to the CRM.',
      {
        nodes: [
          wfNode('start', 'start', 'New leads', 0, 0),
          wfNode('each', 'for_each', 'Each lead', 0, 130, { items: '{{ input.leads }}', max: 50 }),
          wfNode('enrich', 'prompt', 'Enrich', 0, 260, { targetId: 'prm_3', input: { input: '{{ item }}' } }),
          wfNode('crm', 'http', 'Save to CRM', 0, 390, {
            method: 'POST',
            url: 'https://crm.example.com/api/leads',
            headers: [],
            body: '{{ steps.enrich.output }}',
            timeoutSeconds: 30,
          }),
          wfNode('done', 'end', 'Done', 260, 130, { output: '{{ steps.each.output }}' }),
        ],
        edges: [
          wfEdge('start', 'each'),
          wfEdge('each', 'enrich', 'body'),
          wfEdge('enrich', 'crm'),
          wfEdge('each', 'done', 'done'),
        ],
      },
    ],
    [
      'Content repurposing',
      'Turn a blog post into social snippets, in parallel.',
      {
        nodes: [
          wfNode('start', 'start', 'Blog post', 0, 0),
          wfNode('fan', 'parallel', 'In parallel', 0, 130),
          wfNode('short', 'prompt', 'Short post', -150, 260, {
            targetId: 'prm_4',
            input: { input: '{{ input.post }}' },
          }),
          wfNode('thread', 'prompt', 'Thread', 150, 260, {
            targetId: 'prm_5',
            input: { input: '{{ input.post }}' },
          }),
          wfNode('join', 'join', 'Both ready', 0, 390, { mode: 'all' }),
          wfNode('done', 'end', 'Done', 0, 520, { output: '{{ steps.join.output }}' }),
        ],
        edges: [
          wfEdge('start', 'fan'),
          wfEdge('fan', 'short', 'branch'),
          wfEdge('fan', 'thread', 'branch'),
          wfEdge('short', 'join'),
          wfEdge('thread', 'join'),
          wfEdge('join', 'done'),
        ],
      },
    ],
    [
      'Draft: invoice reminders',
      'Work in progress.',
      {
        nodes: [
          wfNode('start', 'start', 'Start', 0, 0),
          wfNode('wait', 'delay', 'Wait a day', 0, 130, { seconds: 86_400 }),
          wfNode('done', 'end', 'Done', 0, 260),
        ],
        edges: [wfEdge('start', 'wait'), wfEdge('wait', 'done')],
      },
    ],
  ];
}

/** Per-node steps of a mock workflow run: all succeed, or the third node fails (the run overlay shows them). */
function workflowRunSteps(
  graphIndex: number,
  status: RunDetail['status'],
  started: number,
): RunDetail['workflowSteps'] {
  const graph = mockWorkflowGraphs()[graphIndex]?.[2];
  if (!graph) return [];
  const failed = status === 'failed' || status === 'timed_out';
  const running = status === 'running';
  const at = (ms: number) => new Date(started + ms).toISOString();
  const steps: RunDetail['workflowSteps'] = [];
  graph.nodes.forEach((node, i) => {
    let state: RunDetail['workflowSteps'][number]['status'] | null = 'succeeded';
    if (graphIndex === 1 && node.id === 'note') state = 'skipped';
    else if (failed) state = i === 2 ? 'failed' : i > 2 ? 'skipped' : 'succeeded';
    else if (running) state = i === 2 ? 'running' : i > 2 ? null : 'succeeded';
    else if (status === 'cancelled' || status === 'queued')
      state = i < 2 && status === 'cancelled' ? 'succeeded' : null;
    if (state === null) return;
    const duration = 120 + i * 340;
    const finished = state === 'succeeded' || state === 'failed';
    steps.push({
      key: node.id,
      nodeId: node.id,
      type: node.type,
      label: node.label,
      status: state,
      exit:
        state === 'succeeded' && node.type !== 'end' ? (node.type === 'condition' ? 'true' : 'next') : null,
      attempt: state === 'skipped' ? 0 : 1,
      startedAt: state === 'skipped' ? null : at(i * 500),
      finishedAt: finished ? at(i * 500 + duration) : null,
      durationMs: finished ? duration : null,
      resumeAt: null,
      input: node.type === 'notify' ? { channel: 'webhook', url: node.config.url } : null,
      output: state === 'succeeded' ? (node.type === 'condition' ? true : { ok: true }) : null,
      error: state === 'failed' ? 'HTTP 503 from crm.example.com' : null,
    });
  });
  return steps;
}
