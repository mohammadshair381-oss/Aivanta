// Variables (P5-03): detected from the template as you type. Definitions you edit are kept; new
// variables get an inferred type; mismatches are listed as warnings.
import { analyzeVariables } from '@triggerx/core/template';
import { type PromptVariable, promptVariableTypeSchema } from '@triggerx/shared';
import { TriangleAlertIcon } from 'lucide-react';
import { useEffect, useId, useMemo } from 'react';
import { type UseFormReturn, useWatch } from 'react-hook-form';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import type { PromptFormValues } from './prompt-form';

/** Same set of variable names; order does not matter (stored order may differ from first use). */
const sameNames = (a: PromptVariable[], b: PromptVariable[]) => {
  const names = new Set(b.map((v) => v.name));
  return a.length === b.length && a.every((v) => names.has(v.name));
};

function VariableEditor({
  variable,
  onChange,
  readOnly,
  error,
}: {
  variable: PromptVariable;
  onChange: (next: PromptVariable) => void;
  readOnly: boolean;
  error?: string;
}) {
  const id = useId();
  const set = (patch: Partial<PromptVariable>) => onChange({ ...variable, ...patch });
  return (
    <li className="space-y-3 rounded-lg border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Badge variant="secondary" className="font-mono">
          {variable.name}
        </Badge>
        <div className="flex items-center gap-2">
          <Switch
            id={`${id}-required`}
            checked={variable.required}
            disabled={readOnly}
            onCheckedChange={(required) => set({ required })}
          />
          <Label htmlFor={`${id}-required`}>Required</Label>
        </div>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor={`${id}-type`}>Type</Label>
          <Select
            value={variable.type}
            onValueChange={(type) => set({ type: type as PromptVariable['type'] })}
            disabled={readOnly}
          >
            <SelectTrigger id={`${id}-type`} className="w-full" aria-label={`Type of ${variable.name}`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {promptVariableTypeSchema.options.map((type) => (
                <SelectItem key={type} value={type}>
                  {type}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label htmlFor={`${id}-default`}>Default</Label>
          <Input
            id={`${id}-default`}
            value={variable.defaultValue ?? ''}
            placeholder={variable.type === 'json' ? '{"key": "value"}' : 'none'}
            readOnly={readOnly}
            onChange={(e) => set({ defaultValue: e.target.value === '' ? null : e.target.value })}
          />
        </div>
      </div>
      {variable.type === 'enum' ? (
        <div className="space-y-1">
          <Label htmlFor={`${id}-options`}>Options (comma-separated)</Label>
          <Input
            id={`${id}-options`}
            defaultValue={variable.options.join(', ')}
            readOnly={readOnly}
            aria-invalid={error ? true : undefined}
            onBlur={(e) =>
              set({
                options: [
                  ...new Set(
                    e.target.value
                      .split(',')
                      .map((o) => o.trim())
                      .filter(Boolean),
                  ),
                ],
              })
            }
          />
          {error ? <p className="text-xs text-destructive">{error}</p> : null}
        </div>
      ) : null}
      <div className="space-y-1">
        <Label htmlFor={`${id}-description`}>Description</Label>
        <Input
          id={`${id}-description`}
          value={variable.description}
          readOnly={readOnly}
          maxLength={500}
          onChange={(e) => set({ description: e.target.value })}
        />
      </div>
    </li>
  );
}

export function VariablesPanel({
  form,
  readOnly,
}: {
  form: UseFormReturn<PromptFormValues>;
  readOnly: boolean;
}) {
  const [systemPrompt, template, variables] = useWatch({
    control: form.control,
    name: ['systemPrompt', 'template', 'variables'],
  });
  const analysis = useMemo(
    () => analyzeVariables([systemPrompt, template], variables),
    [systemPrompt, template, variables],
  );

  // Keep definitions in step with the template (without marking an unchanged form dirty).
  useEffect(() => {
    if (readOnly || analysis.errors.length > 0) return;
    if (!sameNames(analysis.definitions, variables)) {
      form.setValue('variables', analysis.definitions, { shouldDirty: true, shouldValidate: true });
    }
  }, [analysis, variables, form, readOnly]);

  const errors = form.formState.errors.variables;
  const update = (index: number, next: PromptVariable) => {
    const copy = [...variables];
    copy[index] = next;
    form.setValue('variables', copy, { shouldDirty: true, shouldValidate: true });
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Variables</CardTitle>
        <CardDescription>Detected from the template and system prompt as you type.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {analysis.warnings.length > 0 ? (
          <ul
            className="space-y-1 rounded-md bg-amber-500/10 p-3 text-sm text-amber-900 dark:text-amber-200"
            aria-label="Variable warnings"
          >
            {analysis.warnings.map((w) => (
              <li key={w.message} className="flex gap-2">
                <TriangleAlertIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                {w.message}
              </li>
            ))}
          </ul>
        ) : null}
        {variables.length === 0 ? (
          <p className="text-sm text-muted-foreground">No variables used.</p>
        ) : (
          <ul className="space-y-3" aria-label="Variable definitions">
            {variables.map((variable, index) => (
              <VariableEditor
                key={variable.name}
                variable={variable}
                readOnly={readOnly}
                error={
                  (errors as Array<{ options?: { message?: string } }> | undefined)?.[index]?.options?.message
                }
                onChange={(next) => update(index, next)}
              />
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
