// Settings → Browser sessions (P9-07): saved sign-ins (cookies and local storage) that browser
// tasks reuse. Import a Playwright storage state, or capture one by signing in yourself with
// `pnpm browser:capture-session` on the machine that runs TriggerX. Stored encrypted.
import { storageStateSchema } from '@triggerx/shared';
import { CookieIcon, Trash2Icon, UploadIcon } from 'lucide-react';
import { useId, useState } from 'react';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { EmptyState, ErrorState, TableSkeleton } from '@/components/common/states';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  useDeleteSessionProfile,
  useImportSessionProfile,
  useSessionProfiles,
} from '@/lib/api/browser-hooks';
import { describeError } from '@/lib/api/client';
import { formatRelative } from '@/lib/format';
import { usePermissions } from '@/lib/permissions';

function ImportForm() {
  const id = useId();
  const importProfile = useImportSessionProfile();
  const [name, setName] = useState('');
  const [state, setState] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        let parsed: unknown;
        try {
          parsed = JSON.parse(state);
        } catch {
          setProblem('This is not valid JSON.');
          return;
        }
        const check = storageStateSchema.safeParse(parsed);
        if (!check.success) {
          setProblem('Paste a Playwright storage state: an object with "cookies" and "origins".');
          return;
        }
        setProblem(null);
        importProfile.mutateAsync({ name, description: '', storageState: check.data }).then(
          () => {
            toast.success(`Saved "${name}"`);
            setName('');
            setState('');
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
          onChange={(e) => setName(e.target.value)}
          placeholder="Shop admin"
          className="max-w-sm"
        />
      </div>
      <div className="space-y-1">
        <Label htmlFor={`${id}-state`}>Storage state (JSON)</Label>
        <Textarea
          id={`${id}-state`}
          rows={4}
          value={state}
          onChange={(e) => setState(e.target.value)}
          className="font-mono text-xs"
          placeholder='{"cookies": [...], "origins": [...]}'
          aria-invalid={problem ? true : undefined}
        />
        {problem ? <p className="text-sm text-destructive">{problem}</p> : null}
      </div>
      <Button type="submit" disabled={!name.trim() || !state.trim() || importProfile.isPending}>
        <UploadIcon aria-hidden="true" />
        Import session
      </Button>
    </form>
  );
}

export function SessionsPage() {
  const { data, isPending, error, refetch } = useSessionProfiles();
  const remove = useDeleteSessionProfile();
  const { canEdit } = usePermissions();
  return (
    <Card>
      <CardHeader>
        <CardTitle>Browser sessions</CardTitle>
        <CardDescription>
          Saved sign-ins that browser tasks can reuse, so they start logged in. To capture one, run{' '}
          <code className="font-mono">pnpm browser:capture-session -- --name "Shop" --url https://…</code> on
          the TriggerX machine, sign in in the window that opens, then close it. Cookies are encrypted and
          never shown.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {canEdit ? <ImportForm /> : null}
        {error ? (
          <ErrorState title="Could not load sessions" error={error} onRetry={() => void refetch()} />
        ) : isPending ? (
          <TableSkeleton rows={2} columns={3} />
        ) : data.items.length === 0 ? (
          <EmptyState
            icon={CookieIcon}
            title="No saved sessions"
            description="Import or capture one to let tasks start signed in."
          />
        ) : (
          <ul className="divide-y rounded-lg border" aria-label="Browser sessions">
            {data.items.map((profile) => (
              <li key={profile.id} className="flex flex-wrap items-center justify-between gap-2 p-3">
                <div className="min-w-0">
                  <p className="text-sm font-medium">{profile.name}</p>
                  <p className="text-xs text-muted-foreground">
                    {profile.cookieCount} cookie{profile.cookieCount === 1 ? '' : 's'} for{' '}
                    {profile.domains.join(', ') || 'no domains'},{' '}
                    {profile.source === 'capture' ? 'captured' : 'imported'}{' '}
                    {formatRelative(profile.createdAt)}
                  </p>
                </div>
                {canEdit ? (
                  <ConfirmDialog
                    trigger={
                      <Button variant="ghost" size="icon" aria-label={`Delete ${profile.name}`}>
                        <Trash2Icon aria-hidden="true" />
                      </Button>
                    }
                    title={`Delete "${profile.name}"?`}
                    description="Tasks that use it must be changed first."
                    confirmLabel="Delete session"
                    destructive
                    onConfirm={() =>
                      remove.mutateAsync(profile.id).then(
                        () => void toast.success(`Deleted "${profile.name}"`),
                        (err: unknown) => void toast.error(describeError(err)),
                      )
                    }
                  />
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

export { SessionsPage as Component };
