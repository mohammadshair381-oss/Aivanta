import { PROVIDER_LABELS, type PromptSummary } from '@triggerx/shared';
import { BotIcon, PlusIcon } from 'lucide-react';
import { useId, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { DataTable, type DataTableColumn } from '@/components/common/data-table';
import { PageHeader } from '@/components/common/page-header';
import { EmptyState } from '@/components/common/states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { usePrompts } from '@/lib/api/hooks';
import { formatRelative } from '@/lib/format';

const columns: DataTableColumn<PromptSummary>[] = [
  {
    id: 'name',
    header: 'Prompt',
    sortValue: (p) => p.name,
    cell: (p) => (
      <div className="min-w-0 max-w-sm">
        <Link to={`/prompts/${p.id}`} className="font-medium underline-offset-4 hover:underline">
          {p.name}
        </Link>
        {p.archived ? (
          <Badge variant="secondary" className="ml-2">
            Archived
          </Badge>
        ) : null}
        <p className="truncate text-xs text-muted-foreground">{p.description}</p>
      </div>
    ),
  },
  {
    id: 'model',
    header: 'Model',
    hideBelow: 'md',
    sortValue: (p) => p.model,
    cell: (p) => (
      <span>
        {p.model ?? '—'}
        {p.connection ? (
          <span className="block text-xs text-muted-foreground">{PROVIDER_LABELS[p.connection.type]}</span>
        ) : null}
      </span>
    ),
  },
  {
    id: 'format',
    header: 'Output',
    hideBelow: 'lg',
    sortValue: (p) => p.outputFormat,
    cell: (p) => <Badge variant="outline">{p.outputFormat}</Badge>,
  },
  {
    id: 'tags',
    header: 'Tags',
    hideBelow: 'lg',
    cell: (p) => (
      <div className="flex flex-wrap gap-1">
        {p.tags.map((tag) => (
          <Badge key={tag} variant="secondary">
            {tag}
          </Badge>
        ))}
      </div>
    ),
  },
  {
    id: 'version',
    header: 'Version',
    hideBelow: 'sm',
    sortValue: (p) => p.latestVersion,
    cell: (p) => `v${p.latestVersion}`,
  },
  {
    id: 'updated',
    header: 'Updated',
    hideBelow: 'sm',
    sortValue: (p) => Date.parse(p.updatedAt),
    cell: (p) => <time dateTime={p.updatedAt}>{formatRelative(p.updatedAt)}</time>,
  },
];

export function PromptsPage() {
  const { data, isPending, error, refetch } = usePrompts();
  const [showArchived, setShowArchived] = useState(false);
  const switchId = useId();
  const items = useMemo(() => data?.items.filter((p) => showArchived || !p.archived), [data, showArchived]);

  return (
    <>
      <PageHeader
        title="Prompts"
        description="Versioned prompt templates with variables and model settings."
        actions={
          <Button asChild>
            <Link to="/prompts/new">
              <PlusIcon aria-hidden="true" />
              New prompt
            </Link>
          </Button>
        }
      />
      <DataTable
        caption="Prompts"
        columns={columns}
        data={items}
        getRowId={(p) => p.id}
        isLoading={isPending}
        error={error}
        onRetry={() => void refetch()}
        searchText={(p) => `${p.name} ${p.description} ${p.tags.join(' ')} ${p.model ?? ''}`}
        searchPlaceholder="Search prompts"
        initialSort={{ id: 'updated', direction: 'desc' }}
        toolbar={
          <div className="flex items-center gap-2">
            <Switch id={switchId} checked={showArchived} onCheckedChange={setShowArchived} />
            <Label htmlFor={switchId}>Show archived</Label>
          </div>
        }
        empty={
          <EmptyState
            icon={BotIcon}
            title="No prompts yet"
            description="Write a reusable prompt template, then attach it to a trigger."
            action={
              <Button asChild>
                <Link to="/prompts/new">
                  <PlusIcon aria-hidden="true" />
                  New prompt
                </Link>
              </Button>
            }
          />
        }
      />
    </>
  );
}

export { PromptsPage as Component };
