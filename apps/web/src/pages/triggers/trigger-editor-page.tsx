import { zodResolver } from '@hookform/resolvers/zod';
import { type TriggerDetail, targetTypeSchema, triggerTypeSchema } from '@triggerx/shared';
import { CopyIcon, SaveIcon } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { Link, useParams } from 'react-router';
import { toast } from 'sonner';
import { z } from 'zod';
import { SelectField, SwitchField, TextField } from '@/components/common/form-fields';
import { PageHeader } from '@/components/common/page-header';
import { ErrorState, PageSkeleton } from '@/components/common/states';
import { StatusBadge } from '@/components/common/status-badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { FieldGroup } from '@/components/ui/field';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useBrowserTasks, usePrompts, useTrigger, useWorkflows } from '@/lib/api/hooks';
import { TARGET_TYPE_LABELS, TRIGGER_TYPE_LABELS, formatRelative } from '@/lib/format';

const triggerFormSchema = z
  .object({
    name: z.string().trim().min(1, 'Name is required').max(100, 'Name must be at most 100 characters'),
    description: z.string().max(500, 'Description must be at most 500 characters'),
    type: triggerTypeSchema,
    targetType: targetTypeSchema,
    targetId: z.string().min(1, 'Choose what this trigger runs'),
    cron: z.string().trim(),
    timezone: z.string().trim(),
    enabled: z.boolean(),
  })
  .superRefine((value, ctx) => {
    if (value.type !== 'schedule') return;
    const fields = value.cron.split(/\s+/).filter(Boolean).length;
    if (fields !== 5 && fields !== 6) {
      ctx.addIssue({
        code: 'custom',
        path: ['cron'],
        message: 'Enter a cron expression with 5 or 6 fields, e.g. "30 7 * * 1-5"',
      });
    }
    if (!value.timezone)
      ctx.addIssue({ code: 'custom', path: ['timezone'], message: 'Timezone is required' });
  });

type TriggerForm = z.infer<typeof triggerFormSchema>;

const EMPTY: TriggerForm = {
  name: '',
  description: '',
  type: 'schedule',
  targetType: 'prompt',
  targetId: '',
  cron: '0 9 * * 1-5',
  timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  enabled: true,
};

function toForm(trigger: TriggerDetail): TriggerForm {
  return {
    name: trigger.name,
    description: trigger.description,
    type: trigger.type,
    targetType: trigger.target.type,
    targetId: trigger.target.id,
    cron: trigger.schedule?.cron ?? '',
    timezone: trigger.schedule?.timezone ?? EMPTY.timezone,
    enabled: trigger.enabled,
  };
}

export function TriggerEditorPage() {
  const { triggerId } = useParams();
  const isNew = !triggerId;
  const { data: trigger, isPending, error, refetch } = useTrigger(triggerId);
  const prompts = usePrompts();
  const browserTasks = useBrowserTasks();
  const workflows = useWorkflows();

  const form = useForm<TriggerForm>({ resolver: zodResolver(triggerFormSchema), defaultValues: EMPTY });
  const { control, handleSubmit, reset, setValue, formState } = form;
  const [type, targetType] = useWatch({ control, name: ['type', 'targetType'] });

  // The selected target belongs to a target type; clear it when the user switches type
  // (but not when an existing trigger is loaded into the form).
  const previousTargetType = useRef(targetType);
  useEffect(() => {
    if (trigger) {
      previousTargetType.current = trigger.target.type;
      reset(toForm(trigger));
    }
  }, [trigger, reset]);
  useEffect(() => {
    if (previousTargetType.current !== targetType) {
      previousTargetType.current = targetType;
      setValue('targetId', '');
    }
  }, [targetType, setValue]);

  const targetOptions = (
    targetType === 'prompt'
      ? (prompts.data?.items.filter((p) => !p.archived) ?? [])
      : targetType === 'browser_task'
        ? (browserTasks.data?.items ?? [])
        : (workflows.data?.items ?? [])
  ).map((item) => ({ value: item.id, label: item.name }));

  if (!isNew && error) {
    return (
      <>
        <PageHeader title="Trigger" />
        <ErrorState title="Could not load this trigger" error={error} onRetry={() => void refetch()} />
      </>
    );
  }
  if (!isNew && isPending) return <PageSkeleton />;

  const onSubmit = handleSubmit((values) => {
    toast.success(isNew ? `Trigger "${values.name}" created` : `Trigger "${values.name}" saved`);
    reset(values);
  });

  const editor = (
    <form onSubmit={onSubmit} noValidate className="grid gap-6 lg:grid-cols-3">
      <div className="space-y-6 lg:col-span-2">
        <Card>
          <CardHeader>
            <CardTitle>Basics</CardTitle>
          </CardHeader>
          <CardContent>
            <FieldGroup>
              <TextField control={control} name="name" label="Name" placeholder="Morning news briefing" />
              <TextField control={control} name="description" label="Description" multiline rows={3} />
              <SwitchField
                control={control}
                name="enabled"
                label="Enabled"
                description="Disabled triggers never fire."
              />
            </FieldGroup>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>When</CardTitle>
            <CardDescription>What makes this trigger fire.</CardDescription>
          </CardHeader>
          <CardContent>
            <FieldGroup>
              <SelectField
                control={control}
                name="type"
                label="Trigger type"
                options={triggerTypeSchema.options.map((value) => ({
                  value,
                  label: TRIGGER_TYPE_LABELS[value],
                }))}
              />
              {type === 'schedule' ? (
                <div className="grid gap-4 sm:grid-cols-2">
                  <TextField
                    control={control}
                    name="cron"
                    label="Cron expression"
                    description="Minute hour day month weekday"
                  />
                  <TextField control={control} name="timezone" label="Timezone" placeholder="Europe/Berlin" />
                </div>
              ) : null}
              {type === 'webhook' ? (
                <p className="text-sm text-muted-foreground">
                  A unique webhook URL and secret are generated when the trigger is saved.
                </p>
              ) : null}
              {type === 'event' ? (
                <p className="text-sm text-muted-foreground">
                  Fires when another trigger’s run succeeds, fails or completes.
                </p>
              ) : null}
            </FieldGroup>
          </CardContent>
        </Card>
      </div>

      <div className="space-y-6">
        <Card>
          <CardHeader>
            <CardTitle>What</CardTitle>
            <CardDescription>The automation this trigger runs.</CardDescription>
          </CardHeader>
          <CardContent>
            <FieldGroup>
              <SelectField
                control={control}
                name="targetType"
                label="Target type"
                options={targetTypeSchema.options.map((value) => ({
                  value,
                  label: TARGET_TYPE_LABELS[value],
                }))}
              />
              <SelectField
                control={control}
                name="targetId"
                label="Target"
                options={targetOptions}
                placeholder="Choose a target"
              />
            </FieldGroup>
          </CardContent>
        </Card>
        <div className="flex gap-2">
          <Button type="submit" disabled={formState.isSubmitting}>
            <SaveIcon aria-hidden="true" />
            {isNew ? 'Create trigger' : 'Save changes'}
          </Button>
          <Button variant="outline" asChild>
            <Link to="/triggers">Cancel</Link>
          </Button>
        </div>
      </div>
    </form>
  );

  return (
    <>
      <PageHeader
        title={isNew ? 'New trigger' : (trigger?.name ?? 'Trigger')}
        description={isNew ? 'Define when and what runs.' : trigger?.description}
      />
      {isNew || !trigger ? (
        editor
      ) : (
        <Tabs defaultValue="configuration">
          <TabsList>
            <TabsTrigger value="configuration">Configuration</TabsTrigger>
            <TabsTrigger value="runs">Recent runs</TabsTrigger>
            {trigger.webhookUrl ? <TabsTrigger value="webhook">Webhook</TabsTrigger> : null}
          </TabsList>
          <TabsContent value="configuration" className="pt-2">
            {editor}
          </TabsContent>
          <TabsContent value="runs" className="pt-2">
            {trigger.recentRuns.length === 0 ? (
              <p className="text-sm text-muted-foreground">This trigger has not run yet.</p>
            ) : (
              <ul className="divide-y rounded-lg border">
                {trigger.recentRuns.map((run) => (
                  <li key={run.id} className="flex items-center justify-between gap-2 p-3">
                    <Link
                      to={`/runs/${run.id}`}
                      className="font-mono text-sm underline-offset-4 hover:underline"
                    >
                      {run.id}
                    </Link>
                    <span className="flex items-center gap-3 text-sm text-muted-foreground">
                      {formatRelative(run.createdAt)}
                      <StatusBadge status={run.status} />
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </TabsContent>
          {trigger.webhookUrl ? (
            <TabsContent value="webhook" className="space-y-3 pt-2">
              <p className="text-sm text-muted-foreground">
                Send a POST request with a JSON body to fire this trigger.
              </p>
              <div className="flex items-center gap-2">
                <code className="flex-1 overflow-x-auto rounded-md border bg-muted/40 px-3 py-2 text-sm">
                  {trigger.webhookUrl}
                </code>
                <Button
                  variant="outline"
                  size="icon"
                  aria-label="Copy webhook URL"
                  onClick={async () => {
                    await navigator.clipboard?.writeText(trigger.webhookUrl ?? '');
                    toast.success('Webhook URL copied');
                  }}
                >
                  <CopyIcon aria-hidden="true" />
                </Button>
              </div>
              <pre
                tabIndex={0}
                aria-label="Example request"
                className="overflow-x-auto rounded-md border bg-muted/40 p-3 text-xs"
              >
                {`curl -X POST "${trigger.webhookUrl}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"body": "Hello from my app"}'`}
              </pre>
            </TabsContent>
          ) : null}
        </Tabs>
      )}
    </>
  );
}

export { TriggerEditorPage as Component };
