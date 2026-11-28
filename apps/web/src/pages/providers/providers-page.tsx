import { PROVIDER_LABELS, type ProviderConnection } from '@triggerx/shared';
import { PencilIcon, PlugIcon, PlugZapIcon, Trash2Icon } from 'lucide-react';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { DataTable, type DataTableColumn } from '@/components/common/data-table';
import { PageHeader } from '@/components/common/page-header';
import { EmptyState } from '@/components/common/states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { describeError } from '@/lib/api/client';
import { useProviders } from '@/lib/api/hooks';
import { useDeleteProvider } from '@/lib/api/provider-hooks';
import { formatRelative } from '@/lib/format';
import { usePermissions } from '@/lib/permissions';
import { cn } from '@/lib/utils';
import { PrivateNetworkSetting } from './private-network-setting';
import { ProviderFormDialog } from './provider-form-dialog';
import { useTestWithToast } from './test-connection';

const STATUS = {
  ok: { label: 'Connected', className: 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300' },
  error: { label: 'Error', className: 'bg-red-500/15 text-red-800 dark:text-red-300' },
  untested: { label: 'Not tested', className: 'bg-muted text-muted-foreground' },
} as const;

function RowActions({
  connection,
  tester,
}: {
  connection: ProviderConnection;
  tester: ReturnType<typeof useTestWithToast>;
}) {
  const remove = useDeleteProvider();
  const testing = tester.pendingId === connection.id;
  return (
    <div className="flex justify-end gap-1">
      <Button
        variant="ghost"
        size="icon"
        aria-label={`Test ${connection.name}`}
        disabled={testing}
        onClick={() => void tester.run(connection)}
      >
        <PlugZapIcon aria-hidden="true" className={testing ? 'animate-pulse' : undefined} />
      </Button>
      <ProviderFormDialog
        connection={connection}
        trigger={
          <Button variant="ghost" size="icon" aria-label={`Edit ${connection.name}`}>
            <PencilIcon aria-hidden="true" />
          </Button>
        }
      />
      <ConfirmDialog
        trigger={
          <Button variant="ghost" size="icon" aria-label={`Delete ${connection.name}`}>
            <Trash2Icon aria-hidden="true" />
          </Button>
        }
        title={`Delete ${connection.name}?`}
        description="The connection and its stored API key are deleted permanently. Prompts that use it will stop working until you pick another connection."
        confirmLabel="Delete connection"
        destructive
        onConfirm={() =>
          remove.mutateAsync(connection.id).then(
            () => void toast.success(`Deleted "${connection.name}"`),
            (error: unknown) => void toast.error(describeError(error)),
          )
        }
      />
    </div>
  );
}

export function ProvidersPage() {
  const { data, isPending, error, refetch } = useProviders();
  const { canEdit, isAdmin } = usePermissions();
  const tester = useTestWithToast();

  const columns: DataTableColumn<ProviderConnection>[] = [
    {
      id: 'name',
      header: 'Connection',
      sortValue: (p) => p.name,
      cell: (p) => (
        <div className="min-w-0 max-w-xs">
          <p className="font-medium">
            {p.name}
            {p.enabled ? null : (
              <Badge variant="outline" className="ml-2 align-middle">
                Disabled
              </Badge>
            )}
          </p>
          <p className="text-xs text-muted-foreground">{PROVIDER_LABELS[p.type]}</p>
          {p.lastError ? <p className="mt-1 text-xs break-words text-destructive">{p.lastError}</p> : null}
        </div>
      ),
    },
    {
      id: 'status',
      header: 'Status',
      sortValue: (p) => p.status,
      cell: (p) => (
        <span
          className={cn(
            'rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap',
            STATUS[p.status].className,
          )}
        >
          {STATUS[p.status].label}
        </span>
      ),
    },
    {
      id: 'model',
      header: 'Default model',
      hideBelow: 'md',
      sortValue: (p) => p.defaultModel,
      cell: (p) => <span className="break-all">{p.defaultModel ?? '—'}</span>,
    },
    {
      id: 'key',
      header: 'API key',
      hideBelow: 'lg',
      cell: (p) => (
        <span className="font-mono text-xs break-all">
          {p.keyPreview ?? (p.baseUrl ? p.baseUrl : 'Not required')}
        </span>
      ),
    },
    {
      id: 'tested',
      header: 'Last tested',
      hideBelow: 'sm',
      sortValue: (p) => (p.lastTestedAt ? Date.parse(p.lastTestedAt) : null),
      cell: (p) =>
        p.lastTestedAt ? <time dateTime={p.lastTestedAt}>{formatRelative(p.lastTestedAt)}</time> : 'Never',
    },
    ...(canEdit
      ? [
          {
            id: 'actions',
            header: 'Actions',
            // Always visible so connections can be managed from a phone too.
            className: 'w-0',
            cell: (p: ProviderConnection) => <RowActions connection={p} tester={tester} />,
          },
        ]
      : []),
  ];

  return (
    <>
      <PageHeader
        title="Providers"
        description="Connections to AI providers. Keys are encrypted and never displayed."
        actions={
          canEdit ? (
            <ProviderFormDialog
              trigger={
                <Button>
                  <PlugIcon aria-hidden="true" />
                  Connect provider
                </Button>
              }
            />
          ) : null
        }
      />
      <div className="space-y-6">
        <DataTable
          caption="Provider connections"
          columns={columns}
          data={data?.items}
          getRowId={(p) => p.id}
          isLoading={isPending}
          error={error}
          onRetry={() => void refetch()}
          searchText={(p) => `${p.name} ${PROVIDER_LABELS[p.type]} ${p.defaultModel ?? ''}`}
          searchPlaceholder="Search connections"
          initialSort={{ id: 'name', direction: 'asc' }}
          empty={
            <EmptyState
              icon={PlugIcon}
              title="No providers connected"
              description="Connect OpenAI, Anthropic, Gemini, OpenRouter or any OpenAI-compatible endpoint."
            />
          }
        />
        {isAdmin ? <PrivateNetworkSetting /> : null}
      </div>
    </>
  );
}

export { ProvidersPage as Component };
