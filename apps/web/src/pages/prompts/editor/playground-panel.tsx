// Playground (P5-06…P5-08): fill in variable values, preview the rendered prompt without calling
// AI, run it on the selected connection, and inspect output, tokens, cost, latency and JSON checks.
import {
  type PlaygroundRun,
  type PromptSnapshot,
  type PromptVariable,
  type RenderPreview,
  formatMicroUsd,
} from '@triggerx/shared';
import { CircleCheckIcon, CircleXIcon, EyeIcon, PlayIcon } from 'lucide-react';
import { useId, useState } from 'react';
import { toast } from 'sonner';
import { JsonViewer } from '@/components/common/json-viewer';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { ApiRequestError, describeError } from '@/lib/api/client';
import { usePlaygroundRuns, useRenderPreview, useRunPlayground } from '@/lib/api/prompt-hooks';
import { formatDuration, formatNumber, formatRelative } from '@/lib/format';
import { cn } from '@/lib/utils';
import { ERROR_CATEGORY_LABELS } from '@/pages/providers/provider-meta';

type RawValues = Record<string, string>;

/** Form text → typed values (the server coerces numbers and booleans; JSON is parsed here). */
function toValues(
  variables: PromptVariable[],
  raw: RawValues,
): { values: Record<string, unknown>; problems: string[] } {
  const values: Record<string, unknown> = {};
  const problems: string[] = [];
  for (const v of variables) {
    const text = raw[v.name] ?? '';
    if (text === '') continue;
    if (v.type === 'json') {
      try {
        values[v.name] = JSON.parse(text) as unknown;
      } catch {
        problems.push(`${v.name} is not valid JSON`);
      }
    } else values[v.name] = text;
  }
  return { values, problems };
}

function ValueInput({
  variable,
  value,
  onChange,
}: {
  variable: PromptVariable;
  value: string;
  onChange: (v: string) => void;
}) {
  const id = useId();
  const label = `${variable.name}${variable.required ? ' *' : ''}`;
  const hint =
    variable.description ||
    (variable.defaultValue !== null ? `Default: ${variable.defaultValue}` : variable.type);
  let control;
  if (variable.type === 'enum' || variable.type === 'boolean') {
    const options = variable.type === 'boolean' ? ['true', 'false'] : variable.options;
    control = (
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger id={id} className="w-full">
          <SelectValue
            placeholder={variable.defaultValue ? `Default: ${variable.defaultValue}` : 'Choose…'}
          />
        </SelectTrigger>
        <SelectContent>
          {options.map((o) => (
            <SelectItem key={o} value={o}>
              {o}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    );
  } else if (variable.type === 'json' || variable.type === 'string') {
    control = (
      <Textarea
        id={id}
        value={value}
        rows={variable.type === 'json' ? 4 : 2}
        onChange={(e) => onChange(e.target.value)}
        placeholder={variable.defaultValue ?? ''}
        className={variable.type === 'json' ? 'font-mono text-xs' : undefined}
      />
    );
  } else {
    control = (
      <Input
        id={id}
        value={value}
        inputMode="decimal"
        onChange={(e) => onChange(e.target.value)}
        placeholder={variable.defaultValue ?? ''}
      />
    );
  }
  return (
    <div className="space-y-1">
      <Label htmlFor={id} className="font-mono">
        {label}
      </Label>
      {control}
      <p className="text-xs text-muted-foreground">{hint}</p>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="font-medium tabular-nums">{value}</dd>
    </div>
  );
}

export function RunResult({ run }: { run: PlaygroundRun }) {
  let parsed: unknown = undefined;
  if (run.jsonValidation && run.output) {
    try {
      parsed = JSON.parse(run.output.replace(/^\s*```(?:json)?\s*\n|\n?```\s*$/g, ''));
    } catch {
      parsed = undefined;
    }
  }
  return (
    <div className="space-y-4" aria-label="Run result">
      {run.error ? (
        <div role="alert" className="flex gap-2 rounded-md bg-destructive/10 p-3 text-sm text-destructive">
          <CircleXIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          <div>
            <p className="font-medium">{ERROR_CATEGORY_LABELS[run.error.category]}</p>
            <p className="break-words">{run.error.message}</p>
          </div>
        </div>
      ) : null}
      <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
        <Stat
          label="Tokens in / out"
          value={`${formatNumber(run.usage.inputTokens)} / ${formatNumber(run.usage.outputTokens)}`}
        />
        <Stat label="Cost (estimate)" value={formatMicroUsd(run.costMicroUsd)} />
        <Stat label="Latency" value={formatDuration(run.latencyMs)} />
        <Stat label="Model" value={run.model} />
      </dl>
      {run.jsonValidation ? (
        <div
          className={cn(
            'rounded-md p-3 text-sm',
            run.jsonValidation.valid
              ? 'bg-emerald-500/10 text-emerald-900 dark:text-emerald-200'
              : 'bg-destructive/10 text-destructive',
          )}
        >
          <p className="flex items-center gap-2 font-medium">
            {run.jsonValidation.valid ? (
              <CircleCheckIcon aria-hidden="true" className="size-4" />
            ) : (
              <CircleXIcon aria-hidden="true" className="size-4" />
            )}
            {run.jsonValidation.valid
              ? 'Output matches the JSON Schema'
              : 'Output does not match the JSON Schema'}
          </p>
          {run.jsonValidation.errors.length ? (
            <ul className="mt-1 list-disc pl-6">
              {run.jsonValidation.errors.map((e) => (
                <li key={`${e.path}:${e.message}`}>
                  <code>{e.path || '(root)'}</code> {e.message}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
      {parsed !== undefined ? (
        <JsonViewer value={parsed} label="Output" />
      ) : run.output ? (
        <pre className="max-h-96 overflow-auto rounded-md bg-muted p-3 text-sm whitespace-pre-wrap break-words">
          {run.output}
        </pre>
      ) : null}
    </div>
  );
}

export function PlaygroundPanel({
  promptId,
  baseVersion,
  getContent,
  variables,
  canRun,
}: {
  promptId: string;
  baseVersion: number;
  /** The editor's current content (unsaved changes included). */
  getContent: () => PromptSnapshot;
  /** Current variable definitions (reactive). */
  variables: PromptVariable[];
  canRun: boolean;
}) {
  const [raw, setRaw] = useState<RawValues>({});
  const [preview, setPreview] = useState<RenderPreview | null>(null);
  const [selected, setSelected] = useState<PlaygroundRun | null>(null);
  const renderPreview = useRenderPreview();
  const runPlayground = useRunPlayground(promptId);
  const runs = usePlaygroundRuns(promptId);

  const collect = () => {
    const { values, problems } = toValues(variables, raw);
    if (problems.length) {
      toast.error(problems.join('; '));
      return null;
    }
    return values;
  };

  const onPreview = () => {
    const values = collect();
    if (!values) return;
    const { systemPrompt, template } = getContent();
    renderPreview.mutate(
      { content: { systemPrompt, template, variables }, values },
      { onSuccess: setPreview, onError: (e) => toast.error(describeError(e)) },
    );
  };

  const onRun = () => {
    const values = collect();
    if (!values) return;
    const { name: _n, description: _d, tags: _t, ...content } = getContent();
    runPlayground.mutate(
      { content, values, baseVersion },
      {
        onSuccess: (run) => {
          setSelected(run);
          if (run.error) toast.error(`Run failed: ${ERROR_CATEGORY_LABELS[run.error.category]}`);
        },
        onError: (error) => {
          const details =
            error instanceof ApiRequestError && Array.isArray(error.details)
              ? (error.details as Array<{ message: string }>)
              : [];
          toast.error(details.length ? details.map((d) => d.message).join('; ') : describeError(error));
        },
      },
    );
  };

  const shown = selected ?? runs.data?.items[0] ?? null;

  return (
    <div className="grid gap-6 lg:grid-cols-5">
      <Card className="lg:col-span-2">
        <CardHeader>
          <CardTitle>Values</CardTitle>
          <CardDescription>Runs the editor content as it is now, including unsaved changes.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {variables.length === 0 ? (
            <p className="text-sm text-muted-foreground">This prompt has no variables.</p>
          ) : null}
          {variables.map((v) => (
            <ValueInput
              key={v.name}
              variable={v}
              value={raw[v.name] ?? ''}
              onChange={(text) => setRaw((r) => ({ ...r, [v.name]: text }))}
            />
          ))}
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" onClick={onPreview} disabled={renderPreview.isPending}>
              <EyeIcon aria-hidden="true" />
              Preview
            </Button>
            {canRun ? (
              <Button type="button" onClick={onRun} disabled={runPlayground.isPending}>
                <PlayIcon aria-hidden="true" />
                {runPlayground.isPending ? 'Running…' : 'Run'}
              </Button>
            ) : null}
          </div>
          {canRun ? (
            <p className="text-xs text-muted-foreground">
              Running calls the provider and may cost money. Limit: 60 s.
            </p>
          ) : null}
        </CardContent>
      </Card>
      <div className="space-y-6 lg:col-span-3">
        {preview ? (
          <Card>
            <CardHeader>
              <CardTitle>Rendered prompt</CardTitle>
              <CardDescription>Exactly what would be sent. No AI was called.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3" aria-label="Rendered prompt">
              {preview.errors.length ? (
                <ul
                  role="alert"
                  className="list-disc rounded-md bg-destructive/10 p-3 pl-7 text-sm text-destructive"
                >
                  {preview.errors.map((e) => (
                    <li key={e.message}>{e.message}</li>
                  ))}
                </ul>
              ) : null}
              {preview.system ? (
                <div>
                  <p className="mb-1 text-xs font-medium text-muted-foreground">System</p>
                  <pre className="rounded-md bg-muted p-3 text-sm whitespace-pre-wrap break-words">
                    {preview.system}
                  </pre>
                </div>
              ) : null}
              <div>
                <p className="mb-1 text-xs font-medium text-muted-foreground">User</p>
                <pre className="max-h-80 overflow-auto rounded-md bg-muted p-3 text-sm whitespace-pre-wrap break-words">
                  {preview.user}
                </pre>
              </div>
            </CardContent>
          </Card>
        ) : null}
        <Card>
          <CardHeader>
            <CardTitle>Output</CardTitle>
          </CardHeader>
          <CardContent>
            {shown ? (
              <RunResult run={shown} />
            ) : (
              <p className="text-sm text-muted-foreground">Run the prompt to see the output here.</p>
            )}
          </CardContent>
        </Card>
        {runs.data?.items.length ? (
          <Card>
            <CardHeader>
              <CardTitle>Recent runs</CardTitle>
              <CardDescription>The last 20 playground runs of this prompt.</CardDescription>
            </CardHeader>
            <CardContent>
              <ul className="divide-y" aria-label="Recent playground runs">
                {runs.data.items.map((run) => (
                  <li key={run.id}>
                    <button
                      type="button"
                      onClick={() => setSelected(run)}
                      aria-current={shown?.id === run.id || undefined}
                      className="flex w-full flex-wrap items-center justify-between gap-2 px-1 py-2 text-left text-sm hover:bg-muted/50 aria-[current]:bg-muted"
                    >
                      <span className="min-w-0 truncate">
                        {run.model} · {run.author}
                      </span>
                      <span className="flex items-center gap-2 text-xs text-muted-foreground">
                        {run.error ? (
                          <Badge variant="destructive">Failed</Badge>
                        ) : (
                          <Badge variant="secondary">OK</Badge>
                        )}
                        <time dateTime={run.createdAt}>{formatRelative(run.createdAt)}</time>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        ) : null}
      </div>
    </div>
  );
}
