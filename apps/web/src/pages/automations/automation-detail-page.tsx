// One automation: what it posts about and when, what is coming up, every past execution with its
// status and link, and the controls (start, pause, stop, resume, post now, edit, delete).
import type { AutomationDetail, SocialPost } from '@aivanta/shared';
import { ExternalLinkIcon, HistoryIcon, PencilIcon, Trash2Icon, TriangleAlertIcon } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { DataTable, type DataTableColumn } from '@/components/common/data-table';
import { PageHeader } from '@/components/common/page-header';
import { EmptyState, ErrorState, PageSkeleton } from '@/components/common/states';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { useAutomation, useDeleteAutomation, useExecutions } from '@/lib/api/automation-hooks';
import { describeError } from '@/lib/api/client';
import { formatRelative } from '@/lib/format';
import { usePermissions } from '@/lib/permissions';
import { AutomationControls } from './automation-controls';
import { AutomationStatusBadge, PostStateBadge, formatInZone } from './automation-meta';
import { ExecutionSheet } from './execution-sheet';

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0 space-y-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-sm break-words">{children}</dd>
    </div>
  );
}

const NO_NEXT: Record<AutomationDetail['status'], string> = {
  draft: 'Not started yet',
  paused: 'Paused',
  stopped: 'Stopped',
  active: 'No active times',
};

function executionColumns(timezone: string, open: (post: SocialPost) => void): DataTableColumn<SocialPost>[] {
  return [
    {
      id: 'scheduled',
      header: 'Scheduled for',
      sortValue: (p) => Date.parse(p.scheduledFor ?? p.createdAt),
      cell: (p) => (
        <span className="tabular-nums">
          {p.scheduledFor ? formatInZone(p.scheduledFor, timezone) : 'Started by hand'}
        </span>
      ),
    },
    {
      id: 'started',
      header: 'Ran at',
      hideBelow: 'lg',
      cell: (p) => <span className="tabular-nums">{formatInZone(p.startedAt, timezone)}</span>,
    },
    {
      id: 'state',
      header: 'Status',
      sortValue: (p) => p.state,
      cell: (p) => <PostStateBadge state={p.state} />,
    },
    {
      id: 'post',
      header: 'Post',
      cell: (p) => (
        <div className="max-w-[9rem] min-w-0 sm:max-w-sm">
          <button
            type="button"
            className="text-left font-medium underline-offset-4 hover:underline"
            onClick={() => open(p)}
          >
            {p.content?.title || (p.content ? 'Untitled post' : 'Open details')}
          </button>
          <p className="truncate text-xs text-muted-foreground">
            {p.error ? p.error.message : (p.content?.caption ?? 'No text was written')}
          </p>
        </div>
      ),
    },
    {
      id: 'link',
      header: 'Link',
      hideBelow: 'sm',
      cell: (p) =>
        p.postUrl ? (
          <a
            href={p.postUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 underline underline-offset-4"
          >
            Open post
            <ExternalLinkIcon aria-hidden="true" className="size-3.5" />
          </a>
        ) : (
          <span className="text-muted-foreground">—</span>
        ),
    },
  ];
}

function History({ automation, canEdit }: { automation: AutomationDetail; canEdit: boolean }) {
  const executions = useExecutions(automation.id);
  const [openId, setOpenId] = useState<string | null>(null);
  const zone = automation.schedule.timezone;
  // Looked up from the live list, so the open sheet follows the post as it changes.
  const selected = executions.data?.items.find((post) => post.id === openId) ?? null;
  return (
    <>
      <DataTable
        caption={`Posts of ${automation.name}`}
        columns={executionColumns(zone, (post) => setOpenId(post.id))}
        data={executions.data?.items}
        getRowId={(p) => p.id}
        isLoading={executions.isPending}
        error={executions.error}
        onRetry={() => void executions.refetch()}
        initialSort={{ id: 'scheduled', direction: 'desc' }}
        empty={
          <EmptyState
            icon={HistoryIcon}
            title="No posts yet"
            description={
              automation.status === 'active'
                ? 'The first post appears here at the next scheduled time, or when you press Post now.'
                : 'Start the automation, or press Post now to write and publish one post.'
            }
          />
        }
      />
      <ExecutionSheet post={selected} timezone={zone} canEdit={canEdit} onClose={() => setOpenId(null)} />
    </>
  );
}

export function AutomationDetailPage() {
  const { automationId = '' } = useParams();
  const navigate = useNavigate();
  const { data: automation, isPending, error, refetch } = useAutomation(automationId);
  const remove = useDeleteAutomation();
  const { canEdit } = usePermissions();

  if (error) {
    return (
      <>
        <PageHeader title="Automation" />
        <ErrorState title="Could not load this automation" error={error} onRetry={() => void refetch()} />
      </>
    );
  }
  if (isPending) return <PageSkeleton />;

  const zone = automation.schedule.timezone;
  const waiting = automation.totals.awaitingApproval + automation.totals.needsVerification;
  return (
    <>
      <PageHeader
        title={automation.name}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <AutomationStatusBadge status={automation.status} />
            {automation.account
              ? `Publishes to ${automation.account.name}`
              : 'The publishing account was removed'}
            {automation.approvalRequired ? ', after approval' : ''}
          </span>
        }
        actions={
          canEdit ? (
            <>
              <AutomationControls automation={automation} />
              <Button variant="outline" asChild>
                <Link to={`/automations/${automation.id}/edit`}>
                  <PencilIcon aria-hidden="true" />
                  Edit
                </Link>
              </Button>
              <ConfirmDialog
                trigger={
                  <Button variant="outline" aria-label={`Delete ${automation.name}`}>
                    <Trash2Icon aria-hidden="true" />
                    <span className="sm:sr-only lg:not-sr-only">Delete</span>
                  </Button>
                }
                title={`Delete ${automation.name}?`}
                description="It stops posting and disappears from the list. Posts already published stay on the Page, and their history is kept."
                confirmLabel="Delete automation"
                destructive
                onConfirm={() =>
                  remove.mutateAsync(automation.id).then(
                    () => {
                      toast.success(`Deleted "${automation.name}"`);
                      void navigate('/automations', { replace: true });
                    },
                    (err: unknown) => void toast.error(describeError(err)),
                  )
                }
              />
            </>
          ) : null
        }
      />

      {waiting > 0 ? (
        <div
          role="status"
          className="flex gap-3 rounded-lg border border-amber-500/40 bg-amber-500/5 p-3 text-sm"
        >
          <TriangleAlertIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-amber-600" />
          <p>
            {automation.totals.awaitingApproval > 0
              ? `${automation.totals.awaitingApproval} post${automation.totals.awaitingApproval === 1 ? ' is' : 's are'} waiting for your approval. `
              : ''}
            {automation.totals.needsVerification > 0
              ? `${automation.totals.needsVerification} post${automation.totals.needsVerification === 1 ? '' : 's'} could not be confirmed on the Page. `
              : ''}
            Open {waiting === 1 ? 'it' : 'them'} in the history below.
          </p>
        </div>
      ) : null}

      <dl className="grid grid-cols-2 gap-4 rounded-lg border p-4 md:grid-cols-4">
        <Fact label="Days and times">{automation.schedule.description.replace(` (${zone})`, '')}</Fact>
        <Fact label="Timezone">{zone}</Fact>
        <Fact label="Next post">
          {automation.nextRunAt ? (
            <>
              <time dateTime={automation.nextRunAt}>{formatInZone(automation.nextRunAt, zone)}</time>
              <span className="block text-xs text-muted-foreground">
                {formatRelative(automation.nextRunAt)}
              </span>
            </>
          ) : (
            NO_NEXT[automation.status]
          )}
        </Fact>
        <Fact label="Last post">
          {automation.lastState ? (
            <span className="flex flex-wrap items-center gap-1.5">
              <PostStateBadge state={automation.lastState} />
              {formatRelative(automation.lastRunAt)}
            </span>
          ) : (
            'Never'
          )}
        </Fact>
        <Fact label="Published">{automation.totals.published}</Fact>
        <Fact label="Failed">{automation.totals.failed}</Fact>
        <Fact label="Skipped">{automation.totals.skipped}</Fact>
        <Fact label="Written by">
          {automation.ai.connectionName ?? 'A removed provider'}
          {automation.ai.model ? (
            <span className="text-muted-foreground">, {automation.ai.model}</span>
          ) : null}
        </Fact>
      </dl>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <Card>
          <CardHeader>
            <CardTitle>Content source</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <p className="text-sm whitespace-pre-wrap">{automation.content.source}</p>
            <p className="text-xs text-muted-foreground">
              {[
                automation.content.language,
                automation.content.category,
                automation.content.tone ? `tone: ${automation.content.tone}` : '',
                automation.content.audience ? `for ${automation.content.audience}` : '',
                `${automation.content.hashtagCount} hashtags`,
                automation.design.mode === 'image_urls'
                  ? `${automation.design.imageUrls.length} images in turn`
                  : 'text only',
              ]
                .filter(Boolean)
                .join(', ')}
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Coming up</CardTitle>
          </CardHeader>
          <CardContent>
            {automation.upcoming.length === 0 ? (
              <p className="text-sm text-muted-foreground">{NO_NEXT[automation.status]}</p>
            ) : (
              <ol className="space-y-2" aria-label="Upcoming posts">
                {automation.upcoming.map((at) => (
                  <li key={at} className="flex items-center justify-between gap-2 text-sm">
                    <time dateTime={at} className="tabular-nums">
                      {formatInZone(at, zone)}
                    </time>
                    <PostStateBadge state="scheduled" />
                  </li>
                ))}
              </ol>
            )}
          </CardContent>
        </Card>
      </div>

      <section className="space-y-3" aria-labelledby="automation-history">
        <h2 id="automation-history" className="text-lg font-semibold tracking-tight">
          History
        </h2>
        <History automation={automation} canEdit={canEdit} />
      </section>
    </>
  );
}

export { AutomationDetailPage as Component };
