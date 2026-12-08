// Settings → Audit log (P11-05): who did what and when, filtered by person, action, resource and
// date, with a CSV export of the filtered events. Admins only.
import { apiRoutes } from '@aivanta/shared';
import { DownloadIcon, FilterXIcon, ShieldIcon } from 'lucide-react';
import { useId, useState } from 'react';
import { useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { DatePicker } from '@/components/common/date-picker';
import { JsonViewer } from '@/components/common/json-viewer';
import { EmptyState, ErrorState, TableSkeleton } from '@/components/common/states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { apiDownload, describeError, withQuery } from '@/lib/api/client';
import { useUsers } from '@/lib/api/hooks';
import { type AuditFilters, auditQueryParams, useAuditLog } from '@/lib/api/monitoring-hooks';
import { formatDateTime } from '@/lib/format';
import { usePermissions } from '@/lib/permissions';
import { toDateKey } from '@/lib/time';

const ANY = '__any__';
const RESOURCES = [
  'user',
  'setting',
  'provider',
  'prompt',
  'trigger',
  'run',
  'workflow',
  'browser_task',
  'secret',
  'browser_session',
  'api_token',
  'alert_rule',
  'channel',
];
const ACTION_GROUPS = [
  { value: 'user.login', label: 'Sign-ins' },
  { value: 'user.', label: 'Users and accounts' },
  { value: 'settings.', label: 'Settings' },
  { value: 'secret.', label: 'Secrets' },
  { value: 'api_token.', label: 'API tokens' },
  { value: 'run.', label: 'Runs' },
  { value: 'trigger.', label: 'Triggers' },
  { value: 'prompt.', label: 'Prompts' },
  { value: 'workflow.', label: 'Workflows' },
  { value: 'provider.', label: 'Providers' },
];

/** `YYYY-MM-DD` from a date input as the start of that day in the viewer's timezone. */
const dayStart = (value: string) => (value ? new Date(`${value}T00:00:00`).toISOString() : undefined);
const nextDay = (value: string) => {
  if (!value) return undefined;
  const d = new Date(`${value}T00:00:00`);
  d.setDate(d.getDate() + 1);
  return d.toISOString();
};

export function AuditPage() {
  const id = useId();
  const { isAdmin } = usePermissions();
  const [params, setParams] = useSearchParams();
  const users = useUsers(isAdmin);
  const [exporting, setExporting] = useState(false);
  const today = toDateKey(new Date());
  const fromDay = params.get('from') ?? '';
  const toDay = params.get('to') ?? '';
  const filters: AuditFilters = {
    actor: params.get('actor') ?? undefined,
    action: params.get('action') ?? undefined,
    resource: params.get('resource') ?? undefined,
    from: dayStart(fromDay),
    to: nextDay(toDay),
    page: Number(params.get('page') ?? 1) || 1,
  };
  const log = useAuditLog(filters, isAdmin);
  const set = (key: string, value: string | undefined) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (value) next.set(key, value);
        else next.delete(key);
        if (key !== 'page') next.delete('page');
        return next;
      },
      { replace: true },
    );

  if (!isAdmin) {
    return (
      <EmptyState
        icon={ShieldIcon}
        title="Admins only"
        description="Ask a workspace admin to review the audit log."
      />
    );
  }

  const exportCsv = async () => {
    setExporting(true);
    try {
      await apiDownload(
        withQuery(apiRoutes.auditExport, auditQueryParams(filters)),
        `aivanta-audit-${new Date().toISOString().slice(0, 10)}.csv`,
      );
    } catch (err) {
      toast.error(describeError(err));
    } finally {
      setExporting(false);
    }
  };

  const total = log.data?.total ?? 0;
  const page = filters.page ?? 1;
  const pages = Math.max(1, Math.ceil(total / 50));
  const filtered = Boolean(filters.actor || filters.action || filters.resource || fromDay || toDay);

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 space-y-0">
        <div className="space-y-1.5">
          <CardTitle>Audit log</CardTitle>
          <CardDescription>
            Sign-ins, member, definition, run, secret and setting changes. Newest first.
          </CardDescription>
        </div>
        <Button variant="outline" onClick={() => void exportCsv()} disabled={exporting}>
          <DownloadIcon aria-hidden="true" />
          {exporting ? 'Exporting…' : 'Export CSV'}
        </Button>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <div className="space-y-1">
            <Label htmlFor={`${id}-actor`}>Person</Label>
            <Select
              value={filters.actor ?? ANY}
              onValueChange={(v) => set('actor', v === ANY ? undefined : v)}
            >
              <SelectTrigger id={`${id}-actor`} className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ANY}>Anyone</SelectItem>
                {(users.data?.items ?? []).map((u) => (
                  <SelectItem key={u.id} value={u.id}>
                    {u.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label htmlFor={`${id}-action`}>Action</Label>
            <Select
              value={filters.action ?? ANY}
              onValueChange={(v) => set('action', v === ANY ? undefined : v)}
            >
              <SelectTrigger id={`${id}-action`} className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ANY}>Any action</SelectItem>
                {ACTION_GROUPS.map((a) => (
                  <SelectItem key={a.value} value={a.value}>
                    {a.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label htmlFor={`${id}-resource`}>Resource</Label>
            <Select
              value={filters.resource ?? ANY}
              onValueChange={(v) => set('resource', v === ANY ? undefined : v)}
            >
              <SelectTrigger id={`${id}-resource`} className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ANY}>Any resource</SelectItem>
                {RESOURCES.map((r) => (
                  <SelectItem key={r} value={r}>
                    {r.replace('_', ' ')}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label htmlFor={`${id}-from`}>From</Label>
            <DatePicker
              id={`${id}-from`}
              value={fromDay}
              today={today}
              max={toDay || today}
              shortcuts="past"
              optional
              placeholder="Any date"
              onChange={(day) => set('from', day || undefined)}
              className="w-full"
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor={`${id}-to`}>To</Label>
            <DatePicker
              id={`${id}-to`}
              value={toDay}
              today={today}
              min={fromDay || undefined}
              max={today}
              shortcuts="past"
              optional
              placeholder="Any date"
              onChange={(day) => set('to', day || undefined)}
              className="w-full"
            />
          </div>
        </div>
        {filtered ? (
          <Button variant="ghost" size="sm" onClick={() => setParams({}, { replace: true })}>
            <FilterXIcon aria-hidden="true" />
            Clear filters
          </Button>
        ) : null}

        {log.error ? (
          <ErrorState error={log.error} onRetry={() => void log.refetch()} />
        ) : log.isPending ? (
          <TableSkeleton rows={8} columns={4} />
        ) : log.data.items.length === 0 ? (
          <EmptyState
            title="No events"
            description={
              filtered ? 'Nothing matches these filters.' : 'Actions appear here as people use Aivanta.'
            }
          />
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableCaption className="sr-only">Audit events</TableCaption>
              <TableHeader>
                <TableRow>
                  <TableHead>When</TableHead>
                  <TableHead>Who</TableHead>
                  <TableHead>Action</TableHead>
                  <TableHead className="hidden md:table-cell">Resource</TableHead>
                  <TableHead className="hidden lg:table-cell">IP</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {log.data.items.map((e) => (
                  <TableRow key={e.id} className="align-top">
                    <TableCell className="text-xs whitespace-nowrap">
                      <time dateTime={e.at}>{formatDateTime(e.at)}</time>
                    </TableCell>
                    <TableCell className="text-sm">
                      {e.actor ? (
                        <>
                          {e.actor.name}
                          <span className="block text-xs text-muted-foreground">{e.actor.email}</span>
                        </>
                      ) : (
                        <span className="text-muted-foreground">Anonymous</span>
                      )}
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <code className="text-xs">{e.action}</code>
                        {e.outcome === 'failure' ? (
                          <Badge
                            variant="outline"
                            className="border-red-500/50 text-red-700 dark:text-red-300"
                          >
                            failed
                          </Badge>
                        ) : null}
                      </div>
                      {Object.keys(e.metadata).length ? (
                        <details className="mt-1 text-xs">
                          <summary className="cursor-pointer text-muted-foreground">Details</summary>
                          <JsonViewer value={e.metadata} label={`Details of ${e.action}`} />
                        </details>
                      ) : null}
                    </TableCell>
                    <TableCell className="hidden text-xs md:table-cell">
                      {e.resource
                        ? `${e.resource.replace('_', ' ')}${e.resourceId ? ` ${e.resourceId}` : ''}`
                        : '—'}
                    </TableCell>
                    <TableCell className="hidden text-xs lg:table-cell">{e.ip ?? '—'}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
        {total > 50 ? (
          <nav aria-label="Audit log pages" className="flex items-center justify-between gap-2 text-sm">
            <span className="text-muted-foreground">
              Page {page} of {pages} ({total} events)
            </span>
            <div className="flex gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={page <= 1}
                onClick={() => set('page', String(page - 1))}
              >
                Previous
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={page >= pages}
                onClick={() => set('page', String(page + 1))}
              >
                Next
              </Button>
            </div>
          </nav>
        ) : null}
      </CardContent>
    </Card>
  );
}

export { AuditPage as Component };
