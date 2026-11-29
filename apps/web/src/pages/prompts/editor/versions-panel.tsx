// Version history (P5-05): every save is an immutable version. Compare any two versions field by
// field, or restore one (which creates a new version, leaving history untouched).
import { type DiffLine, type PromptDetail, type PromptSnapshot, diffLines } from '@triggerx/shared';
import { HistoryIcon } from 'lucide-react';
import { useId, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { describeError } from '@/lib/api/client';
import { usePromptVersion, useRestorePromptVersion } from '@/lib/api/prompt-hooks';
import { formatDateTime } from '@/lib/format';
import { cn } from '@/lib/utils';

/** Each snapshot field as comparable text. */
function fields(s: PromptSnapshot): Array<[string, string]> {
  return [
    ['Name', s.name],
    ['Description', s.description],
    ['Tags', s.tags.join(', ')],
    ['System prompt', s.systemPrompt],
    ['Template', s.template],
    ['Variables', JSON.stringify(s.variables, null, 2)],
    ['Model settings', JSON.stringify(s.settings, null, 2)],
  ];
}

function DiffBlock({ lines }: { lines: DiffLine[] }) {
  return (
    <pre className="overflow-x-auto rounded-md border text-xs leading-5">
      {lines.map((line, i) => (
        <div
          // Lines have no stable identity; their position is the key.
          key={i}
          className={cn(
            'px-3 whitespace-pre-wrap break-words',
            line.type === 'add' && 'bg-emerald-500/15 text-emerald-900 dark:text-emerald-200',
            line.type === 'remove' && 'bg-red-500/15 text-red-900 dark:text-red-200',
          )}
        >
          <span aria-hidden="true" className="mr-2 inline-block w-3 select-none">
            {line.type === 'add' ? '+' : line.type === 'remove' ? '−' : ' '}
          </span>
          <span className="sr-only">
            {line.type === 'add' ? 'Added: ' : line.type === 'remove' ? 'Removed: ' : ''}
          </span>
          {line.text || ' '}
        </div>
      ))}
    </pre>
  );
}

function VersionDiff({ promptId, from, to }: { promptId: string; from: number; to: number }) {
  const a = usePromptVersion(promptId, from);
  const b = usePromptVersion(promptId, to);
  const changes = useMemo(() => {
    if (!a.data || !b.data) return null;
    const before = fields(a.data.snapshot);
    const after = fields(b.data.snapshot);
    return before
      .map(([label, text], i) => ({ label, lines: diffLines(text, after[i]?.[1] ?? '') }))
      .filter((f) => f.lines.some((l) => l.type !== 'equal'));
  }, [a.data, b.data]);

  if (a.error || b.error)
    return <p className="text-sm text-destructive">{describeError(a.error ?? b.error)}</p>;
  if (!changes) return <Skeleton className="h-40 w-full" />;
  if (changes.length === 0)
    return <p className="text-sm text-muted-foreground">These versions are identical.</p>;
  return (
    <div className="space-y-4" aria-label={`Changes from version ${from} to version ${to}`}>
      {changes.map((change) => (
        <section key={change.label} className="space-y-1">
          <h3 className="text-sm font-medium">{change.label}</h3>
          <DiffBlock lines={change.lines} />
        </section>
      ))}
    </div>
  );
}

export function VersionsPanel({
  prompt,
  canEdit,
  isDirty,
}: {
  prompt: PromptDetail;
  canEdit: boolean;
  isDirty: boolean;
}) {
  const versions = prompt.versions;
  const [from, setFrom] = useState(versions[1]?.version ?? versions[0]?.version ?? 1);
  const [to, setTo] = useState(versions[0]?.version ?? 1);
  const restore = useRestorePromptVersion();
  const fromId = useId();
  const toId = useId();

  const picker = (id: string, label: string, value: number, onChange: (v: number) => void) => (
    <div className="space-y-1">
      <Label htmlFor={id}>{label}</Label>
      <Select value={String(value)} onValueChange={(v) => onChange(Number(v))}>
        <SelectTrigger id={id} className="w-36">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {versions.map((v) => (
            <SelectItem key={v.version} value={String(v.version)}>
              Version {v.version}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );

  return (
    <div className="grid gap-6 lg:grid-cols-5">
      <Card className="lg:col-span-2">
        <CardHeader>
          <CardTitle>History</CardTitle>
          <CardDescription>Every save is kept. Restoring creates a new version.</CardDescription>
        </CardHeader>
        <CardContent>
          <ol className="divide-y" aria-label="Version history">
            {versions.map((v) => (
              <li key={v.version} className="flex flex-wrap items-start justify-between gap-2 py-3">
                <div className="min-w-0">
                  <p className="font-medium">
                    Version {v.version}
                    {v.version === prompt.latestVersion ? (
                      <Badge variant="secondary" className="ml-2">
                        Current
                      </Badge>
                    ) : null}
                    {v.restoredFrom ? (
                      <Badge variant="outline" className="ml-2">
                        Restored from v{v.restoredFrom}
                      </Badge>
                    ) : null}
                  </p>
                  <p className="text-sm break-words text-muted-foreground">{v.note || 'No note'}</p>
                  <p className="text-xs text-muted-foreground">
                    {v.author} · {formatDateTime(v.createdAt)}
                  </p>
                </div>
                {canEdit && v.version !== prompt.latestVersion ? (
                  <ConfirmDialog
                    trigger={
                      <Button variant="outline" size="sm" aria-label={`Restore version ${v.version}`}>
                        <HistoryIcon aria-hidden="true" />
                        Restore
                      </Button>
                    }
                    title={`Restore version ${v.version}?`}
                    description={`This saves version ${v.version}'s content as a new version ${prompt.latestVersion + 1}. ${
                      isDirty ? 'Your unsaved changes in the editor will be discarded. ' : ''
                    }No history is lost.`}
                    confirmLabel="Restore"
                    onConfirm={() =>
                      restore
                        .mutateAsync({ id: prompt.id, version: v.version, baseVersion: prompt.latestVersion })
                        .then(
                          (updated) => {
                            toast.success(
                              `Restored version ${v.version} as version ${updated.latestVersion}`,
                            );
                            setFrom(v.version);
                            setTo(updated.latestVersion);
                          },
                          (error: unknown) => void toast.error(describeError(error)),
                        )
                    }
                  />
                ) : null}
              </li>
            ))}
          </ol>
        </CardContent>
      </Card>
      <Card className="lg:col-span-3">
        <CardHeader>
          <CardTitle>Compare versions</CardTitle>
          <CardDescription>Only the fields that changed are shown.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {versions.length < 2 ? (
            <p className="text-sm text-muted-foreground">Save another version to compare.</p>
          ) : (
            <>
              <div className="flex flex-wrap gap-4">
                {picker(fromId, 'From', from, setFrom)}
                {picker(toId, 'To', to, setTo)}
              </div>
              <VersionDiff promptId={prompt.id} from={from} to={to} />
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
