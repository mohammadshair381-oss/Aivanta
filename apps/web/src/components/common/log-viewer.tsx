import type { RunLogEntry } from '@triggerx/shared';
import { useMemo, useState } from 'react';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { cn } from '@/lib/utils';

type Level = RunLogEntry['level'];
const LEVELS: Level[] = ['debug', 'info', 'warn', 'error'];
const LEVEL_STYLE: Record<Level, string> = {
  debug: 'text-muted-foreground',
  info: 'text-sky-800 dark:text-sky-300',
  warn: 'text-amber-800 dark:text-amber-300',
  error: 'text-red-800 dark:text-red-300',
};

export function LogViewer({ entries }: { entries: RunLogEntry[] }) {
  const [levels, setLevels] = useState<string[]>(['info', 'warn', 'error']);
  const visible = useMemo(() => entries.filter((e) => levels.includes(e.level)), [entries, levels]);

  return (
    <div className="space-y-2">
      <ToggleGroup
        type="multiple"
        variant="outline"
        size="sm"
        value={levels}
        onValueChange={setLevels}
        aria-label="Log levels to show"
      >
        {LEVELS.map((level) => (
          <ToggleGroupItem key={level} value={level} aria-label={`Show ${level} logs`} className="capitalize">
            {level}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      <ol
        aria-label="Run logs"
        className="max-h-[28rem] overflow-auto rounded-lg border bg-muted/40 p-2 font-mono text-xs"
      >
        {visible.length === 0 ? (
          <li className="p-2 text-muted-foreground">No log entries for the selected levels.</li>
        ) : (
          visible.map((entry, index) => (
            <li
              key={index}
              className="grid grid-cols-[auto_auto_1fr] gap-x-3 rounded px-2 py-1 hover:bg-muted"
            >
              <time dateTime={entry.at} className="text-muted-foreground tabular-nums">
                {new Date(entry.at).toLocaleTimeString()}
              </time>
              <span className={cn('w-10 font-semibold uppercase', LEVEL_STYLE[entry.level])}>
                {entry.level}
              </span>
              <span className="break-words">
                {entry.message}
                {entry.data ? (
                  <span className="text-muted-foreground"> {JSON.stringify(entry.data)}</span>
                ) : null}
              </span>
            </li>
          ))
        )}
      </ol>
    </div>
  );
}
