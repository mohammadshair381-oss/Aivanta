// /triggers/new and /triggers/:id/edit: the wizard, for editors and admins.
import { Link, Navigate, useParams } from 'react-router';
import { PageHeader } from '@/components/common/page-header';
import { EmptyState, ErrorState, PageSkeleton } from '@/components/common/states';
import { Button } from '@/components/ui/button';
import { useTrigger } from '@/lib/api/hooks';
import { usePermissions } from '@/lib/permissions';
import { LockIcon } from 'lucide-react';
import { TriggerWizard } from './wizard/trigger-wizard';

export function TriggerWizardPage() {
  const { triggerId } = useParams();
  const { data: trigger, isPending, error, refetch } = useTrigger(triggerId);
  const { canEdit, role } = usePermissions();
  const title = triggerId ? `Edit ${trigger?.name ?? 'trigger'}` : 'New trigger';

  if (role && !canEdit) {
    return (
      <>
        <PageHeader title={title} />
        <EmptyState
          icon={LockIcon}
          title="Viewers can’t change triggers"
          description="Ask an admin for the editor role to create or edit triggers."
          action={
            <Button variant="outline" asChild>
              <Link to="/triggers">Back to triggers</Link>
            </Button>
          }
        />
      </>
    );
  }
  if (triggerId && error) {
    return (
      <>
        <PageHeader title="Edit trigger" />
        <ErrorState title="Could not load this trigger" error={error} onRetry={() => void refetch()} />
      </>
    );
  }
  if (triggerId && isPending) return <PageSkeleton />;
  // An automation's trigger is edited with the automation (its schedule and settings live there).
  if (trigger?.target.type === 'social_post') {
    return <Navigate to={`/automations/${trigger.target.id}/edit`} replace />;
  }

  return (
    <>
      <PageHeader
        title={title}
        description={
          triggerId ? undefined : 'Choose when it runs and what it runs. You can change everything later.'
        }
      />
      <TriggerWizard key={trigger?.id ?? 'new'} trigger={trigger ?? null} />
    </>
  );
}

export { TriggerWizardPage as Component };
