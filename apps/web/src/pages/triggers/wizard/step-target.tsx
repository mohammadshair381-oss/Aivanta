// Step 2: the prompt this trigger runs, and whether it follows new versions or stays pinned.
import { type UseFormReturn, Controller, useWatch } from 'react-hook-form';
import { Link } from 'react-router';
import { SelectField } from '@/components/common/form-fields';
import { FieldGroup } from '@/components/ui/field';
import { usePrompts } from '@/lib/api/hooks';
import { formatRelative } from '@/lib/format';
import { ChoiceCards } from './choice-cards';
import type { TriggerFormValues } from './trigger-form';
import { useTargetVariables } from './use-target-variables';

export function StepTarget({ form }: { form: UseFormReturn<TriggerFormValues> }) {
  const { control } = form;
  const [promptId, versionPolicy, pinnedVersion] = useWatch({
    control,
    name: ['promptId', 'versionPolicy', 'pinnedVersion'],
  });
  const prompts = usePrompts();
  const options = (prompts.data?.items ?? [])
    .filter((p) => !p.archived || p.id === promptId)
    .map((p) => ({ value: p.id, label: p.name }));
  const { prompt, variables } = useTargetVariables(promptId, versionPolicy, pinnedVersion);

  return (
    <FieldGroup>
      <SelectField
        control={control}
        name="promptId"
        label="Prompt"
        options={options}
        placeholder={
          prompts.isPending ? 'Loading prompts…' : options.length ? 'Choose a prompt' : 'No prompts yet'
        }
        description={
          options.length || prompts.isPending ? (
            'Browser tasks and workflows can be run once they are available.'
          ) : (
            <>
              <Link to="/prompts/new" className="underline underline-offset-4">
                Create a prompt
              </Link>{' '}
              first, then come back.
            </>
          )
        }
      />
      {prompt ? (
        <div className="rounded-lg border p-3 text-sm">
          <p className="font-medium">{prompt.name}</p>
          {prompt.description ? <p className="text-muted-foreground">{prompt.description}</p> : null}
          <p className="mt-1 text-xs text-muted-foreground">
            Version {prompt.latestVersion}, updated {formatRelative(prompt.updatedAt)}
            {variables ? `. ${variables.length} variable${variables.length === 1 ? '' : 's'}` : ''}
          </p>
        </div>
      ) : null}
      <Controller
        control={control}
        name="versionPolicy"
        render={({ field }) => (
          <ChoiceCards
            legend="Version"
            value={field.value}
            onChange={field.onChange}
            disabled={!prompt}
            choices={[
              {
                value: 'latest',
                label: 'Always the latest',
                description: 'Saving a new prompt version changes what runs.',
              },
              {
                value: 'pinned',
                label: 'A pinned version',
                description: 'Keeps running the same version until you change it here.',
              },
            ]}
          />
        )}
      />
      {versionPolicy === 'pinned' && prompt ? (
        <SelectField
          control={control}
          name="pinnedVersion"
          label="Pinned version"
          placeholder="Choose a version"
          options={prompt.versions.map((v) => ({
            value: String(v.version),
            label: `Version ${v.version}${v.note ? `: ${v.note}` : ''}`,
          }))}
        />
      ) : null}
    </FieldGroup>
  );
}
