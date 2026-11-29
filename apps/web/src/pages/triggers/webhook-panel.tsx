// Webhook details (P6-06, P6-11): the private URL, a copyable curl example, and the signing secret,
// which is only fetched when someone asks to see it. Editors can replace the URL or the secret.
import type { TriggerDetail } from '@triggerx/shared';
import { CopyIcon, EyeIcon, EyeOffIcon, RefreshCwIcon } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { describeError } from '@/lib/api/client';
import { useRotateWebhook, useWebhookCredentials } from '@/lib/api/trigger-hooks';

async function copy(text: string, what: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(`${what} copied`);
  } catch {
    toast.error(`Could not copy the ${what.toLowerCase()}. Select it and copy it by hand.`);
  }
}

export function curlExample(url: string, signed: boolean): string {
  const body = `'{"subject": "Hello from my app"}'`;
  if (!signed) {
    return [
      `curl -X POST "${url}" \\`,
      `  -H "Content-Type: application/json" \\`,
      `  -H "Idempotency-Key: order-1001" \\`,
      `  -d ${body}`,
    ].join('\n');
  }
  return [
    `BODY=${body}`,
    'TS=$(date +%s)',
    `SIG="sha256=$(printf '%s.%s' "$TS" "$BODY" | openssl dgst -sha256 -hmac "$SECRET" | sed 's/^.* //')"`,
    `curl -X POST "${url}" \\`,
    `  -H "Content-Type: application/json" \\`,
    `  -H "X-TriggerX-Timestamp: $TS" \\`,
    `  -H "X-TriggerX-Signature: $SIG" \\`,
    `  -d "$BODY"`,
  ].join('\n');
}

function CopyRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center gap-2">
      <code
        aria-label={label}
        className="min-w-0 flex-1 overflow-x-auto rounded-md border bg-muted/40 px-3 py-2 text-xs whitespace-nowrap"
      >
        {value}
      </code>
      <Button
        variant="outline"
        size="icon"
        aria-label={`Copy ${label.toLowerCase()}`}
        onClick={() => void copy(value, label)}
      >
        <CopyIcon aria-hidden="true" />
      </Button>
    </div>
  );
}

export function WebhookPanel({ trigger, canEdit }: { trigger: TriggerDetail; canEdit: boolean }) {
  const [showSecret, setShowSecret] = useState(false);
  const credentials = useWebhookCredentials(trigger.id, showSecret);
  const rotate = useRotateWebhook();
  if (!trigger.webhook) return null;
  const { url, requireSignature } = trigger.webhook;

  const replace = (part: 'url' | 'secret') =>
    rotate.mutateAsync({ id: trigger.id, part }).then(
      () =>
        void toast.success(
          part === 'url' ? 'New URL created. The old one no longer works.' : 'New secret created',
        ),
      (error: unknown) => void toast.error(describeError(error)),
    );

  return (
    <div className="grid gap-6 xl:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle>Webhook URL</CardTitle>
          <CardDescription>
            Send a POST request with a JSON or text body. TriggerX answers 202 with the run ID. Repeat a
            request with the same Idempotency-Key header to get the same run back.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <CopyRow label="Webhook URL" value={url} />
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-medium">Example request</h3>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => void copy(curlExample(url, requireSignature), 'Example')}
              >
                <CopyIcon aria-hidden="true" />
                Copy
              </Button>
            </div>
            <pre
              tabIndex={0}
              aria-label="Example request"
              className="overflow-x-auto rounded-md border bg-muted/40 p-3 text-xs leading-relaxed"
            >
              {curlExample(url, requireSignature)}
            </pre>
          </div>
          {canEdit ? (
            <ConfirmDialog
              trigger={
                <Button variant="outline" size="sm">
                  <RefreshCwIcon aria-hidden="true" />
                  Replace URL
                </Button>
              }
              title="Replace the webhook URL?"
              description="The current URL stops working immediately. Update every system that calls it."
              confirmLabel="Replace URL"
              destructive
              onConfirm={() => replace('url')}
            />
          ) : null}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Signing secret</CardTitle>
          <CardDescription>
            {requireSignature
              ? 'Requests must carry X-TriggerX-Timestamp and an X-TriggerX-Signature of sha256=HMAC(secret, "timestamp.body"). Requests older than 5 minutes are refused.'
              : 'Signatures are optional for this trigger. Turn on "Require a signature" in its settings to refuse unsigned requests.'}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {showSecret && credentials.data ? (
            <CopyRow label="Signing secret" value={credentials.data.secret} />
          ) : (
            <p
              className="rounded-md border bg-muted/40 px-3 py-2 font-mono text-xs text-muted-foreground"
              aria-label="Signing secret hidden"
            >
              whsec_••••••••••••••••
            </p>
          )}
          {credentials.error ? (
            <p className="text-sm text-destructive">{describeError(credentials.error)}</p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setShowSecret((s) => !s)}
              disabled={showSecret && credentials.isPending}
            >
              {showSecret ? <EyeOffIcon aria-hidden="true" /> : <EyeIcon aria-hidden="true" />}
              {showSecret ? 'Hide secret' : 'Show secret'}
            </Button>
            {canEdit ? (
              <ConfirmDialog
                trigger={
                  <Button variant="outline" size="sm">
                    <RefreshCwIcon aria-hidden="true" />
                    Replace secret
                  </Button>
                }
                title="Replace the signing secret?"
                description="Signatures made with the current secret are refused from now on."
                confirmLabel="Replace secret"
                destructive
                onConfirm={() => replace('secret')}
              />
            ) : null}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
