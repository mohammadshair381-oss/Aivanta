// Settings → Secrets (P9-08): named values for browser steps ({{ secrets.NAME }}). Values are
// encrypted at rest, never shown again after saving, and masked in run logs and step records.
import { KeyRoundIcon, PlusIcon, Trash2Icon } from 'lucide-react';
import { useId, useState } from 'react';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { EmptyState, ErrorState, TableSkeleton } from '@/components/common/states';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useCreateSecret, useDeleteSecret, useSecrets, useUpdateSecret } from '@/lib/api/browser-hooks';
import { describeError } from '@/lib/api/client';
import { formatRelative } from '@/lib/format';
import { usePermissions } from '@/lib/permissions';

function AddSecret() {
  const id = useId();
  const create = useCreateSecret();
  const [name, setName] = useState('');
  const [value, setValue] = useState('');
  const [description, setDescription] = useState('');
  const valid = /^[A-Z][A-Z0-9_]{1,63}$/.test(name) && value.length > 0;
  return (
    <form
      className="grid gap-3 sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end"
      onSubmit={(e) => {
        e.preventDefault();
        create.mutateAsync({ name, value, description }).then(
          () => {
            toast.success(`Saved ${name}`);
            setName('');
            setValue('');
            setDescription('');
          },
          (err: unknown) => void toast.error(describeError(err)),
        );
      }}
    >
      <div className="space-y-1">
        <Label htmlFor={`${id}-name`}>Name</Label>
        <Input
          id={`${id}-name`}
          value={name}
          onChange={(e) => setName(e.target.value.toUpperCase())}
          placeholder="SHOP_PASSWORD"
          className="font-mono"
          autoComplete="off"
        />
      </div>
      <div className="space-y-1">
        <Label htmlFor={`${id}-value`}>Value</Label>
        <Input
          id={`${id}-value`}
          type="password"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          autoComplete="new-password"
        />
      </div>
      <div className="space-y-1">
        <Label htmlFor={`${id}-description`}>Note</Label>
        <Input
          id={`${id}-description`}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="Optional"
        />
      </div>
      <Button type="submit" disabled={!valid || create.isPending}>
        <PlusIcon aria-hidden="true" />
        Add secret
      </Button>
    </form>
  );
}

function ReplaceValue({ id, name }: { id: string; name: string }) {
  const update = useUpdateSecret();
  const [value, setValue] = useState('');
  const [open, setOpen] = useState(false);
  if (!open) {
    return (
      <Button variant="ghost" size="sm" onClick={() => setOpen(true)}>
        Replace value
      </Button>
    );
  }
  return (
    <form
      className="flex gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        update.mutateAsync({ id, value }).then(
          () => {
            toast.success(`Replaced ${name}`);
            setOpen(false);
            setValue('');
          },
          (err: unknown) => void toast.error(describeError(err)),
        );
      }}
    >
      <Input
        type="password"
        aria-label={`New value for ${name}`}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        className="h-8 w-40"
        autoComplete="new-password"
      />
      <Button size="sm" type="submit" disabled={!value}>
        Save
      </Button>
    </form>
  );
}

export function SecretsPage() {
  const { data, isPending, error, refetch } = useSecrets();
  const remove = useDeleteSecret();
  const { canEdit } = usePermissions();
  return (
    <Card>
      <CardHeader>
        <CardTitle>Secrets</CardTitle>
        <CardDescription>
          Passwords and tokens for browser tasks. Use them in a step as{' '}
          <code className="font-mono">{'{{ secrets.NAME }}'}</code>. Values are encrypted and never shown
          again; run logs show them as ••••.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {canEdit ? <AddSecret /> : null}
        {error ? (
          <ErrorState title="Could not load secrets" error={error} onRetry={() => void refetch()} />
        ) : isPending ? (
          <TableSkeleton rows={3} columns={3} />
        ) : data.items.length === 0 ? (
          <EmptyState
            icon={KeyRoundIcon}
            title="No secrets yet"
            description="Add one above to use it in browser steps."
          />
        ) : (
          <ul className="divide-y rounded-lg border" aria-label="Secrets">
            {data.items.map((secret) => (
              <li key={secret.id} className="flex flex-wrap items-center justify-between gap-2 p-3">
                <div className="min-w-0">
                  <p className="font-mono text-sm">{secret.name}</p>
                  <p className="text-xs text-muted-foreground">
                    {secret.preview}
                    {secret.description ? `, ${secret.description}` : ''}, updated{' '}
                    {formatRelative(secret.updatedAt)}
                  </p>
                </div>
                {canEdit ? (
                  <div className="flex items-center gap-1">
                    <ReplaceValue id={secret.id} name={secret.name} />
                    <ConfirmDialog
                      trigger={
                        <Button variant="ghost" size="icon" aria-label={`Delete ${secret.name}`}>
                          <Trash2Icon aria-hidden="true" />
                        </Button>
                      }
                      title={`Delete ${secret.name}?`}
                      description="Browser steps that use it will fail until you add it again."
                      confirmLabel="Delete secret"
                      destructive
                      onConfirm={() =>
                        remove.mutateAsync(secret.id).then(
                          () => void toast.success(`Deleted ${secret.name}`),
                          (err: unknown) => void toast.error(describeError(err)),
                        )
                      }
                    />
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

export { SecretsPage as Component };
