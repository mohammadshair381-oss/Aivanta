// Labels and badges shared by the automation pages: every status is shown as icon + text.
import type { AutomationStatus, SocialPostState } from '@aivanta/shared';
import {
  CalendarClockIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CirclePauseIcon,
  CircleSlashIcon,
  CircleStopIcon,
  CircleXIcon,
  ImageIcon,
  PenLineIcon,
  SearchCheckIcon,
  SendIcon,
  UserCheckIcon,
  ZapIcon,
} from 'lucide-react';
import type { ComponentType } from 'react';
import { cn } from '@/lib/utils';

type Tone = { label: string; icon: ComponentType<{ className?: string }>; className: string };

const NEUTRAL = 'bg-muted text-muted-foreground';
const SKY = 'bg-sky-500/15 text-sky-800 dark:text-sky-300';
const AMBER = 'bg-amber-500/15 text-amber-800 dark:text-amber-300';
const GREEN = 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300';
const RED = 'bg-red-500/15 text-red-800 dark:text-red-300';

export const AUTOMATION_STATUS: Record<AutomationStatus, Tone> = {
  draft: { label: 'Draft', icon: CircleDashedIcon, className: NEUTRAL },
  active: { label: 'Active', icon: ZapIcon, className: GREEN },
  paused: { label: 'Paused', icon: CirclePauseIcon, className: AMBER },
  stopped: { label: 'Stopped', icon: CircleStopIcon, className: NEUTRAL },
};

/** `scheduled` is the next slot, which has no record yet. */
export const POST_STATE: Record<SocialPostState | 'scheduled', Tone> = {
  scheduled: { label: 'Scheduled', icon: CalendarClockIcon, className: NEUTRAL },
  pending: { label: 'Pending', icon: CircleDashedIcon, className: NEUTRAL },
  generating_content: { label: 'Writing', icon: PenLineIcon, className: SKY },
  generating_design: { label: 'Choosing design', icon: ImageIcon, className: SKY },
  awaiting_approval: { label: 'Awaiting approval', icon: UserCheckIcon, className: AMBER },
  publishing: { label: 'Publishing', icon: SendIcon, className: SKY },
  published: { label: 'Published', icon: CircleCheckIcon, className: GREEN },
  failed: { label: 'Failed', icon: CircleXIcon, className: RED },
  needs_verification: { label: 'Needs verification', icon: SearchCheckIcon, className: AMBER },
  skipped: { label: 'Skipped', icon: CircleSlashIcon, className: NEUTRAL },
};

function Pill({ tone, className }: { tone: Tone; className?: string }) {
  const Icon = tone.icon;
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap',
        tone.className,
        className,
      )}
    >
      <Icon className="size-3.5" aria-hidden="true" />
      {tone.label}
    </span>
  );
}

export const AutomationStatusBadge = ({ status }: { status: AutomationStatus }) => (
  <Pill tone={AUTOMATION_STATUS[status]} />
);

export const PostStateBadge = ({ state }: { state: SocialPostState | 'scheduled' }) => (
  <Pill tone={POST_STATE[state]} />
);

/** A moment shown in the automation's own timezone, e.g. "Mon 7 Dec, 09:00". */
export function formatInZone(iso: string | null | undefined, timeZone: string): string {
  if (!iso) return '—';
  const options: Intl.DateTimeFormatOptions = {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  };
  try {
    return new Intl.DateTimeFormat(undefined, { ...options, timeZone }).format(new Date(iso));
  } catch {
    return new Intl.DateTimeFormat(undefined, options).format(new Date(iso));
  }
}
