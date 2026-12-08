// Settings most people never change, folded away behind one line that says what they are set to.
import { ChevronRightIcon } from 'lucide-react';
import { type ReactNode, useId, useState } from 'react';
import { cn } from '@/lib/utils';

export function MoreOptions({
  label = 'More options',
  summary,
  defaultOpen = false,
  forceOpen = false,
  children,
}: {
  label?: string;
  /** What the hidden settings are set to now, e.g. "No end date, missed runs run once". */
  summary?: ReactNode;
  defaultOpen?: boolean;
  /** Keep it open, e.g. while one of the hidden fields has an error. */
  forceOpen?: boolean;
  children: ReactNode;
}) {
  const id = useId();
  const [open, setOpen] = useState(defaultOpen);
  const shown = open || forceOpen;
  return (
    <div className="rounded-lg border">
      <button
        type="button"
        aria-expanded={shown}
        aria-controls={id}
        onClick={() => setOpen(!shown)}
        className="flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-left text-sm outline-none transition-colors hover:bg-muted/50 focus-visible:ring-[3px] focus-visible:ring-ring/50"
      >
        <ChevronRightIcon
          aria-hidden="true"
          className={cn('size-4 shrink-0 text-muted-foreground transition-transform', shown && 'rotate-90')}
        />
        <span className="shrink-0 font-medium whitespace-nowrap">{label}</span>
        {summary && !shown ? <span className="min-w-0 truncate text-muted-foreground">{summary}</span> : null}
      </button>
      {shown ? (
        <div id={id} className="border-t p-3">
          {children}
        </div>
      ) : null}
    </div>
  );
}
