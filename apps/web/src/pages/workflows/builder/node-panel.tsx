// Settings of the selected node (P10-02, P10-06): what it does, its retries, time limit and
// continue-on-error. Templates use {{ input… }}, {{ steps.<id>.output… }}, {{ vars… }},
// {{ item }} / {{ index }} inside loops, and {{ secrets.NAME }}.
import { CONDITION_OPERATORS_UI, type WorkflowNodeType } from './panel-options';
import { PlusIcon, Trash2Icon } from 'lucide-react';
import { useId } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { useBrowserTask, useBrowserTasks, usePrompt, usePrompts } from '@/lib/api/hooks';
import { NODE_INFO, type WorkflowNodeDto } from './graph-model';

const TEMPLATE_HINT = 'Use {{ input.x }}, {{ steps.<id>.output }}, {{ vars.x }} or {{ secrets.NAME }}.';

interface FieldProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  hint?: string;
  mono?: boolean;
  multiline?: boolean;
  placeholder?: string;
  type?: string;
  disabled?: boolean;
}

function Field({ label, value, onChange, hint, mono, multiline, placeholder, type, disabled }: FieldProps) {
  const id = useId();
  const className = mono ? 'font-mono text-xs' : undefined;
  return (
    <div className="space-y-1">
      <Label htmlFor={id}>{label}</Label>
      {multiline ? (
        <Textarea
          id={id}
          rows={3}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className={className}
          placeholder={placeholder}
          disabled={disabled}
        />
      ) : (
        <Input
          id={id}
          type={type}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className={className}
          placeholder={placeholder}
          disabled={disabled}
        />
      )}
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

function Choice({
  label,
  value,
  options,
  onChange,
  disabled,
}: {
  label: string;
  value: string;
  options: Array<{ value: string; label: string }>;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className="space-y-1">
      <Label htmlFor={id}>{label}</Label>
      <Select value={value} onValueChange={onChange} disabled={disabled}>
        <SelectTrigger id={id} className="w-full">
          <SelectValue placeholder="Choose…" />
        </SelectTrigger>
        <SelectContent>
          {options.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

const text = (v: unknown) => (v === undefined || v === null ? '' : String(v));

/** Input values for the chosen prompt or browser task, one template per variable. */
function TargetFields({
  node,
  set,
  disabled,
}: {
  node: WorkflowNodeDto;
  set: (patch: Record<string, unknown>) => void;
  disabled: boolean;
}) {
  const isPrompt = node.type === 'prompt';
  const prompts = usePrompts();
  const tasks = useBrowserTasks();
  const targetId = text(node.config.targetId);
  const prompt = usePrompt(isPrompt && targetId ? targetId : undefined);
  const task = useBrowserTask(!isPrompt && targetId ? targetId : undefined);
  const list = isPrompt ? prompts.data?.items : tasks.data?.items;
  const variables = (isPrompt ? prompt.data?.variables : task.data?.variables) ?? [];
  const input = (node.config.input as Record<string, string> | undefined) ?? {};
  return (
    <>
      <Choice
        label={isPrompt ? 'Prompt' : 'Browser task'}
        value={targetId}
        disabled={disabled}
        options={(list ?? []).map((t) => ({ value: t.id, label: t.name }))}
        onChange={(value) => set({ targetId: value, input: {} })}
      />
      {variables.map((v) => (
        <Field
          key={v.name}
          label={`Input: ${v.name}${v.required ? '' : ' (optional)'}`}
          value={input[v.name] ?? ''}
          mono
          disabled={disabled}
          placeholder={v.required ? '{{ input.text }}' : 'Leave empty for the default'}
          onChange={(value) => {
            const next = { ...input, [v.name]: value };
            if (!value) delete next[v.name];
            set({ input: next });
          }}
        />
      ))}
      {targetId && variables.length === 0 ? (
        <p className="text-xs text-muted-foreground">It takes no input.</p>
      ) : null}
    </>
  );
}

function HeaderList({
  value,
  onChange,
  disabled,
}: {
  value: unknown;
  onChange: (v: unknown) => void;
  disabled: boolean;
}) {
  const headers = Array.isArray(value) ? (value as Array<{ name: string; value: string }>) : [];
  return (
    <div className="space-y-2">
      <p className="text-sm font-medium">Headers</p>
      {headers.map((h, i) => (
        <div key={i} className="flex items-center gap-2">
          <Input
            aria-label={`Header ${i + 1} name`}
            value={h.name}
            disabled={disabled}
            className="font-mono text-xs"
            onChange={(e) => onChange(headers.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))}
          />
          <Input
            aria-label={`Header ${i + 1} value`}
            value={h.value}
            disabled={disabled}
            className="font-mono text-xs"
            onChange={(e) => onChange(headers.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))}
          />
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={`Remove header ${i + 1}`}
            disabled={disabled}
            onClick={() => onChange(headers.filter((_, j) => j !== i))}
          >
            <Trash2Icon aria-hidden="true" />
          </Button>
        </div>
      ))}
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={disabled}
        onClick={() => onChange([...headers, { name: '', value: '' }])}
      >
        <PlusIcon aria-hidden="true" />
        Add header
      </Button>
    </div>
  );
}

function TypeFields({
  node,
  set,
  disabled,
}: {
  node: WorkflowNodeDto;
  set: (patch: Record<string, unknown>) => void;
  disabled: boolean;
}) {
  const c = node.config;
  const field = (key: string, label: string, extra: Partial<FieldProps> = {}) => (
    <Field
      label={label}
      value={text(c[key])}
      onChange={(value) => set({ [key]: value })}
      disabled={disabled}
      mono
      {...extra}
    />
  );
  switch (node.type as WorkflowNodeType) {
    case 'start':
      return (
        <p className="text-sm text-muted-foreground">
          The run begins here. Its input is available as {'{{ input }}'}.
        </p>
      );
    case 'prompt':
    case 'browser_task':
      return <TargetFields node={node} set={set} disabled={disabled} />;
    case 'http':
      return (
        <>
          <Choice
            label="Method"
            value={text(c.method) || 'GET'}
            disabled={disabled}
            options={['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((m) => ({ value: m, label: m }))}
            onChange={(value) => set({ method: value })}
          />
          {field('url', 'URL', { hint: 'Private addresses need Settings → Network.' })}
          <HeaderList value={c.headers} disabled={disabled} onChange={(headers) => set({ headers })} />
          {field('body', 'Body', { multiline: true, hint: TEMPLATE_HINT })}
          {field('timeoutSeconds', 'Time limit (s)', { mono: false, type: 'number' })}
        </>
      );
    case 'transform':
      return (
        <>
          {field('template', 'Template', { multiline: true, hint: TEMPLATE_HINT })}
          <Choice
            label="Result"
            value={text(c.format) || 'text'}
            disabled={disabled}
            options={[
              { value: 'text', label: 'Text' },
              { value: 'json', label: 'JSON (parsed)' },
            ]}
            onChange={(value) => set({ format: value })}
          />
        </>
      );
    case 'condition':
      return (
        <>
          {field('left', 'Value', { hint: 'e.g. {{ steps.classify.output.urgency }}' })}
          <Choice
            label="Comparison"
            value={text(c.operator) || 'equals'}
            disabled={disabled}
            options={CONDITION_OPERATORS_UI}
            onChange={(value) => set({ operator: value })}
          />
          {['is_empty', 'is_not_empty'].includes(text(c.operator)) ? null : field('right', 'Compared with')}
        </>
      );
    case 'switch':
      return (
        <>
          {field('value', 'Value')}
          <Field
            label="Cases"
            value={(Array.isArray(c.cases) ? (c.cases as unknown[]).map(String) : []).join(', ')}
            disabled={disabled}
            hint="Comma-separated. Each case gets its own exit; anything else takes “default”."
            onChange={(value) =>
              set({
                cases: [
                  ...new Set(
                    value
                      .split(',')
                      .map((s) => s.trim())
                      .filter(Boolean),
                  ),
                ],
              })
            }
          />
        </>
      );
    case 'for_each':
      return (
        <>
          {field('items', 'Items', {
            hint: 'A list, e.g. {{ input.rows }}. Inside the loop use {{ item }} and {{ index }}.',
          })}
          {field('max', 'At most', {
            mono: false,
            type: 'number',
            hint: '1 to 100 items; the rest are ignored.',
          })}
          <p className="text-xs text-muted-foreground">
            Connect the steps to repeat to the “each” exit, and what follows the loop to “done”.
          </p>
        </>
      );
    case 'parallel':
      return (
        <p className="text-sm text-muted-foreground">Every path leaving this node starts at the same time.</p>
      );
    case 'join':
      return (
        <Choice
          label="Continue when"
          value={text(c.mode) || 'all'}
          disabled={disabled}
          options={[
            { value: 'all', label: 'All paths have arrived' },
            { value: 'any', label: 'The first path arrives' },
          ]}
          onChange={(value) => set({ mode: value })}
        />
      );
    case 'delay':
      return field('seconds', 'Wait (seconds)', {
        mono: false,
        type: 'number',
        hint: 'Up to 30 days. Long waits do not keep a worker busy.',
      });
    case 'set_variable':
      return (
        <>
          {field('name', 'Variable name', { hint: 'Later steps read it as {{ vars.name }}.' })}
          {field('value', 'Value', { hint: TEMPLATE_HINT })}
        </>
      );
    case 'notify':
      return (
        <>
          <Choice
            label="Send"
            value={text(c.channel) || 'webhook'}
            disabled={disabled}
            options={[
              { value: 'webhook', label: 'A webhook (POST)' },
              { value: 'email', label: 'An email' },
            ]}
            onChange={(value) => set({ channel: value })}
          />
          {c.channel === 'email' ? (
            <>
              {field('to', 'To', { hint: 'Addresses separated by commas. Uses Settings → Email.' })}
              {field('subject', 'Subject')}
              {field('body', 'Message', { multiline: true, hint: TEMPLATE_HINT })}
            </>
          ) : (
            <>
              {field('url', 'URL')}
              {field('body', 'Body', { multiline: true, hint: 'Empty sends the run ID as JSON.' })}
            </>
          )}
        </>
      );
    case 'end':
      return field('output', 'Output', {
        multiline: true,
        hint: 'What the run returns, e.g. {{ steps.summary.output }}.',
      });
  }
}

export function NodePanel({
  node,
  onChange,
  readOnly,
}: {
  node: WorkflowNodeDto;
  onChange: (node: WorkflowNodeDto) => void;
  readOnly: boolean;
}) {
  const set = (patch: Record<string, unknown>) => onChange({ ...node, config: { ...node.config, ...patch } });
  const canRetry = !['start', 'end', 'parallel', 'join', 'delay', 'condition', 'switch', 'for_each'].includes(
    node.type,
  );
  const continueId = useId();
  return (
    <div className="space-y-4">
      <div>
        <p className="text-sm font-medium">{NODE_INFO[node.type].label}</p>
        <p className="text-xs text-muted-foreground">{NODE_INFO[node.type].hint}</p>
        {NODE_INFO[node.type].sideEffect ? (
          <p className="mt-2 rounded-md border border-amber-500/40 bg-amber-500/5 p-2 text-xs">
            This step acts outside TriggerX. After a crash or retry it can run more than once; requests carry
            a stable Idempotency-Key so receivers can ignore repeats.
          </p>
        ) : null}
      </div>
      <Field
        label="Name"
        value={node.label}
        disabled={readOnly}
        onChange={(label) => onChange({ ...node, label })}
      />
      <Field
        label="ID"
        value={node.id}
        disabled
        mono
        hint="Refer to its result as {{ steps.<ID>.output }}."
        onChange={() => undefined}
      />
      <TypeFields node={node} set={set} disabled={readOnly} />
      {canRetry ? (
        <div className="space-y-3 border-t pt-3">
          <div className="grid grid-cols-2 gap-2">
            <Field
              label="Retries"
              type="number"
              value={String(node.retries)}
              disabled={readOnly}
              onChange={(v) => onChange({ ...node, retries: Math.max(0, Math.min(10, Number(v) || 0)) })}
            />
            <Field
              label="Time limit (s)"
              type="number"
              value={node.timeoutSeconds === null ? '' : String(node.timeoutSeconds)}
              placeholder="None"
              disabled={readOnly}
              onChange={(v) =>
                onChange({ ...node, timeoutSeconds: v ? Math.max(1, Math.min(3_600, Number(v) || 1)) : null })
              }
            />
          </div>
          <div className="flex items-center justify-between gap-2">
            <Label htmlFor={continueId} className="font-normal">
              Continue if it fails
            </Label>
            <Switch
              id={continueId}
              checked={node.continueOnError}
              disabled={readOnly}
              onCheckedChange={(continueOnError) => onChange({ ...node, continueOnError })}
            />
          </div>
          <p className="text-xs text-muted-foreground">Or connect its red side exit to handle the error.</p>
        </div>
      ) : null}
    </div>
  );
}
