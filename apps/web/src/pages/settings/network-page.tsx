// Settings → Network (P9-09, admins): private hosts browser tasks may open. Everything private,
// loopback or internal is blocked by default; cloud-metadata and link-local addresses always are.
import { useId, useState } from 'react';
import { toast } from 'sonner';
import { ErrorState, PageSkeleton } from '@/components/common/states';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useBrowserNetwork, useSaveBrowserNetwork } from '@/lib/api/browser-hooks';
import { describeError } from '@/lib/api/client';
import { usePermissions } from '@/lib/permissions';

export function NetworkPage() {
  const { data, isPending, error, refetch } = useBrowserNetwork();
  if (error)
    return (
      <ErrorState title="Could not load network settings" error={error} onRetry={() => void refetch()} />
    );
  if (isPending) return <PageSkeleton />;
  return <NetworkForm initial={data.allowedPrivateHosts} />;
}

function NetworkForm({ initial }: { initial: string[] }) {
  const id = useId();
  const save = useSaveBrowserNetwork();
  const { isAdmin } = usePermissions();
  const [text, setText] = useState(() => initial.join('\n'));
  const hosts = [
    ...new Set(
      text
        .split(/[\s,]+/)
        .map((h) => h.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
  return (
    <Card>
      <CardHeader>
        <CardTitle>Network</CardTitle>
        <CardDescription>
          Browser tasks cannot open private or local addresses (your network, this machine) unless the host is
          listed here. Cloud metadata and link-local addresses are always blocked. Each task also has its own
          list of allowed sites.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutateAsync({ allowedPrivateHosts: hosts }).then(
              () => void toast.success('Network settings saved'),
              (err: unknown) => void toast.error(describeError(err)),
            );
          }}
        >
          <div className="space-y-1">
            <Label htmlFor={id}>Private hosts browser tasks may open</Label>
            <Textarea
              id={id}
              rows={4}
              value={text}
              onChange={(e) => setText(e.target.value)}
              disabled={!isAdmin}
              className="font-mono text-xs"
              placeholder={'intranet.local\n127.0.0.1'}
            />
            <p className="text-xs text-muted-foreground">One host name or IP address per line.</p>
          </div>
          {isAdmin ? (
            <Button type="submit" disabled={save.isPending}>
              Save
            </Button>
          ) : (
            <p className="text-sm text-muted-foreground">Only admins can change this.</p>
          )}
        </form>
      </CardContent>
    </Card>
  );
}

export { NetworkPage as Component };
