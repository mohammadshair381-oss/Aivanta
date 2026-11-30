// Add or edit a notification channel (P11-04): the in-app bell, a Slack/Discord/generic webhook,
// or email through the workspace SMTP server.
import { type Channel, type SaveChannel, saveChannelSchema } from '@triggerx/shared';
import { useId, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { ApiRequestError, describeError } from '@/lib/api/client';
import { useSaveChannel } from '@/lib/api/monitoring-hooks';
import { CHANNEL_TYPE_LABELS, WEBHOOK_FORMAT_LABELS } from './alert-meta';

type Kind = Channel['config']['type'];
type Format = keyof typeof WEBHOOK_FORMAT_LABELS;

export function ChannelDialog({
  channel,
  open,
  onOpenChange,
}: {
  channel: Channel | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const id = useId();
  const save = useSaveChannel();
  const config = channel?.config;
  const [name, setName] = useState(channel?.name ?? '');
  const [type, setType] = useState<Kind>(config?.type ?? 'webhook');
  const [url, setUrl] = useState(config?.type === 'webhook' ? config.url : '');
  const [format, setFormat] = useState<Format>(config?.type === 'webhook' ? config.format : 'slack');
  const [to, setTo] = useState(config?.type === 'email' ? config.to.join(', ') : '');
  const [enabled, setEnabled] = useState(channel?.enabled ?? true);
  const [problems, setProblems] = useState<string[]>([]);

  const body = (): SaveChannel => ({
    name,
    enabled,
    config:
      type === 'webhook'
        ? { type, url, format }
        : type === 'email'
          ? { type, to: to.split(/[\s,;]+/).filter(Boolean) }
          : { type: 'in_app' },
  });

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = saveChannelSchema.safeParse(body());
    if (!parsed.success) {
      setProblems(parsed.error.issues.map((i) => i.message));
      return;
    }
    setProblems([]);
    try {
      await save.mutateAsync({ id: channel?.id ?? null, body: parsed.data });
      toast.success(channel ? `Saved "${parsed.data.name}"` : `Added "${parsed.data.name}"`);
      onOpenChange(false);
    } catch (err) {
      if (err instanceof ApiRequestError && Array.isArray(err.details)) {
        setProblems((err.details as Array<{ message: string }>).map((d) => d.message));
      } else toast.error(describeError(err));
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={submit} noValidate className="space-y-5">
          <DialogHeader>
            <DialogTitle>{channel ? 'Edit channel' : 'Add channel'}</DialogTitle>
            <DialogDescription>
              Where alert notices go. Nothing is sent until an alert fires or you send a test.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1">
            <Label htmlFor={`${id}-name`}>Name</Label>
            <Input
              id={`${id}-name`}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="#ops-alerts"
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor={`${id}-type`}>Type</Label>
            <Select value={type} onValueChange={(v) => setType(v as Kind)}>
              <SelectTrigger id={`${id}-type`} className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(Object.keys(CHANNEL_TYPE_LABELS) as Kind[]).map((k) => (
                  <SelectItem key={k} value={k}>
                    {CHANNEL_TYPE_LABELS[k]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {type === 'webhook' ? (
            <>
              <div className="space-y-1">
                <Label htmlFor={`${id}-url`}>Webhook URL</Label>
                <Input
                  id={`${id}-url`}
                  type="url"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="https://hooks.slack.com/services/…"
                />
                <p className="text-xs text-muted-foreground">Private network addresses are refused.</p>
              </div>
              <div className="space-y-1">
                <Label htmlFor={`${id}-format`}>Message format</Label>
                <Select value={format} onValueChange={(v) => setFormat(v as Format)}>
                  <SelectTrigger id={`${id}-format`} className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(Object.keys(WEBHOOK_FORMAT_LABELS) as Format[]).map((f) => (
                      <SelectItem key={f} value={f}>
                        {WEBHOOK_FORMAT_LABELS[f]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </>
          ) : null}
          {type === 'email' ? (
            <div className="space-y-1">
              <Label htmlFor={`${id}-to`}>Recipients</Label>
              <Input
                id={`${id}-to`}
                value={to}
                onChange={(e) => setTo(e.target.value)}
                placeholder="oncall@example.com, ops@example.com"
              />
              <p className="text-xs text-muted-foreground">
                Sent through the server set under Settings → Email.
              </p>
            </div>
          ) : null}
          {type === 'in_app' ? (
            <p className="text-sm text-muted-foreground">
              Notices appear under the bell for everyone in the workspace.
            </p>
          ) : null}
          <div className="flex items-center gap-2">
            <Switch id={`${id}-enabled`} checked={enabled} onCheckedChange={setEnabled} />
            <Label htmlFor={`${id}-enabled`}>On</Label>
          </div>
          {problems.length ? (
            <ul role="alert" className="list-disc space-y-1 pl-5 text-sm text-destructive">
              {problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={save.isPending}>
              {save.isPending ? 'Saving…' : channel ? 'Save channel' : 'Add channel'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
