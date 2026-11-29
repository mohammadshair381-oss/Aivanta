// Model settings (P5-04): connection, model, parameters and output format with JSON Schema.
import { PROVIDER_LABELS, outputFormatSchema } from '@triggerx/shared';
import { Controller, type Control, useWatch } from 'react-hook-form';
import { CodeEditor } from '@/components/common/code-editor';
import { SelectField, TextField } from '@/components/common/form-fields';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field';
import { useProviders } from '@/lib/api/hooks';
import { ModelPicker } from '@/pages/providers/model-picker';
import { NO_CONNECTION, type PromptFormValues } from './prompt-form';

const FORMAT_LABELS = { text: 'Text', markdown: 'Markdown', json: 'JSON' } as const;

export function SettingsPanel({
  control,
  readOnly,
}: {
  control: Control<PromptFormValues>;
  readOnly: boolean;
}) {
  const providers = useProviders();
  const [connectionId, outputFormat] = useWatch({ control, name: ['connectionId', 'outputFormat'] });
  const connection = providers.data?.items.find((p) => p.id === connectionId);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Model</CardTitle>
      </CardHeader>
      <CardContent>
        <fieldset disabled={readOnly} className="contents">
          <FieldGroup>
            <SelectField
              control={control}
              name="connectionId"
              label="Provider connection"
              placeholder="No connection"
              options={[
                { value: NO_CONNECTION, label: 'No connection' },
                ...(providers.data?.items ?? []).map((p) => ({
                  value: p.id,
                  label: `${p.name} (${PROVIDER_LABELS[p.type]})${p.enabled ? '' : ' — disabled'}`,
                })),
              ]}
              description="Needed to run the prompt in the playground or from a trigger."
            />
            <Controller
              control={control}
              name="model"
              render={({ field, fieldState }) => (
                <ModelPicker
                  // Model listing is for editors; viewers just see the saved value.
                  connectionId={!readOnly && connection ? connection.id : undefined}
                  value={field.value}
                  onChange={field.onChange}
                  onBlur={field.onBlur}
                  error={fieldState.error}
                  label="Model"
                  placeholder={
                    connection?.defaultModel ? `Connection default: ${connection.defaultModel}` : 'Model ID'
                  }
                />
              )}
            />
            <div className="grid grid-cols-3 gap-3">
              <TextField control={control} name="temperature" label="Temperature" placeholder="0–2" />
              <TextField control={control} name="maxTokens" label="Max tokens" placeholder="Default" />
              <TextField control={control} name="topP" label="Top P" placeholder="0–1" />
            </div>
            <SelectField
              control={control}
              name="outputFormat"
              label="Output format"
              options={outputFormatSchema.options.map((value) => ({ value, label: FORMAT_LABELS[value] }))}
            />
            {outputFormat === 'json' ? (
              <Controller
                control={control}
                name="jsonSchemaText"
                render={({ field, fieldState }) => (
                  <Field data-invalid={fieldState.invalid || undefined}>
                    <FieldLabel>JSON Schema</FieldLabel>
                    <CodeEditor
                      value={field.value}
                      onChange={field.onChange}
                      language="json"
                      label="JSON Schema"
                      minHeight="8rem"
                      readOnly={readOnly}
                    />
                    <FieldDescription>
                      Output is checked against this schema. Leave empty to only require valid JSON.
                    </FieldDescription>
                    <FieldError errors={[fieldState.error]} />
                  </Field>
                )}
              />
            ) : null}
          </FieldGroup>
        </fieldset>
      </CardContent>
    </Card>
  );
}
