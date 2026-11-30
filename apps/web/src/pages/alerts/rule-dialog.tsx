// Create or edit an alert rule (P11-03): what to watch, the threshold, and where to send notices.
import { type AlertParams, type AlertRule, type AlertType, saveAlertRuleSchema } from '@triggerx/shared';
import { useId, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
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
import { describeError } from '@/lib/api/client';
import { useChannels, useSaveAlertRule } from '@/lib/api/monitoring-hooks';
import { useTriggers } from '@/lib/api/hooks';
import { ALERT_TYPES, ALERT_TYPE_INFO, CHANNEL_TYPE_LABELS, DEFAULT_PARAMS } from './alert-meta';

const ANY_TRIGGER = '__any__';

function NumberInput({
  id,
  label,
  value,
  onChange,
  suffix,
  min = 1,
  step = 1,
}: {
  id: string;
  label: string;
  value: number;
  onChange: (v: number) => void;
  suffix?: string;
  min?: number;
  step?: number;
}) {
  return (
    <div className="space-y-1">
      <Label htmlFor={id}>{label}</Label>
      <div className="flex items-center gap-2">
        <Input
          id={id}
          type="number"
          inputMode="decimal"
          min={min}
          step={step}
          value={Number.isFinite(value) ? value : ''}
          onChange={(e) => onChange(e.target.value === '' ? Number.NaN : Number(e.target.value))}
          className="w-32"
        />
        {suffix ? <span className="text-sm text-muted-foreground">{suffix}</span> : null}
      </div>
    </div>
  );
}

function ParamsFields({ params, onChange }: { params: AlertParams; onChange: (p: AlertParams) => void }) {
  const id = useId();
  const triggers = useTriggers();
  const set = (patch: Record<string, unknown>) => onChange({ ...params, ...patch } as AlertParams);
  switch (params.type) {
    case 'consecutive_failures':
      return (
        <div className="grid gap-3 sm:grid-cols-2">
          <NumberInput
            id={`${id}-count`}
            label="Failures in a row"
            value={params.count}
            onChange={(count) => set({ count })}
          />
          <div className="space-y-1">
            <Label htmlFor={`${id}-trigger`}>Trigger</Label>
            <Select
              value={params.triggerId ?? ANY_TRIGGER}
              onValueChange={(v) => set({ triggerId: v === ANY_TRIGGER ? null : v })}
            >
              <SelectTrigger id={`${id}-trigger`} className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ANY_TRIGGER}>Any trigger</SelectItem>
                {(triggers.data?.items ?? []).map((t) => (
                  <SelectItem key={t.id} value={t.id}>
                    {t.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
      );
    case 'failure_rate':
      return (
        <div className="grid gap-3 sm:grid-cols-3">
          <NumberInput
            id={`${id}-pct`}
            label="Failure rate"
            value={params.percent}
            onChange={(percent) => set({ percent })}
            suffix="%"
          />
          <NumberInput
            id={`${id}-win`}
            label="Window"
            value={params.windowMinutes}
            onChange={(windowMinutes) => set({ windowMinutes })}
            suffix="min"
          />
          <NumberInput
            id={`${id}-min`}
            label="At least"
            value={params.minRuns}
            onChange={(minRuns) => set({ minRuns })}
            suffix="runs"
          />
        </div>
      );
    case 'worker_offline':
      return (
        <NumberInput
          id={`${id}-min`}
          label="Silent for"
          value={params.minutes}
          onChange={(minutes) => set({ minutes })}
          suffix="min"
        />
      );
    case 'scheduler_lag':
      return (
        <NumberInput
          id={`${id}-sec`}
          label="Late by more than"
          value={params.seconds}
          onChange={(seconds) => set({ seconds })}
          suffix="s"
        />
      );
    case 'queue_backlog':
      return (
        <div className="grid gap-3 sm:grid-cols-2">
          <NumberInput
            id={`${id}-depth`}
            label="Jobs waiting"
            value={params.depth}
            onChange={(depth) => set({ depth })}
          />
          <NumberInput
            id={`${id}-age`}
            label="Or one waiting for"
            value={params.oldestMinutes}
            onChange={(oldestMinutes) => set({ oldestMinutes })}
            suffix="min"
          />
        </div>
      );
    case 'dead_letters':
      return (
        <div className="grid gap-3 sm:grid-cols-2">
          <NumberInput
            id={`${id}-count`}
            label="Dead-lettered runs"
            value={params.count}
            onChange={(count) => set({ count })}
          />
          <NumberInput
            id={`${id}-win`}
            label="Window"
            value={params.windowMinutes}
            onChange={(windowMinutes) => set({ windowMinutes })}
            suffix="min"
          />
        </div>
      );
    case 'provider_auth_errors':
      return (
        <NumberInput
          id={`${id}-win`}
          label="Window"
          value={params.windowMinutes}
          onChange={(windowMinutes) => set({ windowMinutes })}
          suffix="min"
        />
      );
    case 'daily_cost':
      return (
        <NumberInput
          id={`${id}-budget`}
          label="Daily budget"
          value={params.budgetMicroUsd / 1_000_000}
          onChange={(usd) => set({ budgetMicroUsd: Math.round(usd * 1_000_000) })}
          suffix="USD"
          min={0.01}
          step={0.01}
        />
      );
  }
}

export function RuleDialog({
  rule,
  open,
  onOpenChange,
}: {
  rule: AlertRule | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const id = useId();
  const channels = useChannels(open);
  const save = useSaveAlertRule();
  const [name, setName] = useState(rule?.name ?? '');
  const [params, setParams] = useState<AlertParams>(rule?.params ?? DEFAULT_PARAMS.consecutive_failures);
  const [channelIds, setChannelIds] = useState<string[]>(rule?.channelIds ?? []);
  const [enabled, setEnabled] = useState(rule?.enabled ?? true);
  const [problems, setProblems] = useState<string[]>([]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = saveAlertRuleSchema.safeParse({ name, params, channelIds, enabled });
    if (!parsed.success) {
      setProblems(parsed.error.issues.map((i) => i.message));
      return;
    }
    setProblems([]);
    try {
      await save.mutateAsync({ id: rule?.id ?? null, body: parsed.data });
      toast.success(rule ? `Saved "${parsed.data.name}"` : `Created "${parsed.data.name}"`);
      onOpenChange(false);
    } catch (err) {
      toast.error(describeError(err));
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <form onSubmit={submit} noValidate className="space-y-5">
          <DialogHeader>
            <DialogTitle>{rule ? 'Edit alert' : 'New alert'}</DialogTitle>
            <DialogDescription>
              The worker checks every minute. You get one notice when the alert fires and one when it
              recovers.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1">
            <Label htmlFor={`${id}-name`}>Name</Label>
            <Input
              id={`${id}-name`}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Nightly report keeps failing"
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor={`${id}-type`}>Watch for</Label>
            <Select value={params.type} onValueChange={(v) => setParams(DEFAULT_PARAMS[v as AlertType])}>
              <SelectTrigger id={`${id}-type`} className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {ALERT_TYPES.map((t) => (
                  <SelectItem key={t} value={t}>
                    {ALERT_TYPE_INFO[t].label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">{ALERT_TYPE_INFO[params.type].help}</p>
          </div>
          <ParamsFields params={params} onChange={setParams} />
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">Notify</legend>
            <p className="text-xs text-muted-foreground">
              The bell in TriggerX always shows alerts. Add channels to reach people elsewhere.
            </p>
            {(channels.data?.items ?? []).length === 0 ? (
              <p className="text-sm text-muted-foreground">No channels yet. Add one on the Channels tab.</p>
            ) : (
              <ul className="space-y-2">
                {(channels.data?.items ?? []).map((c) => (
                  <li key={c.id} className="flex items-center gap-2">
                    <Checkbox
                      id={`${id}-ch-${c.id}`}
                      checked={channelIds.includes(c.id)}
                      onCheckedChange={(checked) =>
                        setChannelIds((prev) => (checked ? [...prev, c.id] : prev.filter((x) => x !== c.id)))
                      }
                    />
                    <Label htmlFor={`${id}-ch-${c.id}`} className="font-normal">
                      {c.name}{' '}
                      <span className="text-muted-foreground">({CHANNEL_TYPE_LABELS[c.config.type]})</span>
                    </Label>
                  </li>
                ))}
              </ul>
            )}
          </fieldset>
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
              {save.isPending ? 'Saving…' : rule ? 'Save alert' : 'Create alert'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
