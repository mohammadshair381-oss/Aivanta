// Settings → API tokens (P11-06): personal tokens for scripts and CI. A token acts as you, limited
// to its scopes; it is shown once, stored only as a hash, and can expire or be revoked.
import { type ApiTokenInfo, createApiTokenSchema } from '@triggerx/shared';
import { CopyIcon, KeyRoundIcon, PlusIcon } from 'lucide-react';
import { useId, useState } from 'react';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { EmptyState, ErrorState, TableSkeleton } from '@/components/common/states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { describeError } from '@/lib/api/client';
import { useApiTokens, useCreateApiToken, useRevokeApiToken } from '@/lib/api/security-hooks';
import { config } from '@/config';
import { formatDateTime, formatRelative } from '@/lib/format';

const EXPIRY = [
  { value: '7', label: '7 days' },
  { value: '30', label: '30 days' },
  { value: '90', label: '90 days' },
  { value: '365', label: '1 year' },
  { value: 'never', label: 'Never (not recommended)' },
];

function tokenState(t: ApiTokenInfo): { label: string; active: boolean } {
  if (t.revokedAt) return { label: 'Revoked', active: false };
  if (t.expiresAt && Date.parse(t.expiresAt) <= Date.now()) return { label: 'Expired', active: false };
  return { label: 'Active', active: true };
}

function CreateTokenDialog() {
  const id = useId();
  const create = useCreateApiToken();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [write, setWrite] = useState(false);
  const [expiry, setExpiry] = useState('30');
  const [problem, setProblem] = useState<string | null>(null);
  const [created, setCreated] = useState<string | null>(null);

  const reset = () => {
    setName('');
    setWrite(false);
    setExpiry('30');
    setProblem(null);
    setCreated(null);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = createApiTokenSchema.safeParse({
      name,
      scopes: write ? ['read', 'write'] : ['read'],
      expiresInDays: expiry === 'never' ? null : Number(expiry),
    });
    if (!parsed.success) {
      setProblem(parsed.error.issues[0]?.message ?? 'Check the form');
      return;
    }
    try {
      setCreated((await create.mutateAsync(parsed.data)).token);
    } catch (err) {
      setProblem(describeError(err));
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) reset();
      }}
    >
      <DialogTrigger asChild>
        <Button>
          <PlusIcon aria-hidden="true" />
          Create token
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        {created ? (
          <div className="space-y-4">
            <DialogHeader>
              <DialogTitle>Copy your token now</DialogTitle>
              <DialogDescription>
                This is the only time it is shown. Store it in your password manager or CI secrets.
              </DialogDescription>
            </DialogHeader>
            <div className="flex gap-2">
              <Input
                readOnly
                value={created}
                aria-label="New API token"
                className="font-mono text-xs"
                onFocus={(e) => e.currentTarget.select()}
              />
              <Button
                type="button"
                variant="outline"
                size="icon"
                aria-label="Copy token"
                onClick={() =>
                  navigator.clipboard.writeText(created).then(
                    () => void toast.success('Copied'),
                    () => void toast.error('Copy failed; select the text and copy it'),
                  )
                }
              >
                <CopyIcon aria-hidden="true" />
              </Button>
            </div>
            <DialogFooter>
              <Button onClick={() => setOpen(false)}>Done</Button>
            </DialogFooter>
          </div>
        ) : (
          <form onSubmit={submit} noValidate className="space-y-5">
            <DialogHeader>
              <DialogTitle>Create API token</DialogTitle>
              <DialogDescription>
                The token acts as you, with your role, limited to the scopes you choose.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-1">
              <Label htmlFor={`${id}-name`}>Name</Label>
              <Input
                id={`${id}-name`}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Deploy pipeline"
              />
            </div>
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">Scopes</legend>
              <div className="flex items-center gap-2">
                <Checkbox id={`${id}-read`} checked disabled />
                <Label htmlFor={`${id}-read`} className="font-normal">
                  Read: list and view everything you can see
                </Label>
              </div>
              <div className="flex items-center gap-2">
                <Checkbox id={`${id}-write`} checked={write} onCheckedChange={(v) => setWrite(v === true)} />
                <Label htmlFor={`${id}-write`} className="font-normal">
                  Write: create, change, run and delete
                </Label>
              </div>
            </fieldset>
            <div className="space-y-1">
              <Label htmlFor={`${id}-expiry`}>Expires</Label>
              <Select value={expiry} onValueChange={setExpiry}>
                <SelectTrigger id={`${id}-expiry`} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {EXPIRY.map((o) => (
                    <SelectItem key={o.value} value={o.value}>
                      {o.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {problem ? (
              <p role="alert" className="text-sm text-destructive">
                {problem}
              </p>
            ) : null}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={create.isPending}>
                {create.isPending ? 'Creating…' : 'Create token'}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function ApiTokensPage() {
  const tokens = useApiTokens();
  const revoke = useRevokeApiToken();
  const example = `curl -H "Authorization: Bearer tx_pat_…" ${new URL('/api/runs', config.VITE_API_URL).toString()}`;

  return (
    <div className="max-w-3xl space-y-6">
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 space-y-0">
          <div className="space-y-1.5">
            <CardTitle>Personal API tokens</CardTitle>
            <CardDescription>
              For scripts and CI. Tokens cannot manage sessions, two-factor sign-in or other tokens.
            </CardDescription>
          </div>
          <CreateTokenDialog />
        </CardHeader>
        <CardContent>
          {tokens.error ? (
            <ErrorState error={tokens.error} onRetry={() => void tokens.refetch()} />
          ) : tokens.isPending ? (
            <TableSkeleton rows={3} columns={3} />
          ) : tokens.data.items.length === 0 ? (
            <EmptyState
              icon={KeyRoundIcon}
              title="No tokens"
              description="Create one to call the API from a script."
            />
          ) : (
            <ul className="divide-y">
              {tokens.data.items.map((t) => {
                const state = tokenState(t);
                return (
                  <li
                    key={t.id}
                    className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium">{t.name}</span>
                        <code className="rounded bg-muted px-1.5 py-0.5 text-xs">{t.prefix}…</code>
                        <Badge variant={state.active ? 'secondary' : 'outline'}>{state.label}</Badge>
                        {t.scopes.includes('write') ? (
                          <Badge variant="outline">read + write</Badge>
                        ) : (
                          <Badge variant="outline">read only</Badge>
                        )}
                      </div>
                      <p className="text-xs text-muted-foreground">
                        Created {formatRelative(t.createdAt)} ·{' '}
                        {t.lastUsedAt ? `last used ${formatRelative(t.lastUsedAt)}` : 'never used'} ·{' '}
                        {t.expiresAt ? `expires ${formatDateTime(t.expiresAt)}` : 'no expiry'}
                      </p>
                    </div>
                    {state.active ? (
                      <ConfirmDialog
                        trigger={
                          <Button variant="outline" size="sm">
                            Revoke
                          </Button>
                        }
                        title={`Revoke "${t.name}"?`}
                        description="Anything using this token stops working at once. This cannot be undone."
                        confirmLabel="Revoke token"
                        destructive
                        onConfirm={() =>
                          revoke.mutateAsync(t.id).then(
                            () => void toast.success(`Revoked "${t.name}"`),
                            (err: unknown) => void toast.error(describeError(err)),
                          )
                        }
                      />
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Using a token</CardTitle>
          <CardDescription>Send it as a bearer token. No cookie or CSRF header is needed.</CardDescription>
        </CardHeader>
        <CardContent>
          <pre className="overflow-x-auto rounded-md bg-muted p-3 text-xs">
            <code>{example}</code>
          </pre>
        </CardContent>
      </Card>
    </div>
  );
}

export { ApiTokensPage as Component };
