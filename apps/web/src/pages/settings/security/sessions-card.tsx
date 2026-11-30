// Your signed-in sessions (P11-07): where you are signed in, and signing out elsewhere.
import { LaptopIcon, SmartphoneIcon, TerminalIcon } from 'lucide-react';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { ErrorState, TableSkeleton } from '@/components/common/states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { describeError } from '@/lib/api/client';
import { useMySessions, useRevokeOtherSessions, useRevokeSession } from '@/lib/api/security-hooks';
import { formatRelative } from '@/lib/format';

/** A short, readable device name from a user-agent string. */
export function describeDevice(userAgent: string | null): {
  label: string;
  kind: 'desktop' | 'mobile' | 'cli';
} {
  if (!userAgent) return { label: 'Unknown device', kind: 'desktop' };
  if (/curl|wget|python|node|postman|insomnia/i.test(userAgent))
    return { label: userAgent.split(/[\s/]/)[0] ?? 'Script', kind: 'cli' };
  const browser = /Edg\//.test(userAgent)
    ? 'Edge'
    : /Firefox\//.test(userAgent)
      ? 'Firefox'
      : /Chrome\//.test(userAgent)
        ? 'Chrome'
        : /Safari\//.test(userAgent)
          ? 'Safari'
          : 'Browser';
  const os = /iPhone|iPad/.test(userAgent)
    ? 'iOS'
    : /Android/.test(userAgent)
      ? 'Android'
      : /Windows/.test(userAgent)
        ? 'Windows'
        : /Mac OS X/.test(userAgent)
          ? 'macOS'
          : /Linux/.test(userAgent)
            ? 'Linux'
            : null;
  return {
    label: os ? `${browser} on ${os}` : browser,
    kind: /iPhone|Android|Mobile/.test(userAgent) ? 'mobile' : 'desktop',
  };
}

const ICONS = { desktop: LaptopIcon, mobile: SmartphoneIcon, cli: TerminalIcon };

export function SessionsCard() {
  const sessions = useMySessions();
  const revoke = useRevokeSession();
  const revokeOthers = useRevokeOtherSessions();
  const others = sessions.data?.items.filter((s) => !s.current).length ?? 0;

  return (
    <Card className="max-w-2xl">
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 space-y-0">
        <div className="space-y-1.5">
          <CardTitle>Where you are signed in</CardTitle>
          <CardDescription>Sign out any session you do not recognise.</CardDescription>
        </div>
        {others > 0 ? (
          <ConfirmDialog
            trigger={<Button variant="outline">Sign out everywhere else</Button>}
            title="Sign out your other sessions?"
            description={`${others} other session${others === 1 ? '' : 's'} will be signed out. This one stays signed in.`}
            confirmLabel="Sign out others"
            onConfirm={() =>
              revokeOthers.mutateAsync().then(
                () => void toast.success('Signed out your other sessions'),
                (err: unknown) => void toast.error(describeError(err)),
              )
            }
          />
        ) : null}
      </CardHeader>
      <CardContent>
        {sessions.error ? (
          <ErrorState error={sessions.error} onRetry={() => void sessions.refetch()} />
        ) : sessions.isPending ? (
          <TableSkeleton rows={2} columns={2} />
        ) : (
          <ul className="divide-y">
            {sessions.data.items.map((s) => {
              const device = describeDevice(s.userAgent);
              const Icon = ICONS[device.kind];
              return (
                <li key={s.id} className="flex items-center justify-between gap-3 py-3">
                  <div className="flex min-w-0 items-center gap-3">
                    <Icon className="size-5 shrink-0 text-muted-foreground" aria-hidden="true" />
                    <div className="min-w-0">
                      <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                        {device.label}
                        {s.current ? <Badge variant="secondary">This device</Badge> : null}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {s.ip ?? 'Unknown IP'} · active {formatRelative(s.lastSeenAt)} · signed in{' '}
                        {formatRelative(s.createdAt)}
                      </p>
                    </div>
                  </div>
                  {s.current ? null : (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={revoke.isPending}
                      onClick={() =>
                        revoke.mutateAsync(s.id).then(
                          () => void toast.success(`Signed out ${device.label}`),
                          (err: unknown) => void toast.error(describeError(err)),
                        )
                      }
                    >
                      Sign out
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
