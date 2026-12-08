// The fields of one browser step (P9-03, P9-04), bound to `steps.<index>` of the editor form.
import type { BrowserStep, Selector } from '@aivanta/shared';
import { useId } from 'react';
import { Controller, type UseFormReturn, useWatch } from 'react-hook-form';
import { FieldError } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import type { TaskFormValues } from './task-form';

type Form = UseFormReturn<TaskFormValues>;
type Path = `steps.${number}.${string}`;

function Text({
  form,
  path,
  label,
  placeholder,
  hint,
  mono,
  multiline,
  numeric,
}: {
  form: Form;
  path: Path;
  label: string;
  placeholder?: string;
  hint?: string;
  mono?: boolean;
  multiline?: boolean;
  numeric?: boolean;
}) {
  const id = useId();
  return (
    <Controller
      control={form.control}
      name={path as never}
      render={({ field, fieldState }) => {
        const value = field.value === null || field.value === undefined ? '' : String(field.value);
        const onChange = (raw: string) =>
          field.onChange(numeric ? (raw.trim() === '' ? null : Number(raw)) : raw);
        return (
          <div className="min-w-0 space-y-1">
            <Label htmlFor={id}>{label}</Label>
            {multiline ? (
              <Textarea
                id={id}
                rows={2}
                value={value}
                onChange={(e) => onChange(e.target.value)}
                placeholder={placeholder}
                className={mono ? 'font-mono text-xs' : undefined}
                aria-invalid={fieldState.invalid || undefined}
              />
            ) : (
              <Input
                id={id}
                value={value}
                inputMode={numeric ? 'numeric' : undefined}
                onChange={(e) => onChange(e.target.value)}
                placeholder={placeholder}
                className={mono ? 'font-mono text-xs' : undefined}
                aria-invalid={fieldState.invalid || undefined}
              />
            )}
            {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
            <FieldError errors={[fieldState.error]} />
          </div>
        );
      }}
    />
  );
}

function Choice({
  form,
  path,
  label,
  options,
  numeric,
}: {
  form: Form;
  path: Path;
  label: string;
  options: ReadonlyArray<{ value: string; label: string }>;
  /** The field holds a number: Select reports option values as strings. */
  numeric?: boolean;
}) {
  const id = useId();
  return (
    <Controller
      control={form.control}
      name={path as never}
      render={({ field }) => (
        <div className="min-w-0 space-y-1">
          <Label htmlFor={id}>{label}</Label>
          <Select value={String(field.value)} onValueChange={(v) => field.onChange(numeric ? Number(v) : v)}>
            <SelectTrigger id={id} className="w-full">
              <SelectValue />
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
      )}
    />
  );
}

/** CSS, visible text, or an ARIA role plus accessible name (P9-04). */
function SelectorFields({ form, index, optional }: { form: Form; index: number; optional?: boolean }) {
  const path = `steps.${index}.selector` as const;
  const selector = useWatch({ control: form.control, name: path as never }) as Selector | null;
  if (optional && !selector) {
    return (
      <button
        type="button"
        className="text-left text-xs text-muted-foreground underline underline-offset-4"
        onClick={() =>
          form.setValue(path as never, { by: 'css', value: '', name: null } as never, { shouldDirty: true })
        }
      >
        Target an element
      </button>
    );
  }
  return (
    <div className="grid gap-3 sm:grid-cols-[9rem_minmax(0,1fr)_minmax(0,12rem)]">
      <Choice
        form={form}
        path={`${path}.by`}
        label="Find by"
        options={[
          { value: 'css', label: 'CSS selector' },
          { value: 'text', label: 'Visible text' },
          { value: 'role', label: 'Role' },
        ]}
      />
      <Text
        form={form}
        path={`${path}.value`}
        label={selector?.by === 'role' ? 'Role' : selector?.by === 'text' ? 'Text' : 'Selector'}
        placeholder={
          selector?.by === 'role' ? 'button' : selector?.by === 'text' ? 'Sign in' : '#login .submit'
        }
        mono={selector?.by === 'css'}
      />
      {selector?.by === 'role' ? (
        <Text form={form} path={`${path}.name`} label="Name" placeholder="Sign in" />
      ) : null}
    </div>
  );
}

function Toggle({ form, path, label }: { form: Form; path: Path; label: string }) {
  const id = useId();
  return (
    <Controller
      control={form.control}
      name={path as never}
      render={({ field }) => (
        <div className="flex items-center gap-2">
          <Switch id={id} checked={Boolean(field.value)} onCheckedChange={field.onChange} />
          <Label htmlFor={id}>{label}</Label>
        </div>
      )}
    />
  );
}

const TEMPLATE_HINT =
  'Use {{ name }} for inputs, {{ vars.name }} for values read earlier, {{ secrets.NAME }} for secrets.';

export function StepFields({
  form,
  index,
  prompts,
}: {
  form: Form;
  index: number;
  prompts: Array<{ id: string; name: string }>;
}) {
  const step = useWatch({ control: form.control, name: `steps.${index}` }) as BrowserStep;
  const p = (field: string) => `steps.${index}.${field}` as Path;
  const common = (
    <div className="grid gap-3 sm:grid-cols-3">
      <Text form={form} path={p('label')} label="Label" placeholder="Optional" />
      <Text form={form} path={p('timeoutMs')} label="Time limit (ms)" placeholder="Task default" numeric />
      <Choice
        form={form}
        path={p('retries')}
        label="Retries"
        options={[0, 1, 2, 3].map((n) => ({ value: String(n), label: n === 0 ? 'None' : String(n) }))}
        numeric
      />
    </div>
  );
  const body = (() => {
    switch (step.type) {
      case 'goto':
        return (
          <Text
            form={form}
            path={p('url')}
            label="URL"
            placeholder="https://shop.example.com/{{ page }}"
            hint={TEMPLATE_HINT}
            mono
          />
        );
      case 'click':
      case 'hover':
        return <SelectorFields form={form} index={index} />;
      case 'fill':
      case 'select':
        return (
          <>
            <SelectorFields form={form} index={index} />
            <Text
              form={form}
              path={p('value')}
              label={step.type === 'fill' ? 'Text' : 'Option value'}
              hint={TEMPLATE_HINT}
            />
          </>
        );
      case 'check':
        return (
          <>
            <SelectorFields form={form} index={index} />
            <Toggle form={form} path={p('checked')} label="Ticked" />
          </>
        );
      case 'press':
        return (
          <>
            <Text form={form} path={p('key')} label="Key" placeholder="Enter" />
            <SelectorFields form={form} index={index} optional />
          </>
        );
      case 'wait_for':
        return (
          <>
            <Choice
              form={form}
              path={p('mode')}
              label="Wait for"
              options={[
                { value: 'selector', label: 'An element to appear' },
                { value: 'url', label: 'The URL to contain' },
                { value: 'time', label: 'A fixed time' },
                { value: 'network_idle', label: 'The network to go quiet' },
              ]}
            />
            {step.mode === 'selector' ? <SelectorFields form={form} index={index} /> : null}
            {step.mode === 'url' ? <Text form={form} path={p('url')} label="URL contains" mono /> : null}
            {step.mode === 'time' ? <Text form={form} path={p('ms')} label="Milliseconds" numeric /> : null}
          </>
        );
      case 'scroll':
        return (
          <>
            <Choice
              form={form}
              path={p('to')}
              label="Scroll to"
              options={[
                { value: 'bottom', label: 'Bottom of the page' },
                { value: 'top', label: 'Top of the page' },
                { value: 'element', label: 'An element' },
              ]}
            />
            {step.to === 'element' ? <SelectorFields form={form} index={index} optional /> : null}
          </>
        );
      case 'extract':
        return (
          <>
            <SelectorFields form={form} index={index} />
            <div className="grid gap-3 sm:grid-cols-3">
              <Choice
                form={form}
                path={p('what')}
                label="Read"
                options={[
                  { value: 'text', label: 'Text' },
                  { value: 'attribute', label: 'An attribute' },
                  { value: 'html', label: 'HTML' },
                  { value: 'list', label: 'Text of every match' },
                  { value: 'table', label: 'A table as rows' },
                ]}
              />
              {step.what === 'attribute' ? (
                <Text form={form} path={p('attribute')} label="Attribute" placeholder="href" mono />
              ) : null}
              <Text
                form={form}
                path={p('saveAs')}
                label="Save as"
                mono
                hint="Available later as {{ vars.<name> }}"
              />
            </div>
          </>
        );
      case 'screenshot':
        return (
          <>
            <Choice
              form={form}
              path={p('target')}
              label="Capture"
              options={[
                { value: 'page', label: 'The page' },
                { value: 'element', label: 'One element' },
              ]}
            />
            {step.target === 'element' ? (
              <SelectorFields form={form} index={index} optional />
            ) : (
              <Toggle form={form} path={p('fullPage')} label="Whole page, not just the visible part" />
            )}
          </>
        );
      case 'assert':
        return (
          <>
            <Choice
              form={form}
              path={p('condition')}
              label="The page must"
              options={[
                { value: 'visible', label: 'Show an element' },
                { value: 'hidden', label: 'Not show an element' },
                { value: 'text_contains', label: 'Show text in an element' },
                { value: 'url_contains', label: 'Have a URL containing' },
              ]}
            />
            {step.condition !== 'url_contains' ? <SelectorFields form={form} index={index} optional /> : null}
            {step.condition === 'text_contains' || step.condition === 'url_contains' ? (
              <Text form={form} path={p('value')} label="Expected text" hint={TEMPLATE_HINT} />
            ) : null}
          </>
        );
      case 'set_variable':
        return (
          <div className="grid gap-3 sm:grid-cols-[12rem_minmax(0,1fr)]">
            <Text form={form} path={p('name')} label="Name" mono />
            <Text form={form} path={p('value')} label="Value" hint={TEMPLATE_HINT} />
          </div>
        );
      case 'for_each_element':
        return (
          <>
            <SelectorFields form={form} index={index} />
            <div className="grid gap-3 sm:grid-cols-2">
              <Text form={form} path={p('max')} label="At most" numeric hint="Items, up to 500." />
              <Text form={form} path={p('saveAs')} label="Save as" mono />
            </div>
            <ForEachFields form={form} index={index} />
          </>
        );
      case 'ai_extract':
        return (
          <>
            <Choice
              form={form}
              path={p('promptId')}
              label="Prompt (JSON output)"
              options={
                prompts.length
                  ? prompts.map((pr) => ({ value: pr.id, label: pr.name }))
                  : [{ value: '', label: 'No prompts yet' }]
              }
            />
            <div className="grid gap-3 sm:grid-cols-3">
              <Text form={form} path={p('inputVariable')} label="Prompt variable for the page text" mono />
              <Choice
                form={form}
                path={p('source')}
                label="Send"
                options={[
                  { value: 'page_text', label: 'All page text' },
                  { value: 'selector', label: 'One element’s text' },
                ]}
              />
              <Text form={form} path={p('saveAs')} label="Save as" mono />
            </div>
            {step.source === 'selector' ? <SelectorFields form={form} index={index} optional /> : null}
          </>
        );
    }
  })();
  return (
    <div className="space-y-3">
      {body}
      {common}
    </div>
  );
}

function ForEachFields({ form, index }: { form: Form; index: number }) {
  const fields = (useWatch({ control: form.control, name: `steps.${index}.fields` as never }) ??
    []) as Array<{ name: string }>;
  return (
    <fieldset className="space-y-2 rounded-md border p-3">
      <legend className="px-1 text-xs text-muted-foreground">For each item, read</legend>
      {fields.map((_, f) => (
        <div key={f} className="grid gap-2 sm:grid-cols-4">
          <Text form={form} path={`steps.${index}.fields.${f}.name`} label="Name" mono />
          <Text
            form={form}
            path={`steps.${index}.fields.${f}.selector`}
            label="Inside the item"
            placeholder="(the item itself)"
            mono
          />
          <Choice
            form={form}
            path={`steps.${index}.fields.${f}.what`}
            label="Read"
            options={[
              { value: 'text', label: 'Text' },
              { value: 'attribute', label: 'Attribute' },
            ]}
          />
          <Text
            form={form}
            path={`steps.${index}.fields.${f}.attribute`}
            label="Attribute"
            placeholder="href"
            mono
          />
        </div>
      ))}
      <button
        type="button"
        className="text-xs underline underline-offset-4"
        onClick={() =>
          form.setValue(
            `steps.${index}.fields` as never,
            [
              ...fields,
              { name: `field${fields.length + 1}`, selector: '', what: 'text', attribute: null },
            ] as never,
            { shouldDirty: true },
          )
        }
      >
        Add a field
      </button>
    </fieldset>
  );
}
