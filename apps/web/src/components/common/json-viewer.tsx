import { CheckIcon, CopyIcon } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

const TOKEN = /("(?:\\.|[^"\\])*"(?:\s*:)?)|\b(true|false|null)\b|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g;

/** Pretty-printed, syntax-highlighted JSON with a copy button. Values are rendered as text (no HTML injection). */
export function JsonViewer({
  value,
  label,
  className,
}: {
  value: unknown;
  label: string;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);
  const text = useMemo(() => JSON.stringify(value, null, 2) ?? 'undefined', [value]);

  const parts = useMemo(() => {
    const nodes: { text: string; kind: 'key' | 'string' | 'literal' | 'number' | 'plain' }[] = [];
    let last = 0;
    for (const match of text.matchAll(TOKEN)) {
      if (match.index > last) nodes.push({ text: text.slice(last, match.index), kind: 'plain' });
      const [token, str, literal] = match;
      const kind = str ? (str.trimEnd().endsWith(':') ? 'key' : 'string') : literal ? 'literal' : 'number';
      nodes.push({ text: token, kind });
      last = match.index + token.length;
    }
    if (last < text.length) nodes.push({ text: text.slice(last), kind: 'plain' });
    return nodes;
  }, [text]);

  return (
    <div className={cn('relative rounded-lg border bg-muted/40', className)}>
      <Button
        variant="ghost"
        size="icon-sm"
        className="absolute top-1.5 right-1.5"
        aria-label={copied ? 'Copied' : `Copy ${label}`}
        onClick={async () => {
          await navigator.clipboard?.writeText(text);
          setCopied(true);
          setTimeout(() => setCopied(false), 1_500);
        }}
      >
        {copied ? <CheckIcon aria-hidden="true" /> : <CopyIcon aria-hidden="true" />}
      </Button>
      <pre
        aria-label={label}
        tabIndex={0}
        className="max-h-[28rem] overflow-auto p-3 pr-10 font-mono text-xs leading-relaxed"
      >
        <code>
          {parts.map((part, index) => (
            <span
              key={index}
              className={cn(
                part.kind === 'key' && 'text-sky-800 dark:text-sky-300',
                part.kind === 'string' && 'text-emerald-800 dark:text-emerald-300',
                part.kind === 'number' && 'text-amber-800 dark:text-amber-300',
                part.kind === 'literal' && 'text-fuchsia-800 dark:text-fuchsia-300',
              )}
            >
              {part.text}
            </span>
          ))}
        </code>
      </pre>
    </div>
  );
}
