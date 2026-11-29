// The step list (P9-11): drag a step by its handle to reorder (or use the move buttons from the
// keyboard), expand a step to edit it, add steps of any type.
import { BROWSER_STEP_TYPES, type BrowserStep } from '@triggerx/shared';
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronDownIcon,
  GripVerticalIcon,
  PlusIcon,
  Trash2Icon,
} from 'lucide-react';
import { useState } from 'react';
import { type UseFormReturn, useFieldArray, useFormState } from 'react-hook-form';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { cn } from '@/lib/utils';
import { StepFields } from './step-fields';
import { STEP_LABELS, type TaskFormValues, newStep } from './task-form';

function summary(step: BrowserStep): string {
  const sel =
    'selector' in step && step.selector
      ? `${step.selector.by === 'css' ? '' : `${step.selector.by}: `}${step.selector.value}`
      : '';
  switch (step.type) {
    case 'goto':
      return step.url;
    case 'fill':
    case 'select':
      return `${sel} ← ${step.value}`;
    case 'press':
      return step.key;
    case 'wait_for':
      return step.mode === 'time'
        ? `${step.ms ?? 0} ms`
        : step.mode === 'url'
          ? (step.url ?? '')
          : step.mode === 'network_idle'
            ? 'network idle'
            : sel;
    case 'extract':
    case 'for_each_element':
    case 'ai_extract':
      return `→ ${step.saveAs}`;
    case 'set_variable':
      return `${step.name} = ${step.value}`;
    default:
      return sel;
  }
}

export function StepsEditor({
  form,
  readOnly,
  prompts,
}: {
  form: UseFormReturn<TaskFormValues>;
  readOnly: boolean;
  prompts: Array<{ id: string; name: string }>;
}) {
  const { fields, append, remove, move } = useFieldArray({
    control: form.control,
    name: 'steps',
    keyName: 'key',
  });
  const { errors } = useFormState({ control: form.control, name: 'steps' });
  const [open, setOpen] = useState<string | null>(fields[0]?.id ?? null);
  const [dragging, setDragging] = useState<number | null>(null);
  const [adding, setAdding] = useState<BrowserStep['type']>('click');
  const values = form.getValues('steps');

  return (
    <div className="space-y-3">
      <ol aria-label="Steps" className="space-y-2">
        {fields.map((field, index) => {
          const step = values[index] ?? (field as unknown as BrowserStep);
          const expanded = open === field.id;
          const invalid = Boolean(errors.steps?.[index]);
          return (
            <li
              key={field.key}
              onDragOver={(e) => {
                if (dragging === null || readOnly) return;
                e.preventDefault();
                if (dragging !== index) {
                  move(dragging, index);
                  setDragging(index);
                }
              }}
              className={cn(
                'rounded-lg border bg-card',
                dragging === index && 'opacity-60',
                invalid && 'border-destructive',
              )}
            >
              <div className="flex items-center gap-2 p-2">
                {!readOnly ? (
                  <span
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.effectAllowed = 'move';
                      setDragging(index);
                    }}
                    onDragEnd={() => setDragging(null)}
                    className="cursor-grab text-muted-foreground"
                    title="Drag to reorder"
                    aria-hidden="true"
                  >
                    <GripVerticalIcon className="size-4" />
                  </span>
                ) : null}
                <span className="w-6 text-center text-sm tabular-nums text-muted-foreground">
                  {index + 1}
                </span>
                <button
                  type="button"
                  className="flex min-w-0 flex-1 items-center gap-2 text-left"
                  aria-expanded={expanded}
                  onClick={() => setOpen(expanded ? null : field.id)}
                >
                  <span className="text-sm font-medium">{step.label || STEP_LABELS[step.type]}</span>
                  <span className="truncate font-mono text-xs text-muted-foreground">{summary(step)}</span>
                  {invalid ? <Badge variant="destructive">Check this step</Badge> : null}
                  <ChevronDownIcon
                    aria-hidden="true"
                    className={cn('ml-auto size-4 shrink-0 transition-transform', expanded && 'rotate-180')}
                  />
                </button>
                {!readOnly ? (
                  <span className="flex shrink-0">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={`Move step ${index + 1} up`}
                      disabled={index === 0}
                      onClick={() => move(index, index - 1)}
                    >
                      <ArrowUpIcon aria-hidden="true" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={`Move step ${index + 1} down`}
                      disabled={index === fields.length - 1}
                      onClick={() => move(index, index + 1)}
                    >
                      <ArrowDownIcon aria-hidden="true" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={`Remove step ${index + 1}`}
                      onClick={() => remove(index)}
                    >
                      <Trash2Icon aria-hidden="true" />
                    </Button>
                  </span>
                ) : null}
              </div>
              {expanded ? (
                <fieldset disabled={readOnly} className="border-t p-3">
                  <legend className="sr-only">Step {index + 1}</legend>
                  <StepFields form={form} index={index} prompts={prompts} />
                </fieldset>
              ) : null}
            </li>
          );
        })}
      </ol>
      {fields.length === 0 ? (
        <p className="text-sm text-muted-foreground">No steps yet. The task only opens the start page.</p>
      ) : null}
      {!readOnly ? (
        <div className="flex flex-wrap items-center gap-2">
          <Select value={adding} onValueChange={(v) => setAdding(v as BrowserStep['type'])}>
            <SelectTrigger aria-label="Step type" className="w-56">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {BROWSER_STEP_TYPES.map((type) => (
                <SelectItem key={type} value={type}>
                  {STEP_LABELS[type]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            type="button"
            variant="outline"
            disabled={fields.length >= 100}
            onClick={() => {
              const step = newStep(adding);
              append(step);
              setOpen(step.id);
            }}
          >
            <PlusIcon aria-hidden="true" />
            Add step
          </Button>
        </div>
      ) : null}
    </div>
  );
}
