// An input with a list of suggestions (the ARIA combobox pattern): type to search or to enter a
// value directly, arrow keys to move through the list, Enter to choose, Escape to close.
import { ChevronDownIcon } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { Input } from '@/components/ui/input';
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover';
import { cn } from '@/lib/utils';

export interface ComboboxOption {
  value: string;
  label: string;
  /** Quiet text after the label, e.g. "2:50 PM" or "Asia/Karachi". */
  hint?: string;
}

export interface ComboboxProps {
  id?: string;
  name?: string;
  value: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
  options: readonly ComboboxOption[];
  /** The text shown in the input while it is not being edited. */
  display: (value: string) => string;
  /** Narrow the list while typing. Without it the whole list stays and `highlight` picks a row. */
  filter?: (option: ComboboxOption, query: string) => boolean;
  /** The row to highlight for typed text when the list is not narrowed. */
  highlight?: (query: string) => string | null;
  /** Turn typed text into a value (e.g. "2pm" → "14:00"), used on Enter and when leaving the field. */
  parse?: (text: string) => string | null;
  listLabel: string;
  placeholder?: string;
  emptyText?: string;
  className?: string;
  /** Rows rendered at most (long lists are narrowed by typing). */
  limit?: number;
  'aria-label'?: string;
  'aria-invalid'?: boolean;
  'aria-describedby'?: string;
}

export function Combobox({
  id: givenId,
  name,
  value,
  onChange,
  onBlur,
  options,
  display,
  filter,
  highlight,
  parse,
  listLabel,
  placeholder,
  emptyText = 'No matches',
  className,
  limit = 500,
  ...aria
}: ComboboxProps) {
  const ownId = useId();
  const id = givenId ?? ownId;
  const listId = `${id}-list`;
  const anchor = useRef<HTMLDivElement>(null);
  const keepSelection = useRef(false);
  const [open, setOpen] = useState(false);
  /** The text being typed; null while the input shows the chosen value. */
  const [query, setQuery] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  /** Arrow keys used since the last keystroke: Enter then takes the highlighted row. */
  const [navigated, setNavigated] = useState(false);

  const shown = (filter && query ? options.filter((o) => filter(o, query)) : options).slice(0, limit);
  const optionId = (index: number) => `${id}-option-${index}`;

  useEffect(() => {
    if (open) document.getElementById(`${id}-option-${active}`)?.scrollIntoView?.({ block: 'nearest' });
  }, [open, active, id]);

  const openList = () => {
    if (!open)
      setActive(
        Math.max(
          0,
          shown.findIndex((o) => o.value === value),
        ),
      );
    setOpen(true);
  };
  const commit = (next: string) => {
    if (next !== value) onChange(next);
    setQuery(null);
    setOpen(false);
    setNavigated(false);
  };
  /** Keep what was typed if it means something, otherwise go back to the chosen value. */
  const settle = () => {
    if (query === null) return;
    const typed = query.trim();
    const parsed = parse?.(typed) ?? null;
    const exact = options.find((o) => o.label.toLowerCase() === typed.toLowerCase())?.value ?? null;
    commit(parsed ?? exact ?? value);
  };

  return (
    <Popover open={open} onOpenChange={(next) => (next ? openList() : setOpen(false))}>
      <PopoverAnchor asChild>
        <div ref={anchor} className={cn('relative', className)}>
          <Input
            id={id}
            name={name}
            role="combobox"
            autoComplete="off"
            spellCheck={false}
            aria-expanded={open}
            aria-controls={listId}
            aria-autocomplete={filter ? 'list' : 'none'}
            aria-activedescendant={open && shown[active] ? optionId(active) : undefined}
            placeholder={placeholder}
            value={query ?? display(value)}
            className="pr-8"
            // Focusing selects the text, so typing replaces it; the mouse-up of the same click
            // would otherwise drop that selection again.
            onFocus={(event) => {
              event.target.select();
              keepSelection.current = true;
            }}
            onMouseUp={(event) => {
              if (keepSelection.current) event.preventDefault();
              keepSelection.current = false;
            }}
            onClick={openList}
            onChange={(event) => {
              const text = event.target.value;
              setQuery(text);
              setNavigated(false);
              setOpen(true);
              if (filter) setActive(0);
              else {
                const match = highlight?.(text);
                const index = match ? options.findIndex((o) => o.value === match) : -1;
                if (index >= 0) setActive(index);
              }
            }}
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                if (!open) return openList();
                setNavigated(true);
                setActive((i) =>
                  event.key === 'ArrowDown' ? Math.min(i + 1, shown.length - 1) : Math.max(i - 1, 0),
                );
              } else if (event.key === 'Enter') {
                if (!open && query === null) return;
                event.preventDefault();
                const parsed = query !== null && !navigated ? (parse?.(query) ?? null) : null;
                const row = open ? shown[active] : undefined;
                if (parsed) commit(parsed);
                else if (row) commit(row.value);
                else settle();
              } else if (event.key === 'Escape' && (open || query !== null)) {
                event.preventDefault();
                event.stopPropagation();
                setQuery(null);
                setOpen(false);
              }
            }}
            onBlur={() => {
              settle();
              setOpen(false);
              onBlur?.();
            }}
            {...aria}
          />
          <ChevronDownIcon
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 right-2.5 size-4 -translate-y-1/2 text-muted-foreground"
          />
        </div>
      </PopoverAnchor>
      <PopoverContent
        align="start"
        className="w-(--radix-popover-trigger-width) min-w-48 p-1"
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
        onInteractOutside={(event) => {
          if (anchor.current?.contains(event.target as Node)) event.preventDefault();
        }}
      >
        <ul role="listbox" id={listId} aria-label={listLabel} className="max-h-64 overflow-y-auto">
          {shown.length === 0 ? (
            <li role="presentation" className="px-2 py-1.5 text-sm text-muted-foreground">
              {emptyText}
            </li>
          ) : (
            shown.map((option, index) => (
              <li
                key={option.value}
                id={optionId(index)}
                role="option"
                aria-selected={option.value === value}
                data-active={index === active || undefined}
                onMouseDown={(event) => event.preventDefault()}
                onMouseMove={() => setActive(index)}
                onClick={() => commit(option.value)}
                className={cn(
                  'flex cursor-default items-baseline justify-between gap-3 rounded-md px-2 py-1.5 text-sm',
                  'data-active:bg-accent data-active:text-accent-foreground',
                  option.value === value && 'font-medium',
                )}
              >
                <span className="truncate tabular-nums">{option.label}</span>
                {option.hint ? (
                  <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{option.hint}</span>
                ) : null}
              </li>
            ))
          )}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
