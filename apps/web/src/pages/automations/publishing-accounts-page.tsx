// /automations/accounts: the Facebook Pages automations publish to. Admins connect a Page with its
// access token; the token is encrypted on the server and never shown again.
import type { PublishingAccount } from '@aivanta/shared';
import {
  CircleCheckIcon,
  CircleDashedIcon,
  CircleXIcon,
  PlugZapIcon,
  PlusIcon,
  Trash2Icon,
} from 'lucide-react';
import { useId, useState } from 'react';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { PageHeader } from '@/components/common/page-header';
import { EmptyState, ErrorState, TableSkeleton } from '@/components/common/states';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  useCheckPublishingAccount,
  useDeletePublishingAccount,
  usePublishingAccounts,
  useSavePublishingAccount,
} from '@/lib/api/automation-hooks';
import { describeError } from '@/lib/api/client';
import { formatRelative } from '@/lib/format';
import { usePermissions } from '@/lib/permissions';
import { cn } from '@/lib/utils';

const fail = (error: unknown) => void toast.error(describeError(error));

const STATUS = {
  ok: {
    label: 'Connected',
    icon: CircleCheckIcon,
    className: 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300',
  },
  error: {
    label: 'Not working',
    icon: CircleXIcon,
    className: 'bg-red-500/15 text-red-800 dark:text-red-300',
  },
  untested: { label: 'Not checked yet', icon: CircleDashedIcon, className: 'bg-muted text-muted-foreground' },
} as const;

function AccountStatus({ status }: { status: PublishingAccount['status'] }) {
  const { label, icon: Icon, className } = STATUS[status];
  return (
    <span
      className={cn('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium', className)}
    >
      <Icon className="size-3.5" aria-hidden="true" />
      {label}
    </span>
  );
}

function ConnectPage() {
  const id = useId();
  const save = useSavePublishingAccount();
  const check = useCheckPublishingAccount();
  const [name, setName] = useState('');
  const [pageId, setPageId] = useState('');
  const [accessToken, setAccessToken] = useState('');
  const valid = name.trim().length > 0 && /^\d{5,32}$/.test(pageId.trim()) && accessToken.trim().length >= 20;
  return (
    <form
      className="grid gap-3 lg:grid-cols-[minmax(0,14rem)_minmax(0,12rem)_minmax(0,1fr)_auto] lg:items-end"
      onSubmit={(event) => {
        event.preventDefault();
        save
          .mutateAsync({
            body: { name: name.trim(), pageId: pageId.trim(), accessToken: accessToken.trim() },
          })
          .then(async (account) => {
            setName('');
            setPageId('');
            setAccessToken('');
            // Check right away, so a wrong token or Page ID shows before an automation depends on it.
            const result = await check.mutateAsync(account.id);
            if (result.ok) toast.success(`Connected ${result.account.pageName ?? account.name}`);
            else
              toast.error(`Saved, but the Page could not be reached: ${result.message ?? 'unknown error'}`);
          })
          .catch(fail);
      }}
    >
      <div className="space-y-1">
        <Label htmlFor={`${id}-name`}>Name</Label>
        <Input
          id={`${id}-name`}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Shop Page"
        />
      </div>
      <div className="space-y-1">
        <Label htmlFor={`${id}-page`}>Page ID</Label>
        <Input
          id={`${id}-page`}
          value={pageId}
          onChange={(e) => setPageId(e.target.value)}
          inputMode="numeric"
          placeholder="123456789012345"
          className="font-mono"
          autoComplete="off"
        />
      </div>
      <div className="space-y-1">
        <Label htmlFor={`${id}-token`}>Page access token</Label>
        <Input
          id={`${id}-token`}
          type="password"
          value={accessToken}
          onChange={(e) => setAccessToken(e.target.value)}
          autoComplete="new-password"
        />
      </div>
      <Button type="submit" disabled={!valid || save.isPending || check.isPending}>
        <PlusIcon aria-hidden="true" />
        Connect Page
      </Button>
    </form>
  );
}

function ReplaceToken({ account }: { account: PublishingAccount }) {
  const save = useSavePublishingAccount();
  const [open, setOpen] = useState(false);
  const [accessToken, setAccessToken] = useState('');
  if (!open) {
    return (
      <Button variant="ghost" size="sm" onClick={() => setOpen(true)}>
        Replace token
      </Button>
    );
  }
  return (
    <form
      className="flex gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        save
          .mutateAsync({
            id: account.id,
            body: {
              name: account.name,
              pageId: account.pageId,
              graphApiVersion: account.graphApiVersion,
              accessToken: accessToken.trim(),
            },
          })
          .then(() => {
            toast.success(`Replaced the token of ${account.name}. Check it to confirm it works.`);
            setOpen(false);
            setAccessToken('');
          }, fail);
      }}
    >
      <Input
        type="password"
        aria-label={`New access token for ${account.name}`}
        value={accessToken}
        onChange={(e) => setAccessToken(e.target.value)}
        className="h-8 w-44"
        autoComplete="new-password"
      />
      <Button size="sm" type="submit" disabled={accessToken.trim().length < 20 || save.isPending}>
        Save
      </Button>
    </form>
  );
}

function AccountRow({ account, isAdmin }: { account: PublishingAccount; isAdmin: boolean }) {
  const check = useCheckPublishingAccount();
  const remove = useDeletePublishingAccount();
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 p-3">
      <div className="min-w-0 space-y-1">
        <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
          {account.name}
          <AccountStatus status={account.status} />
        </p>
        <p className="text-xs text-muted-foreground">
          Facebook Page {account.pageName ? `“${account.pageName}”, ` : ''}
          <span className="font-mono">{account.pageId}</span>, token {account.tokenPreview ?? 'not set'}
          {account.lastCheckedAt ? `, checked ${formatRelative(account.lastCheckedAt)}` : ''}
        </p>
        {account.lastError ? (
          <p role="alert" className="text-xs text-destructive">
            {account.lastError}
          </p>
        ) : null}
      </div>
      {isAdmin ? (
        <div className="flex flex-wrap items-center gap-1">
          <Button
            variant="outline"
            size="sm"
            disabled={check.isPending}
            onClick={() =>
              check.mutateAsync(account.id).then((result) => {
                if (result.ok) toast.success(`${account.name} is connected`);
                else toast.error(result.message ?? 'The Page could not be reached');
              }, fail)
            }
          >
            <PlugZapIcon aria-hidden="true" />
            {check.isPending ? 'Checking…' : 'Check'}
          </Button>
          <ReplaceToken account={account} />
          <ConfirmDialog
            trigger={
              <Button variant="ghost" size="icon" aria-label={`Remove ${account.name}`}>
                <Trash2Icon aria-hidden="true" />
              </Button>
            }
            title={`Remove ${account.name}?`}
            description="Its stored token is deleted. An account that an automation still uses cannot be removed."
            confirmLabel="Remove account"
            destructive
            onConfirm={() =>
              remove.mutateAsync(account.id).then(() => void toast.success(`Removed ${account.name}`), fail)
            }
          />
        </div>
      ) : null}
    </li>
  );
}

export function PublishingAccountsPage() {
  const { data, isPending, error, refetch } = usePublishingAccounts();
  const { isAdmin } = usePermissions();
  return (
    <>
      <PageHeader
        title="Publishing accounts"
        description="The Facebook Pages your automations publish to, through Meta’s official Graph API."
      />
      <Card>
        <CardHeader>
          <CardTitle>Facebook Pages</CardTitle>
          <CardDescription>
            You need a Page access token from your own Meta app with the{' '}
            <code className="font-mono">pages_manage_posts</code> and{' '}
            <code className="font-mono">pages_read_engagement</code> permissions. The token is encrypted and
            never shown again. Only admins can connect or remove a Page.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          {isAdmin ? <ConnectPage /> : null}
          {error ? (
            <ErrorState
              title="Could not load publishing accounts"
              error={error}
              onRetry={() => void refetch()}
            />
          ) : isPending ? (
            <TableSkeleton rows={2} columns={3} />
          ) : data.items.length === 0 ? (
            <EmptyState
              icon={PlugZapIcon}
              title="No Page connected yet"
              description={
                isAdmin
                  ? 'Enter a name, the Page ID and its access token above.'
                  : 'Ask an admin to connect a Facebook Page.'
              }
            />
          ) : (
            <ul className="divide-y rounded-lg border" aria-label="Publishing accounts">
              {data.items.map((account) => (
                <AccountRow key={account.id} account={account} isAdmin={isAdmin} />
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </>
  );
}

export { PublishingAccountsPage as Component };
