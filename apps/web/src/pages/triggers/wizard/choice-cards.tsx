// A radio group drawn as cards: native radios, so arrow keys, labels and form semantics just work.
import type { LucideIcon } from 'lucide-react';
import { useId } from 'react';
import { cn } from '@/lib/utils';

export interface Choice<T extends string> {
  value: T;
  label: string;
  description?: string;
  icon?: LucideIcon;
  /** Shown but not selectable. */
  disabled?: boolean;
}

export function ChoiceCards<T extends string>({
  legend,
  value,
  onChange,
  choices,
  disabled,
  columns = 2,
}: {
  legend: string;
  value: T;
  onChange: (value: T) => void;
  choices: readonly Choice<T>[];
  disabled?: boolean;
  columns?: 2 | 3 | 4;
}) {
  const name = useId();
  return (
    <fieldset disabled={disabled} className="min-w-0">
      <legend className="mb-2 text-sm font-medium">{legend}</legend>
      <div
        className={cn(
          'grid gap-2',
          columns === 2 && 'sm:grid-cols-2',
          columns === 3 && 'sm:grid-cols-3',
          columns === 4 && 'sm:grid-cols-2 xl:grid-cols-4',
        )}
      >
        {choices.map((choice) => {
          const Icon = choice.icon;
          const checked = choice.value === value;
          const off = disabled || choice.disabled;
          return (
            <label
              key={choice.value}
              className={cn(
                'relative flex cursor-pointer gap-3 rounded-lg border p-3 transition-colors',
                checked ? 'border-primary bg-primary/5' : 'hover:bg-muted/50',
                off && 'cursor-not-allowed opacity-60',
              )}
            >
              <input
                type="radio"
                name={name}
                value={choice.value}
                checked={checked}
                disabled={off}
                onChange={() => onChange(choice.value)}
                className="absolute inset-0 cursor-pointer appearance-none rounded-lg bg-transparent outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed"
              />
              {Icon ? (
                <Icon
                  aria-hidden="true"
                  className={cn('mt-0.5 size-4 shrink-0', checked ? 'text-primary' : 'text-muted-foreground')}
                />
              ) : null}
              <span className="min-w-0 space-y-0.5">
                <span className="block text-sm font-medium">{choice.label}</span>
                {choice.description ? (
                  <span className="block text-xs text-muted-foreground">{choice.description}</span>
                ) : null}
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
