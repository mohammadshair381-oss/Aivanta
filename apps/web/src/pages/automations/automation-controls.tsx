// Start, pause, stop, resume and "run now" for one automation, used by the list and its own page.
import type { AutomationAction, AutomationSummary } from '@aivanta/shared';
import { CirclePlayIcon, CircleStopIcon, PauseIcon, SendIcon } from 'lucide-react';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { Button } from '@/components/ui/button';
import { useAutomationAction, useRunAutomation } from '@/lib/api/automation-hooks';
import { describeError } from '@/lib/api/client';

const DONE: Record<AutomationAction, string> = {
  start: 'started',
  resume: 'resumed',
  pause: 'paused',
  stop: 'stopped',
};

export function AutomationControls({
  automation,
  compact = false,
}: {
  automation: Pick<AutomationSummary, 'id' | 'name' | 'status'>;
  /** Icon-only buttons, for table rows. */
  compact?: boolean;
}) {
  const action = useAutomationAction();
  const run = useRunAutomation();
  const { id, name, status } = automation;
  const size = compact ? 'icon' : 'default';
  const text = (label: string) => (compact ? <span className="sr-only">{label}</span> : label);

  const send = (kind: AutomationAction) =>
    action.mutateAsync({ id, action: kind }).then(
      () => void toast.success(`${name} ${DONE[kind]}`),
      (error: unknown) => void toast.error(describeError(error)),
    );

  return (
    <>
      {status === 'draft' || status === 'paused' || status === 'stopped' ? (
        <Button
          variant={compact ? 'ghost' : 'default'}
          size={size}
          disabled={action.isPending}
          aria-label={compact ? `${status === 'draft' ? 'Start' : 'Resume'} ${name}` : undefined}
          onClick={() => void send(status === 'draft' ? 'start' : 'resume')}
        >
          <CirclePlayIcon aria-hidden="true" />
          {text(status === 'draft' ? 'Start' : 'Resume')}
        </Button>
      ) : null}
      {status === 'active' ? (
        <Button
          variant={compact ? 'ghost' : 'outline'}
          size={size}
          disabled={action.isPending}
          aria-label={compact ? `Pause ${name}` : undefined}
          onClick={() => void send('pause')}
        >
          <PauseIcon aria-hidden="true" />
          {text('Pause')}
        </Button>
      ) : null}
      {status === 'active' || status === 'paused' ? (
        <ConfirmDialog
          trigger={
            <Button
              variant={compact ? 'ghost' : 'outline'}
              size={size}
              aria-label={compact ? `Stop ${name}` : undefined}
            >
              <CircleStopIcon aria-hidden="true" />
              {text('Stop')}
            </Button>
          }
          title={`Stop ${name}?`}
          description="No more posts are written or published, and posts waiting for approval are skipped. Settings and history are kept. You can resume at any time."
          confirmLabel="Stop automation"
          onConfirm={() => send('stop')}
        />
      ) : null}
      <ConfirmDialog
        trigger={
          <Button
            variant={compact ? 'ghost' : 'outline'}
            size={size}
            aria-label={compact ? `Post now from ${name}` : undefined}
          >
            <SendIcon aria-hidden="true" />
            {text('Post now')}
          </Button>
        }
        title={`Write and publish a post from ${name} now?`}
        description="One extra post is written and published right away, outside the schedule. The schedule is not changed."
        confirmLabel="Post now"
        onConfirm={() =>
          run.mutateAsync(id).then(
            () => void toast.success('Started. The post appears in the history in a moment.'),
            (error: unknown) => void toast.error(describeError(error)),
          )
        }
      />
    </>
  );
}
