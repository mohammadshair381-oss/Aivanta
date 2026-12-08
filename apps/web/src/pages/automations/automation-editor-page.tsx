// /automations/new and /automations/:id/edit: everything an automation needs, on one page. Saving
// an existing automation changes it in place (same schedule slot history, same post history).
import { zodResolver } from '@hookform/resolvers/zod';
import type { AutomationDetail } from '@aivanta/shared';
import { LockIcon, PlusIcon, Trash2Icon } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  Controller,
  type UseFormReturn,
  useFieldArray,
  useForm,
  useFormState,
  useWatch,
} from 'react-hook-form';
import { Link, useNavigate, useParams } from 'react-router';
import { toast } from 'sonner';
import { SelectField, SwitchField, TextField } from '@/components/common/form-fields';
import { PageHeader } from '@/components/common/page-header';
import { EmptyState, ErrorState, PageSkeleton } from '@/components/common/states';
import { UnsavedChangesGuard } from '@/components/common/unsaved-changes-guard';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { FieldGroup } from '@/components/ui/field';
import {
  useAutomation,
  useCreateAutomation,
  usePublishingAccounts,
  useUpdateAutomation,
} from '@/lib/api/automation-hooks';
import { ApiRequestError, describeError } from '@/lib/api/client';
import { useProviders } from '@/lib/api/hooks';
import { usePermissions } from '@/lib/permissions';
import { ModelPicker } from '@/pages/providers/model-picker';
import { SchedulePreview } from '@/pages/triggers/wizard/schedule-preview';
import {
  API_FIELD,
  type AutomationFormValues,
  automationFormSchema,
  emptyAutomationForm,
  formFromAutomation,
  inputFromForm,
  previewSchedule,
} from './automation-form';
import { ScheduleBuilder } from '@/components/common/schedule-builder';
import { TimezoneField } from '@/components/common/time-fields';

type Form = UseFormReturn<AutomationFormValues>;

const MISFIRE_OPTIONS = [
  { value: 'fire_once', label: 'Publish one late post, skip older ones' },
  { value: 'skip', label: 'Skip it and wait for the next time' },
] as const;
const DESIGN_OPTIONS = [
  { value: 'none', label: 'Text only' },
  { value: 'image_urls', label: 'One of my images with each post' },
] as const;

function applyApiError(form: Form, error: unknown) {
  if (error instanceof ApiRequestError && Array.isArray(error.details)) {
    const issues = error.details as Array<{ path: string; message: string }>;
    for (const issue of issues) {
      const path = issue.path.replace(/^body\./, '');
      const field = API_FIELD[path] ?? (path.startsWith('schedule.slots') ? 'slots' : null);
      if (field) form.setError(field, { message: issue.message });
    }
    toast.error(issues.map((issue) => issue.message).join('; '));
    return;
  }
  toast.error(describeError(error));
}

function GroupsEditor({ form }: { form: Form }) {
  const groups = useFieldArray({ control: form.control, name: 'groups' });
  return (
    <div className="space-y-3">
      {groups.fields.length === 0 ? (
        <p className="text-sm text-muted-foreground">No groups yet.</p>
      ) : (
        <ul className="space-y-3" aria-label="Groups">
          {groups.fields.map((group, index) => (
            <li
              key={group.id}
              className="grid gap-3 sm:grid-cols-[minmax(0,14rem)_minmax(0,1fr)_auto] sm:items-start"
            >
              <TextField
                control={form.control}
                name={`groups.${index}.name`}
                label="Group name"
                placeholder="Lahore Makers"
              />
              <TextField
                control={form.control}
                name={`groups.${index}.url`}
                label="Group link"
                type="url"
                placeholder="https://www.facebook.com/groups/…"
              />
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="sm:mt-6"
                aria-label={`Remove group ${index + 1}`}
                onClick={() => groups.remove(index)}
              >
                <Trash2Icon aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ul>
      )}
      <Button
        type="button"
        variant="outline"
        disabled={groups.fields.length >= 50}
        onClick={() => groups.append({ name: '', url: '' })}
      >
        <PlusIcon aria-hidden="true" />
        Add a group
      </Button>
    </div>
  );
}

function Editor({ automation }: { automation: AutomationDetail | null }) {
  const navigate = useNavigate();
  const providers = useProviders();
  const accounts = usePublishingAccounts();
  const create = useCreateAutomation();
  const update = useUpdateAutomation();
  const form = useForm<AutomationFormValues>({
    resolver: zodResolver(automationFormSchema),
    defaultValues: automation ? formFromAutomation(automation) : emptyAutomationForm(),
  });
  const { isDirty, isSubmitting, errors } = useFormState({ control: form.control });
  const [slots, timezone, misfirePolicy, connectionId, designMode] = useWatch({
    control: form.control,
    name: ['slots', 'timezone', 'misfirePolicy', 'connectionId', 'designMode'],
  });
  // Leaving after a save happens in an effect, once the unsaved-changes guard has stood down.
  const [redirectTo, setRedirectTo] = useState<string | null>(null);
  useEffect(() => {
    if (redirectTo) void navigate(redirectTo);
  }, [redirectTo, navigate]);

  const save = (activate: boolean) =>
    form.handleSubmit(async (values) => {
      try {
        const body = inputFromForm(values, activate);
        const saved = automation
          ? await update.mutateAsync({ id: automation.id, body })
          : await create.mutateAsync(body);
        toast.success(
          automation
            ? 'Changes saved'
            : activate
              ? `${saved.name} is running`
              : `${saved.name} saved as a draft`,
        );
        setRedirectTo(`/automations/${saved.id}`);
      } catch (error) {
        applyApiError(form, error);
      }
    })();

  const providerOptions = (providers.data?.items ?? [])
    .filter((p) => p.enabled || p.id === connectionId)
    .map((p) => ({ value: p.id, label: p.name }));
  const accountOptions = (accounts.data?.items ?? []).map((a) => ({
    value: a.id,
    label: a.pageName ? `${a.name} (${a.pageName})` : a.name,
  }));

  return (
    <form
      noValidate
      className="space-y-6"
      onSubmit={(event) => {
        event.preventDefault();
        void save(false);
      }}
    >
      <UnsavedChangesGuard when={isDirty && !redirectTo} />
      <PageHeader
        title={automation ? `Edit ${automation.name}` : 'New automation'}
        description={
          automation
            ? 'Changes apply from the next post. The schedule, history and status stay with this automation.'
            : 'Set it up once. A new post is written and published at every time you choose, until you stop it.'
        }
      />
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>What to post about</CardTitle>
              <CardDescription>
                Saved once and used for every post. Each post takes a new angle and avoids repeating earlier
                ones.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <FieldGroup>
                <TextField control={form.control} name="name" label="Name" placeholder="Daily shop posts" />
                <TextField
                  control={form.control}
                  name="source"
                  label="Content source"
                  multiline
                  rows={6}
                  placeholder="What you sell or talk about, the facts posts may use, links, opening hours…"
                  description="Posts use only what is written here. The more detail, the more variety."
                />
                <div className="grid gap-4 sm:grid-cols-2">
                  <TextField control={form.control} name="category" label="Category" placeholder="Optional" />
                  <TextField control={form.control} name="language" label="Language" />
                  <TextField control={form.control} name="tone" label="Tone" placeholder="Friendly, plain" />
                  <TextField
                    control={form.control}
                    name="audience"
                    label="Audience"
                    placeholder="Who the posts are for"
                  />
                </div>
                <TextField
                  control={form.control}
                  name="instructions"
                  label="Extra instructions"
                  multiline
                  rows={2}
                  placeholder="Always end with a question. Never mention prices."
                />
                <TextField
                  control={form.control}
                  name="hashtagCount"
                  label="Hashtags per post"
                  type="number"
                  inputMode="numeric"
                  className="max-w-40"
                />
              </FieldGroup>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>When to post</CardTitle>
              <CardDescription>
                Add a row for each time of day. Each row can have its own days. A paused row stays here but
                does not post.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <FieldGroup>
                <Controller
                  control={form.control}
                  name="slots"
                  render={({ field }) => (
                    <ScheduleBuilder
                      slots={field.value}
                      onChange={(next) => field.onChange(next)}
                      label="Posting times"
                    />
                  )}
                />
                {(errors.slots?.message ?? errors.slots?.root?.message) ? (
                  <p role="alert" className="text-sm text-destructive">
                    {errors.slots?.message ?? errors.slots?.root?.message}
                  </p>
                ) : null}
                <TimezoneField
                  control={form.control}
                  name="timezone"
                  label="Timezone"
                  description="The times above are in this timezone. Daylight-saving changes are handled for you."
                />
                <SelectField
                  control={form.control}
                  name="misfirePolicy"
                  label="If a time is missed"
                  options={MISFIRE_OPTIONS}
                  description="For example while the server was switched off."
                />
              </FieldGroup>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Who writes and where it goes</CardTitle>
            </CardHeader>
            <CardContent>
              <FieldGroup>
                <SelectField
                  control={form.control}
                  name="connectionId"
                  label="AI provider"
                  options={providerOptions}
                  placeholder={providers.isPending ? 'Loading…' : 'Choose a provider'}
                  description={
                    providerOptions.length === 0 && !providers.isPending ? (
                      <>
                        No provider is connected yet. <Link to="/providers">Connect one</Link>, for example
                        Anthropic (Claude).
                      </>
                    ) : undefined
                  }
                />
                <Controller
                  control={form.control}
                  name="model"
                  render={({ field, fieldState }) => (
                    <ModelPicker
                      label="Model"
                      connectionId={connectionId || undefined}
                      value={field.value}
                      onChange={field.onChange}
                      onBlur={field.onBlur}
                      error={fieldState.error}
                      placeholder="Leave empty to use the provider’s default model"
                    />
                  )}
                />
                <SelectField
                  control={form.control}
                  name="accountId"
                  label="Publish to"
                  options={accountOptions}
                  placeholder={accounts.isPending ? 'Loading…' : 'Choose a Facebook Page'}
                  description={
                    accountOptions.length === 0 && !accounts.isPending ? (
                      <>
                        No Page is connected yet.{' '}
                        <Link to="/automations/accounts">Connect a Facebook Page</Link>.
                      </>
                    ) : undefined
                  }
                />
                <SelectField
                  control={form.control}
                  name="designMode"
                  label="Design"
                  options={DESIGN_OPTIONS}
                />
                {designMode === 'image_urls' ? (
                  <TextField
                    control={form.control}
                    name="imageUrlsText"
                    label="Image links"
                    multiline
                    rows={4}
                    placeholder="https://…/design-1.png"
                    description="One https:// link per line, for example designs exported from Canva. Posts use them in turn."
                  />
                ) : null}
                <SwitchField
                  control={form.control}
                  name="approvalRequired"
                  label="Ask me before publishing"
                  description="Each post waits on this page until someone approves it."
                />
              </FieldGroup>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Groups to share in by hand</CardTitle>
              <CardDescription>
                Facebook does not allow posting to groups automatically. After each post you get a checklist
                with the post’s link and these groups, to share it yourself.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <GroupsEditor form={form} />
            </CardContent>
          </Card>
        </div>

        <div className="space-y-4 xl:sticky xl:top-4 xl:self-start">
          <SchedulePreview schedule={previewSchedule({ slots, timezone, misfirePolicy })} />
          <div className="flex flex-wrap gap-2">
            {automation ? (
              <Button type="submit" disabled={isSubmitting}>
                Save changes
              </Button>
            ) : (
              <>
                <Button type="button" disabled={isSubmitting} onClick={() => void save(true)}>
                  Save and start
                </Button>
                <Button type="submit" variant="outline" disabled={isSubmitting}>
                  Save as draft
                </Button>
              </>
            )}
            <Button type="button" variant="ghost" asChild>
              <Link to={automation ? `/automations/${automation.id}` : '/automations'}>Cancel</Link>
            </Button>
          </div>
        </div>
      </div>
    </form>
  );
}

export function AutomationEditorPage() {
  const { automationId } = useParams();
  const { data, isPending, error, refetch } = useAutomation(automationId);
  const { canEdit, role } = usePermissions();

  if (role && !canEdit) {
    return (
      <>
        <PageHeader title={automationId ? 'Edit automation' : 'New automation'} />
        <EmptyState
          icon={LockIcon}
          title="Viewers can’t change automations"
          description="Ask an admin for the editor role to create or edit automations."
          action={
            <Button variant="outline" asChild>
              <Link to="/automations">Back to automations</Link>
            </Button>
          }
        />
      </>
    );
  }
  if (automationId && error) {
    return (
      <>
        <PageHeader title="Edit automation" />
        <ErrorState title="Could not load this automation" error={error} onRetry={() => void refetch()} />
      </>
    );
  }
  if (automationId && isPending) return <PageSkeleton />;
  return <Editor key={data?.id ?? 'new'} automation={data ?? null} />;
}

export { AutomationEditorPage as Component };
