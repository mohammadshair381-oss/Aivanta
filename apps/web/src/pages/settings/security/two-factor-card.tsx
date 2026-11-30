// Two-factor sign-in (P11-07): set up an authenticator app, keep recovery codes, turn it off, and
// (admins) require it for every member.
import type { TwoFactorSetup } from '@triggerx/shared';
import { CopyIcon, ShieldCheckIcon } from 'lucide-react';
import { useId, useState } from 'react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { describeError } from '@/lib/api/client';
import {
  useDisableTwoFactor,
  useEnableTwoFactor,
  useRegenerateRecoveryCodes,
  useSecuritySettings,
  useStartTwoFactorSetup,
  useTwoFactor,
  useUpdateSecuritySettings,
} from '@/lib/api/security-hooks';
import { saveBlob } from '@/lib/api/client';
import { formatDateTime } from '@/lib/format';
import { usePermissions } from '@/lib/permissions';

const groupSecret = (secret: string) => secret.replace(/(.{4})/g, '$1 ').trim();

function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const text = codes.join('\n');
  return (
    <div className="space-y-3 rounded-md border p-4" role="region" aria-label="Recovery codes">
      <p className="text-sm font-medium">Save your recovery codes</p>
      <p className="text-sm text-muted-foreground">
        Each code signs you in once if you lose your phone. They are shown only now.
      </p>
      <ul className="grid grid-cols-2 gap-x-6 gap-y-1 font-mono text-sm">
        {codes.map((c) => (
          <li key={c}>{c}</li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() =>
            navigator.clipboard.writeText(text).then(
              () => void toast.success('Copied'),
              () => undefined,
            )
          }
        >
          <CopyIcon aria-hidden="true" />
          Copy
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() =>
            saveBlob(new Blob([`${text}\n`], { type: 'text/plain' }), 'triggerx-recovery-codes.txt')
          }
        >
          Download
        </Button>
        <Button type="button" size="sm" onClick={onDone}>
          I saved them
        </Button>
      </div>
    </div>
  );
}

function SetupFlow({ onFinished }: { onFinished: (codes: string[]) => void }) {
  const id = useId();
  const start = useStartTwoFactorSetup();
  const enable = useEnableTwoFactor();
  const [setup, setSetup] = useState<TwoFactorSetup | null>(null);
  const [code, setCode] = useState('');
  const [problem, setProblem] = useState<string | null>(null);

  if (!setup) {
    return (
      <Button
        onClick={() =>
          start.mutateAsync().then(setSetup, (err: unknown) => void toast.error(describeError(err)))
        }
        disabled={start.isPending}
      >
        <ShieldCheckIcon aria-hidden="true" />
        Set up two-factor sign-in
      </Button>
    );
  }
  return (
    <form
      noValidate
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (!/^\d{6}$/.test(code.trim())) {
          setProblem('Enter the 6-digit code from your app');
          return;
        }
        setProblem(null);
        enable.mutateAsync({ secret: setup.secret, code: code.trim() }).then(
          (res) => onFinished(res.recoveryCodes),
          (err: unknown) => setProblem(describeError(err)),
        );
      }}
    >
      <ol className="list-decimal space-y-3 pl-5 text-sm">
        <li>
          In your authenticator app (1Password, Google Authenticator, Authy…), add an account with this key:
          <div className="mt-2 flex items-center gap-2">
            <code className="rounded bg-muted px-2 py-1 font-mono text-sm break-all" aria-label="Setup key">
              {groupSecret(setup.secret)}
            </code>
            <Button
              type="button"
              variant="outline"
              size="icon"
              aria-label="Copy setup key"
              onClick={() =>
                navigator.clipboard.writeText(setup.secret).then(
                  () => void toast.success('Copied'),
                  () => undefined,
                )
              }
            >
              <CopyIcon aria-hidden="true" />
            </Button>
          </div>
          <a href={setup.otpauthUrl} className="mt-1 inline-block text-xs underline underline-offset-4">
            Open in an authenticator app on this device
          </a>
        </li>
        <li>
          <Label htmlFor={`${id}-code`}>Enter the 6-digit code it shows</Label>
          <Input
            id={`${id}-code`}
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={code}
            onChange={(e) => setCode(e.target.value)}
            className="mt-2 w-36 font-mono tracking-widest"
            aria-invalid={problem ? true : undefined}
          />
        </li>
      </ol>
      {problem ? (
        <p role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      ) : null}
      <div className="flex gap-2">
        <Button type="submit" disabled={enable.isPending}>
          {enable.isPending ? 'Checking…' : 'Turn on'}
        </Button>
        <Button type="button" variant="ghost" onClick={() => setSetup(null)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function ManageTwoFactor({
  requiredByWorkspace,
  onCodes,
}: {
  requiredByWorkspace: boolean;
  onCodes: (c: string[]) => void;
}) {
  const id = useId();
  const disable = useDisableTwoFactor();
  const regenerate = useRegenerateRecoveryCodes();
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  return (
    <div className="grid gap-6 md:grid-cols-2">
      <form
        noValidate
        className="space-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          regenerate.mutateAsync({ code: code.trim() }).then(
            (res) => {
              setCode('');
              onCodes(res.recoveryCodes);
            },
            (err: unknown) => void toast.error(describeError(err)),
          );
        }}
      >
        <Label htmlFor={`${id}-regen`}>New recovery codes</Label>
        <p className="text-xs text-muted-foreground">
          Replaces all existing codes. Enter a code from your app.
        </p>
        <div className="flex gap-2">
          <Input
            id={`${id}-regen`}
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={code}
            onChange={(e) => setCode(e.target.value)}
            className="w-32 font-mono"
          />
          <Button type="submit" variant="outline" disabled={regenerate.isPending}>
            Replace codes
          </Button>
        </div>
      </form>
      <form
        noValidate
        className="space-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          disable.mutateAsync({ password }).then(
            () => {
              setPassword('');
              toast.success('Two-factor sign-in is off');
            },
            (err: unknown) => void toast.error(describeError(err)),
          );
        }}
      >
        <Label htmlFor={`${id}-pw`}>Turn off two-factor sign-in</Label>
        <p className="text-xs text-muted-foreground">
          {requiredByWorkspace
            ? 'Your workspace requires it, so it cannot be turned off.'
            : 'Confirm with your password.'}
        </p>
        <div className="flex gap-2">
          <Input
            id={`${id}-pw`}
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            disabled={requiredByWorkspace}
            className="w-48"
          />
          <Button
            type="submit"
            variant="outline"
            disabled={requiredByWorkspace || !password || disable.isPending}
          >
            Turn off
          </Button>
        </div>
      </form>
    </div>
  );
}

export function TwoFactorCard() {
  const id = useId();
  const { isAdmin } = usePermissions();
  const status = useTwoFactor();
  const settings = useSecuritySettings(isAdmin);
  const update = useUpdateSecuritySettings();
  const [codes, setCodes] = useState<string[] | null>(null);

  return (
    <Card className="max-w-2xl">
      <CardHeader>
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle>Two-factor sign-in</CardTitle>
          {status.data ? (
            <Badge variant={status.data.enabled ? 'secondary' : 'outline'}>
              {status.data.enabled ? 'On' : 'Off'}
            </Badge>
          ) : null}
        </div>
        <CardDescription>After your password, enter a code from an authenticator app.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {status.data?.requiredByWorkspace && !status.data.enabled ? (
          <p role="status" className="rounded-md border border-amber-500/50 bg-amber-500/10 p-3 text-sm">
            Your workspace requires two-factor sign-in. Set it up to keep using TriggerX.
          </p>
        ) : null}
        {codes ? (
          <RecoveryCodes codes={codes} onDone={() => setCodes(null)} />
        ) : status.data?.enabled ? (
          <>
            <p className="text-sm text-muted-foreground">
              On since {formatDateTime(status.data.enabledAt)}. {status.data.recoveryCodesLeft} recovery codes
              left.
            </p>
            <ManageTwoFactor requiredByWorkspace={status.data.requiredByWorkspace} onCodes={setCodes} />
          </>
        ) : status.data ? (
          <SetupFlow onFinished={setCodes} />
        ) : null}
        {isAdmin && settings.data ? (
          <div className="flex items-start gap-3 border-t pt-5">
            <Switch
              id={`${id}-require`}
              checked={settings.data.require2fa}
              disabled={update.isPending}
              onCheckedChange={(require2fa) =>
                update.mutateAsync({ require2fa }).then(
                  () =>
                    void toast.success(
                      require2fa
                        ? 'Everyone must now use two-factor sign-in'
                        : 'Two-factor sign-in is optional',
                    ),
                  (err: unknown) => void toast.error(describeError(err)),
                )
              }
            />
            <div className="space-y-1">
              <Label htmlFor={`${id}-require`}>Require for every member</Label>
              <p className="text-xs text-muted-foreground">
                Members without it are sent here to set it up before they can do anything else.
              </p>
            </div>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
