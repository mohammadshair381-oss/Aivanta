// Settings → Email (P10-02, admins): the SMTP server workflow notify steps send email through.
// The password is a stored secret, picked by name, so it is never shown or sent back.
import type { EmailSettings } from '@triggerx/shared';
import { useId, useState } from 'react';
import { toast } from 'sonner';
import { ErrorState, PageSkeleton } from '@/components/common/states';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { useSecrets } from '@/lib/api/browser-hooks';
import { describeError } from '@/lib/api/client';
import { useEmailSettings, useSaveEmailSettings } from '@/lib/api/workflow-hooks';
import { usePermissions } from '@/lib/permissions';

const NO_PASSWORD = '__none__';

export function EmailPage() {
  const { isAdmin } = usePermissions();
  const settings = useEmailSettings();
  if (!isAdmin) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Email</CardTitle>
          <CardDescription>Only admins can see and change the mail server.</CardDescription>
        </CardHeader>
      </Card>
    );
  }
  if (settings.error) {
    return (
      <ErrorState
        title="Could not load the email settings"
        error={settings.error}
        onRetry={() => void settings.refetch()}
      />
    );
  }
  if (settings.isPending) return <PageSkeleton />;
  return <EmailForm initial={settings.data} />;
}

function EmailForm({ initial }: { initial: EmailSettings }) {
  const save = useSaveEmailSettings();
  const secrets = useSecrets();
  const [value, setValue] = useState(initial);
  const ids = {
    host: useId(),
    port: useId(),
    user: useId(),
    from: useId(),
    secret: useId(),
    secure: useId(),
  };
  const set = <K extends keyof EmailSettings>(key: K, v: EmailSettings[K]) =>
    setValue((s) => ({ ...s, [key]: v }));
  return (
    <Card>
      <CardHeader>
        <CardTitle>Email</CardTitle>
        <CardDescription>
          The SMTP server workflow “Notify” steps send email through. Store the password under Secrets, then
          pick it here.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form
          className="grid max-w-2xl gap-4 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutateAsync(value).then(
              () => void toast.success('Email settings saved'),
              (err: unknown) => void toast.error(describeError(err)),
            );
          }}
        >
          <div className="space-y-1">
            <Label htmlFor={ids.host}>Server</Label>
            <Input
              id={ids.host}
              value={value.host}
              placeholder="smtp.example.com"
              onChange={(e) => set('host', e.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor={ids.port}>Port</Label>
            <Input
              id={ids.port}
              type="number"
              value={value.port}
              onChange={(e) => set('port', Number(e.target.value) || 587)}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor={ids.user}>User name</Label>
            <Input
              id={ids.user}
              value={value.username}
              autoComplete="off"
              onChange={(e) => set('username', e.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor={ids.secret}>Password (a secret)</Label>
            <Select
              value={value.passwordSecret ?? NO_PASSWORD}
              onValueChange={(v) => set('passwordSecret', v === NO_PASSWORD ? null : v)}
            >
              <SelectTrigger id={ids.secret} className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_PASSWORD}>No password</SelectItem>
                {(secrets.data?.items ?? []).map((s) => (
                  <SelectItem key={s.id} value={s.name}>
                    {s.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1 sm:col-span-2">
            <Label htmlFor={ids.from}>From</Label>
            <Input
              id={ids.from}
              value={value.from}
              placeholder="TriggerX <bot@example.com>"
              onChange={(e) => set('from', e.target.value)}
            />
          </div>
          <div className="flex items-center gap-3 sm:col-span-2">
            <Switch id={ids.secure} checked={value.secure} onCheckedChange={(v) => set('secure', v)} />
            <Label htmlFor={ids.secure} className="font-normal">
              Use TLS from the start (usually port 465); otherwise TLS is used when the server offers it
            </Label>
          </div>
          <div className="sm:col-span-2">
            <Button type="submit" disabled={save.isPending}>
              Save
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

export { EmailPage as Component };
