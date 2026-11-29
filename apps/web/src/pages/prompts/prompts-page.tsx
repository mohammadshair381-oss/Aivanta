// Prompt list (P5-09): search, tag and archive filters, sorting, duplicate, archive/restore and
// JSON import/export (one prompt from its row, or every listed prompt at once).
import { PROVIDER_LABELS, type PromptSummary, promptExportFileSchema } from '@triggerx/shared';
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  BotIcon,
  CopyIcon,
  DownloadIcon,
  PlusIcon,
  UploadIcon,
} from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import { DataTable, type DataTableColumn } from '@/components/common/data-table';
import { PageHeader } from '@/components/common/page-header';
import { EmptyState } from '@/components/common/states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { describeError } from '@/lib/api/client';
import {
  type PromptFilters,
  fetchPromptExport,
  useDuplicatePrompt,
  useImportPrompts,
  usePromptList,
  usePromptTags,
  useSetPromptArchived,
} from '@/lib/api/prompt-hooks';
import { downloadJson } from '@/lib/download';
import { formatRelative } from '@/lib/format';
import { usePermissions } from '@/lib/permissions';

const ALL_TAGS = '__all__';
const today = () => new Date().toISOString().slice(0, 10);

const exportPrompts = (ids: string[] | undefined, filename: string) =>
  fetchPromptExport(ids).then(
    (file) => downloadJson(file, filename),
    (error: unknown) => void toast.error(describeError(error)),
  );

function RowActions({ prompt }: { prompt: PromptSummary }) {
  const duplicate = useDuplicatePrompt();
  const setArchived = useSetPromptArchived();
  return (
    <div className="flex justify-end gap-1">
      <Button
        variant="ghost"
        size="icon"
        aria-label={`Export ${prompt.name}`}
        onClick={() => void exportPrompts([prompt.id], `prompt-${prompt.id}.json`)}
      >
        <DownloadIcon aria-hidden="true" />
      </Button>
      <Button
        variant="ghost"
        size="icon"
        aria-label={`Duplicate ${prompt.name}`}
        disabled={duplicate.isPending}
        onClick={() =>
          duplicate.mutate(prompt.id, {
            onSuccess: (copy) => toast.success(`Created "${copy.name}"`),
            onError: (error) => toast.error(describeError(error)),
          })
        }
      >
        <CopyIcon aria-hidden="true" />
      </Button>
      <Button
        variant="ghost"
        size="icon"
        aria-label={`${prompt.archived ? 'Restore' : 'Archive'} ${prompt.name}`}
        disabled={setArchived.isPending}
        onClick={() =>
          setArchived.mutate(
            { id: prompt.id, archived: !prompt.archived },
            {
              onSuccess: () =>
                toast.success(prompt.archived ? `Restored "${prompt.name}"` : `Archived "${prompt.name}"`),
              onError: (error) => toast.error(describeError(error)),
            },
          )
        }
      >
        {prompt.archived ? <ArchiveRestoreIcon aria-hidden="true" /> : <ArchiveIcon aria-hidden="true" />}
      </Button>
    </div>
  );
}

function ImportButton() {
  const input = useRef<HTMLInputElement>(null);
  const importPrompts = useImportPrompts();
  const onFile = async (file: File) => {
    let parsed;
    try {
      parsed = promptExportFileSchema.safeParse(JSON.parse(await file.text()));
    } catch {
      toast.error('This file is not valid JSON');
      return;
    }
    if (!parsed.success) {
      toast.error('This is not a TriggerX prompt export (schema version 1)');
      return;
    }
    importPrompts.mutate(parsed.data, {
      onSuccess: (result) => {
        const renamed = result.created.filter((c) => c.renamedFrom).length;
        toast.success(`Imported ${result.created.length} prompt${result.created.length === 1 ? '' : 's'}`, {
          description: [
            renamed ? `${renamed} renamed because the name was taken.` : '',
            result.unmatchedConnections.length
              ? `No matching connection for: ${result.unmatchedConnections.join(', ')}.`
              : '',
          ]
            .filter(Boolean)
            .join(' '),
        });
      },
      onError: (error) => toast.error(describeError(error)),
    });
  };
  return (
    <>
      <input
        ref={input}
        type="file"
        accept="application/json,.json"
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) void onFile(file);
        }}
      />
      <Button variant="outline" disabled={importPrompts.isPending} onClick={() => input.current?.click()}>
        <UploadIcon aria-hidden="true" />
        Import
      </Button>
    </>
  );
}

export function PromptsPage() {
  const [filters, setFilters] = useState<PromptFilters>({ archived: 'false' });
  const { data, isPending, error, refetch } = usePromptList(filters);
  const tags = usePromptTags();
  const { canEdit } = usePermissions();
  const tagId = useId();
  const stateId = useId();

  const columns: DataTableColumn<PromptSummary>[] = [
    {
      id: 'name',
      header: 'Prompt',
      sortValue: (p) => p.name.toLowerCase(),
      cell: (p) => (
        // A fixed max width lets the description truncate, so the actions column stays on screen.
        <div className="w-44 max-w-44 sm:w-auto sm:max-w-sm">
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
          {p.model ?? (p.connection ? 'Connection default' : '—')}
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
    ...(canEdit
      ? [
          {
            id: 'actions',
            header: 'Actions',
            className: 'w-0',
            cell: (p: PromptSummary) => <RowActions prompt={p} />,
          },
        ]
      : []),
  ];

  return (
    <>
      <PageHeader
        title="Prompts"
        description="Versioned prompt templates with variables and model settings."
        actions={
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              disabled={!data?.items.length}
              onClick={() =>
                void exportPrompts(
                  data?.items.map((p) => p.id),
                  `triggerx-prompts-${today()}.json`,
                )
              }
            >
              <DownloadIcon aria-hidden="true" />
              Export
            </Button>
            {canEdit ? (
              <>
                <ImportButton />
                <Button asChild>
                  <Link to="/prompts/new">
                    <PlusIcon aria-hidden="true" />
                    New prompt
                  </Link>
                </Button>
              </>
            ) : null}
          </div>
        }
      />
      <DataTable
        caption="Prompts"
        columns={columns}
        data={data?.items}
        getRowId={(p) => p.id}
        isLoading={isPending}
        error={error}
        onRetry={() => void refetch()}
        searchText={(p) => `${p.name} ${p.description} ${p.tags.join(' ')} ${p.model ?? ''}`}
        searchPlaceholder="Search prompts"
        initialSort={{ id: 'updated', direction: 'desc' }}
        toolbar={
          <div className="flex flex-wrap items-end gap-3">
            <div className="space-y-1">
              <Label htmlFor={tagId} className="text-xs text-muted-foreground">
                Tag
              </Label>
              <Select
                value={filters.tag ?? ALL_TAGS}
                onValueChange={(tag) =>
                  setFilters((f) => ({ ...f, tag: tag === ALL_TAGS ? undefined : tag }))
                }
              >
                <SelectTrigger id={tagId} size="sm" className="w-36">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL_TAGS}>All tags</SelectItem>
                  {(tags.data?.tags ?? []).map((tag) => (
                    <SelectItem key={tag} value={tag}>
                      {tag}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label htmlFor={stateId} className="text-xs text-muted-foreground">
                Show
              </Label>
              <Select
                value={filters.archived}
                onValueChange={(archived) =>
                  setFilters((f) => ({ ...f, archived: archived as PromptFilters['archived'] }))
                }
              >
                <SelectTrigger id={stateId} size="sm" className="w-32">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="false">Active</SelectItem>
                  <SelectItem value="true">Archived</SelectItem>
                  <SelectItem value="all">All</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
        }
        empty={
          <EmptyState
            icon={BotIcon}
            title={filters.archived === 'false' && !filters.tag ? 'No prompts yet' : 'No matching prompts'}
            description={
              filters.archived === 'false' && !filters.tag
                ? 'Write a reusable prompt template, then attach it to a trigger.'
                : 'Try another tag or show all prompts.'
            }
            action={
              canEdit && filters.archived === 'false' && !filters.tag ? (
                <Button asChild>
                  <Link to="/prompts/new">
                    <PlusIcon aria-hidden="true" />
                    New prompt
                  </Link>
                </Button>
              ) : undefined
            }
          />
        }
      />
    </>
  );
}

export { PromptsPage as Component };
