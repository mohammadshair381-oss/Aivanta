import type { User } from '@triggerx/shared';
import { UsersIcon } from 'lucide-react';
import { DataTable, type DataTableColumn } from '@/components/common/data-table';
import { EmptyState } from '@/components/common/states';
import { Badge } from '@/components/ui/badge';
import { useUsers } from '@/lib/api/hooks';
import { formatRelative } from '@/lib/format';

const columns: DataTableColumn<User>[] = [
  {
    id: 'name',
    header: 'Member',
    sortValue: (u) => u.name,
    cell: (u) => (
      <div>
        <p className="font-medium">{u.name}</p>
        <p className="text-xs text-muted-foreground">{u.email}</p>
      </div>
    ),
  },
  {
    id: 'role',
    header: 'Role',
    sortValue: (u) => u.role,
    cell: (u) => (
      <Badge variant="outline" className="capitalize">
        {u.role}
      </Badge>
    ),
  },
  {
    id: 'status',
    header: 'Status',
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
    hideBelow: 'md',
    sortValue: (u) => (u.lastLoginAt ? Date.parse(u.lastLoginAt) : null),
    cell: (u) => (u.lastLoginAt ? formatRelative(u.lastLoginAt) : 'Never'),
  },
];

export function UsersPage() {
  const { data, isPending, error, refetch } = useUsers();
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
      empty={<EmptyState icon={UsersIcon} title="No members" description="Members you add appear here." />}
    />
  );
}

export { UsersPage as Component };
