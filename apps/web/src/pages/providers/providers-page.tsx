import { PROVIDER_LABELS, type ProviderConnection } from '@triggerx/shared';
import { PlugIcon } from 'lucide-react';
import { DataTable, type DataTableColumn } from '@/components/common/data-table';
import { PageHeader } from '@/components/common/page-header';
import { EmptyState } from '@/components/common/states';
import { cn } from '@/lib/utils';
import { useProviders } from '@/lib/api/hooks';
import { formatRelative } from '@/lib/format';
import { ConnectProviderDialog } from './connect-provider-dialog';

const STATUS = {
  ok: { label: 'Connected', className: 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300' },
  error: { label: 'Error', className: 'bg-red-500/15 text-red-800 dark:text-red-300' },
  untested: { label: 'Not tested', className: 'bg-muted text-muted-foreground' },
} as const;

const columns: DataTableColumn<ProviderConnection>[] = [
  {
    id: 'name',
    header: 'Connection',
    sortValue: (p) => p.name,
    cell: (p) => (
      <div className="min-w-0 max-w-xs">
        <p className="font-medium">{p.name}</p>
        <p className="text-xs text-muted-foreground">{PROVIDER_LABELS[p.type]}</p>
        {p.lastError ? <p className="mt-1 text-xs text-destructive">{p.lastError}</p> : null}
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
    cell: (p) => p.defaultModel ?? '—',
  },
  {
    id: 'key',
    header: 'API key',
    hideBelow: 'lg',
    cell: (p) => (
      <span className="font-mono text-xs">{p.keyPreview ?? (p.baseUrl ? p.baseUrl : 'Not required')}</span>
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
];

export function ProvidersPage() {
  const { data, isPending, error, refetch } = useProviders();
  return (
    <>
      <PageHeader
        title="Providers"
        description="Connections to AI providers. Keys are encrypted and never displayed."
        actions={<ConnectProviderDialog />}
      />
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
    </>
  );
}

export { ProvidersPage as Component };
