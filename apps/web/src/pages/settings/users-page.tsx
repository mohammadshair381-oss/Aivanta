import type { Role, User } from '@triggerx/shared';
import { ShieldIcon, UserCheckIcon, UserXIcon, UsersIcon } from 'lucide-react';
import { useId } from 'react';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { DataTable, type DataTableColumn } from '@/components/common/data-table';
import { EmptyState, PageSkeleton } from '@/components/common/states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { describeError } from '@/lib/api/client';
import {
  useMe,
  useUpdateUser,
  useUpdateWorkspaceSettings,
  useUsers,
  useWorkspaceSettings,
} from '@/lib/api/hooks';
import { formatRelative } from '@/lib/format';
import { AddMemberDialog, ROLE_OPTIONS, ResetPasswordDialog } from './member-dialogs';

function RegistrationSetting() {
  const settings = useWorkspaceSettings();
  const update = useUpdateWorkspaceSettings();
  const switchId = useId();
  return (
    <Card>
      <CardHeader>
        <CardTitle>Open registration</CardTitle>
        <CardDescription>
          When on, anyone who can reach TriggerX can sign up and joins as a viewer.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex items-center gap-3">
        <Switch
          id={switchId}
          checked={settings.data?.registrationOpen ?? false}
          disabled={settings.isPending || update.isPending}
          onCheckedChange={(registrationOpen) =>
            update.mutate(
              { registrationOpen },
              {
                onSuccess: () =>
                  toast.success(registrationOpen ? 'Registration opened' : 'Registration closed'),
                onError: (error) => toast.error(describeError(error)),
              },
            )
          }
        />
        <Label htmlFor={switchId}>Allow anyone to create an account</Label>
      </CardContent>
    </Card>
  );
}

function MembersTable({ currentUserId }: { currentUserId: string }) {
  const { data, isPending, error, refetch } = useUsers();
  const updateUser = useUpdateUser();

  const change = (user: User, patch: { role?: Role; status?: User['status'] }, success: string) =>
    updateUser.mutateAsync({ id: user.id, ...patch }).then(
      () => void toast.success(success),
      (err: unknown) => void toast.error(describeError(err)),
    );

  const columns: DataTableColumn<User>[] = [
    {
      id: 'name',
      header: 'Member',
      sortValue: (u) => u.name,
      cell: (u) => (
        <div className="min-w-0">
          <p className="font-medium">
            {u.name}
            {u.id === currentUserId ? <span className="text-muted-foreground"> (you)</span> : null}
          </p>
          <p className="text-xs break-all text-muted-foreground">{u.email}</p>
        </div>
      ),
    },
    {
      id: 'role',
      header: 'Role',
      sortValue: (u) => u.role,
      cell: (u) => (
        <Select
          value={u.role}
          onValueChange={(role) => void change(u, { role: role as Role }, `${u.name} is now ${role}`)}
        >
          <SelectTrigger size="sm" aria-label={`Role of ${u.name}`} className="w-[110px]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {ROLE_OPTIONS.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ),
    },
    {
      id: 'status',
      header: 'Status',
      hideBelow: 'sm',
      sortValue: (u) => u.status,
      cell: (u) => (
        <Badge variant={u.status === 'active' ? 'secondary' : 'outline'} className="capitalize">
          {u.status}
        </Badge>
      ),
    },
    {
      id: 'lastLogin',
      header: 'Last sign-in',
      hideBelow: 'lg',
      sortValue: (u) => (u.lastLoginAt ? Date.parse(u.lastLoginAt) : null),
      cell: (u) => (u.lastLoginAt ? formatRelative(u.lastLoginAt) : 'Never'),
    },
    {
      id: 'actions',
      header: 'Actions',
      // Always visible: admins must be able to manage members from a phone too.
      className: 'w-0',
      cell: (u) =>
        u.id === currentUserId ? null : (
          <div className="flex justify-end gap-1">
            <ResetPasswordDialog user={u} />
            {u.status === 'active' ? (
              <ConfirmDialog
                trigger={
                  <Button variant="ghost" size="icon" aria-label={`Disable ${u.name}`}>
                    <UserXIcon aria-hidden="true" />
                  </Button>
                }
                title={`Disable ${u.name}?`}
                description="They are signed out everywhere and cannot sign in until re-enabled."
                confirmLabel="Disable member"
                destructive
                onConfirm={() => change(u, { status: 'disabled' }, `${u.name} was disabled`)}
              />
            ) : (
              <Button
                variant="ghost"
                size="icon"
                aria-label={`Enable ${u.name}`}
                onClick={() => void change(u, { status: 'active' }, `${u.name} was enabled`)}
              >
                <UserCheckIcon aria-hidden="true" />
              </Button>
            )}
          </div>
        ),
    },
  ];

  return (
    <DataTable
      caption="Workspace members"
      columns={columns}
      data={data?.items}
      getRowId={(u) => u.id}
      isLoading={isPending}
      error={error}
      onRetry={() => void refetch()}
      searchText={(u) => `${u.name} ${u.email} ${u.role}`}
      searchPlaceholder="Search members"
      initialSort={{ id: 'name', direction: 'asc' }}
      toolbar={<AddMemberDialog />}
      empty={<EmptyState icon={UsersIcon} title="No members" description="Members you add appear here." />}
    />
  );
}

export function UsersPage() {
  const me = useMe();
  if (me.isPending) return <PageSkeleton />;
  if (me.data?.user.role !== 'admin') {
    return (
      <EmptyState
        icon={ShieldIcon}
        title="Only admins can manage members"
        description="Ask a workspace admin if you need someone added or your role changed."
      />
    );
  }
  return (
    <div className="space-y-6">
      <RegistrationSetting />
      <MembersTable currentUserId={me.data.user.id} />
    </div>
  );
}

export { UsersPage as Component };
