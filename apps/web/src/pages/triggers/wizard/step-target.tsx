// Step 2: what the trigger runs (a prompt, a browser task or a workflow), and whether it follows new
// versions or stays on a pinned one.
import { BotIcon, GlobeIcon, WorkflowIcon } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { type UseFormReturn, Controller, useWatch } from 'react-hook-form';
import { Link } from 'react-router';
import { SelectField } from '@/components/common/form-fields';
import { FieldGroup } from '@/components/ui/field';
import { useBrowserTasks, usePrompts, useWorkflows } from '@/lib/api/hooks';
import { formatRelative } from '@/lib/format';
import { ChoiceCards } from './choice-cards';
import type { TriggerFormValues } from './trigger-form';
import { useTargetVariables } from './use-target-variables';

export function StepTarget({ form }: { form: UseFormReturn<TriggerFormValues> }) {
  const { control } = form;
  const [targetType, promptId, versionPolicy, pinnedVersion] = useWatch({
    control,
    name: ['targetType', 'promptId', 'versionPolicy', 'pinnedVersion'],
  });
  const isPrompt = targetType === 'prompt';
  const prompts = usePrompts();
  const tasks = useBrowserTasks();
  const workflows = useWorkflows();
  const list = isPrompt ? prompts : targetType === 'workflow' ? workflows : tasks;
  const options = (list.data?.items ?? [])
    .filter((item) => !item.archived || item.id === promptId)
    .map((item) => ({ value: item.id, label: item.name }));
  const { prompt: target, variables } = useTargetVariables(
    promptId,
    versionPolicy,
    pinnedVersion,
    targetType,
  );

  // Switching between prompts and browser tasks clears the choice (but not when a trigger loads).
  const previousType = useRef(targetType);
  useEffect(() => {
    if (previousType.current === targetType) return;
    previousType.current = targetType;
    form.setValue('promptId', '', { shouldDirty: true });
    form.setValue('pinnedVersion', '');
    form.setValue('inputs', []);
  }, [targetType, form]);

  const noun = isPrompt ? 'prompt' : targetType === 'workflow' ? 'workflow' : 'browser task';
  return (
    <FieldGroup>
      <Controller
        control={control}
        name="targetType"
        render={({ field }) => (
          <ChoiceCards
            legend="Run"
            value={field.value}
            onChange={field.onChange}
            choices={[
              {
                value: 'prompt',
                label: 'A prompt',
                description: 'Ask an AI model to write or answer something',
                icon: BotIcon,
              },
              {
                value: 'browser_task',
                label: 'A browser task',
                description: 'Open a website and work through steps',
                icon: GlobeIcon,
              },
              {
                value: 'workflow',
                label: 'A workflow',
                description: 'Several steps in a row: AI, browser, web requests and checks',
                icon: WorkflowIcon,
              },
            ]}
          />
        )}
      />
      <SelectField
        control={control}
        name="promptId"
        label={isPrompt ? 'Prompt' : targetType === 'workflow' ? 'Workflow' : 'Browser task'}
        options={options}
        placeholder={list.isPending ? 'Loading…' : options.length ? `Choose a ${noun}` : `No ${noun}s yet`}
        description={
          options.length || list.isPending ? undefined : (
            <>
              <Link
                to={isPrompt ? '/prompts/new' : '/browser-tasks/new'}
                className="underline underline-offset-4"
              >
                Create a {noun}
              </Link>{' '}
              first, then come back.
            </>
          )
        }
      />
      {target ? (
        <div className="rounded-lg border p-3 text-sm">
          <p className="font-medium">{target.name}</p>
          {target.description ? <p className="text-muted-foreground">{target.description}</p> : null}
          <p className="mt-1 text-xs text-muted-foreground">
            Version {target.latestVersion}, updated {formatRelative(target.updatedAt)}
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
            disabled={!target}
            choices={[
              {
                value: 'latest',
                label: 'Always the latest',
                description: `When you save a new version of the ${noun}, the new one runs`,
              },
              {
                value: 'pinned',
                label: 'A pinned version',
                description: 'Keeps running the same version until you change it here',
              },
            ]}
          />
        )}
      />
      {versionPolicy === 'pinned' && target ? (
        <SelectField
          control={control}
          name="pinnedVersion"
          label="Pinned version"
          placeholder="Choose a version"
          options={target.versions.map((v) => ({
            value: String(v.version),
            label: `Version ${v.version}${v.note ? `: ${v.note}` : ''}`,
          }))}
        />
      ) : null}
    </FieldGroup>
  );
}
