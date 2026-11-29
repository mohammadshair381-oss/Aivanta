import { parseTemplate } from '@triggerx/core/template';
import { useMemo } from 'react';
import { Controller, type Control, useWatch } from 'react-hook-form';
import { CodeEditor } from '@/components/common/code-editor';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field';
import type { PromptFormValues } from './prompt-form';

function SyntaxProblems({ source, label }: { source: string; label: string }) {
  const errors = useMemo(() => parseTemplate(source).errors, [source]);
  if (errors.length === 0) return null;
  return (
    <ul className="space-y-1 text-sm text-destructive" aria-label={`${label} problems`}>
      {errors.map((e) => (
        <li key={`${e.line}:${e.column}:${e.message}`}>
          Line {e.line}, column {e.column}: {e.message}
        </li>
      ))}
    </ul>
  );
}

export function TemplatePanel({
  control,
  readOnly,
}: {
  control: Control<PromptFormValues>;
  readOnly: boolean;
}) {
  const [systemPrompt, template] = useWatch({ control, name: ['systemPrompt', 'template'] });
  return (
    <Card>
      <CardHeader>
        <CardTitle>Template</CardTitle>
        <CardDescription>
          Insert values with <code>{'{{ name }}'}</code>, nested data with{' '}
          <code>{'{{ customer.name }}'}</code>, and filters: <code>upper</code>, <code>lower</code>,{' '}
          <code>trim</code>, <code>json</code>, <code>{'default("…")'}</code>. Write <code>{'\\{{'}</code> for
          literal braces.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <FieldGroup>
          <Controller
            control={control}
            name="systemPrompt"
            render={({ field, fieldState }) => (
              <Field data-invalid={fieldState.invalid || undefined}>
                <FieldLabel>System prompt</FieldLabel>
                <CodeEditor
                  value={field.value}
                  onChange={field.onChange}
                  language="template"
                  label="System prompt"
                  minHeight="5rem"
                  readOnly={readOnly}
                />
                <FieldDescription>Optional instructions sent as the system message.</FieldDescription>
                <SyntaxProblems source={systemPrompt} label="System prompt" />
                <FieldError errors={[fieldState.error]} />
              </Field>
            )}
          />
          <Controller
            control={control}
            name="template"
            render={({ field, fieldState }) => (
              <Field data-invalid={fieldState.invalid || undefined}>
                <FieldLabel>Prompt template</FieldLabel>
                <CodeEditor
                  value={field.value}
                  onChange={field.onChange}
                  language="template"
                  label="Prompt template"
                  minHeight="14rem"
                  readOnly={readOnly}
                />
                <SyntaxProblems source={template} label="Template" />
                <FieldError errors={[fieldState.error]} />
              </Field>
            )}
          />
        </FieldGroup>
      </CardContent>
    </Card>
  );
}
