// "Run now" (P6-08): fire a trigger by hand, optionally overriding its mapped inputs for this run.
import type { TriggerSummary } from '@aivanta/shared';
import { PlayIcon } from 'lucide-react';
import { type ReactNode, useId, useState } from 'react';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { ApiRequestError, describeError } from '@/lib/api/client';
import { useRunTrigger } from '@/lib/api/trigger-hooks';
import { useTargetVariables } from './wizard/use-target-variables';

function OverrideFields({
  trigger,
  values,
  onChange,
}: {
  trigger: TriggerSummary;
  values: Record<string, string>;
  onChange: (name: string, value: string) => void;
}) {
  const id = useId();
  const { variables, isLoading } = useTargetVariables(
    trigger.target.id,
    trigger.target.versionPolicy,
    trigger.target.version ? String(trigger.target.version) : '',
    trigger.target.type,
  );
  if (isLoading) return <Skeleton className="h-20 w-full" />;
  if (trigger.target.type === 'social_post')
    return (
      <p className="text-sm text-muted-foreground">
        One extra post is written and published now. The schedule is not changed.
      </p>
    );
  if (!variables?.length)
    return <p className="text-sm text-muted-foreground">The prompt has no variables.</p>;
  return (
    <div className="max-h-[50vh] space-y-3 overflow-y-auto pr-1">
      {variables.map((variable) => (
        <div key={variable.name} className="space-y-1">
          <Label htmlFor={`${id}-${variable.name}`} className="flex items-center gap-1.5">
            <span className="font-mono text-xs">{variable.name}</span>
            {variable.required ? <Badge variant="outline">Required</Badge> : null}
          </Label>
          <Input
            id={`${id}-${variable.name}`}
            value={values[variable.name] ?? ''}
            onChange={(e) => onChange(variable.name, e.target.value)}
            placeholder={
              trigger.type === 'manual' ? (variable.defaultValue ?? '') : 'Use the trigger’s mapping'
            }
            className={variable.type === 'json' ? 'font-mono text-xs' : undefined}
          />
        </div>
      ))}
    </div>
  );
}

export function RunNowDialog({ trigger, children }: { trigger: TriggerSummary; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState<Record<string, string>>({});
  const run = useRunTrigger();
  const navigate = useNavigate();

  async function submit() {
    const input: Record<string, unknown> = {};
    for (const [name, text] of Object.entries(values)) {
      if (text.trim() === '') continue;
      // JSON-looking values are sent as JSON; everything else as text (the API converts by type).
      try {
        input[name] = /^[[{]/.test(text.trim()) ? (JSON.parse(text) as unknown) : text;
      } catch {
        input[name] = text;
      }
    }
    try {
      const result = await run.mutateAsync({ id: trigger.id, input });
      toast.success(result.duplicate ? 'This run already exists' : 'Run queued', {
        description: 'It starts when a worker picks it up.',
        action: { label: 'Open run', onClick: () => void navigate(`/runs/${result.run.id}`) },
      });
      setOpen(false);
      setValues({});
    } catch (error) {
      toast.error(
        error instanceof ApiRequestError && Array.isArray(error.details)
          ? (error.details as Array<{ message: string }>).map((d) => d.message).join('; ')
          : describeError(error),
      );
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{children}</DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Run {trigger.name} now</DialogTitle>
          <DialogDescription>
            Values you enter replace the trigger’s inputs for this run only. Leave a field empty to keep its
            usual value.
          </DialogDescription>
        </DialogHeader>
        {open ? (
          <OverrideFields
            trigger={trigger}
            values={values}
            onChange={(name, value) => setValues((v) => ({ ...v, [name]: value }))}
          />
        ) : null}
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button onClick={() => void submit()} disabled={run.isPending}>
            <PlayIcon aria-hidden="true" />
            Run now
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
