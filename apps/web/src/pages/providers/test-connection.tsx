// "Test connection" (P4-06): a minimal provider call with a clear outcome — latency and model count
// on success, or the normalized error category and message on failure.
import type { ProviderConnection, ProviderTestResult } from '@triggerx/shared';
import { CircleCheckIcon, CircleXIcon, PlugZapIcon } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { describeError } from '@/lib/api/client';
import { useTestProvider } from '@/lib/api/provider-hooks';
import { cn } from '@/lib/utils';
import { ERROR_CATEGORY_LABELS } from './provider-meta';

export function describeTestResult(result: ProviderTestResult): { title: string; detail: string } {
  if (result.ok) {
    const models = result.modelCount === null ? '' : ` · ${result.modelCount} models`;
    return { title: 'Connection works', detail: `Responded in ${result.latencyMs ?? '?'} ms${models}` };
  }
  const error = result.error;
  return {
    title: error ? ERROR_CATEGORY_LABELS[error.category] : 'Connection failed',
    detail: `${error?.message ?? 'The provider returned an error.'}${error?.retryable ? ' This is usually temporary.' : ''}`,
  };
}

/** Run a test and announce the outcome as a toast (used by the table row action). */
export function useTestWithToast() {
  const test = useTestProvider();
  return {
    isPending: test.isPending,
    pendingId: test.isPending ? test.variables : undefined,
    run: (connection: ProviderConnection) =>
      test.mutateAsync(connection.id).then(
        (result) => {
          const { title, detail } = describeTestResult(result);
          if (result.ok) toast.success(`${connection.name}: ${title}`, { description: detail });
          else toast.error(`${connection.name}: ${title}`, { description: detail });
        },
        (error: unknown) => void toast.error(describeError(error)),
      ),
  };
}

/** Inline test inside the edit dialog; tests the saved configuration. */
export function TestConnectionPanel({
  connection,
  unsaved,
}: {
  connection: ProviderConnection;
  unsaved: boolean;
}) {
  const test = useTestProvider();
  const [result, setResult] = useState<ProviderTestResult | null>(null);
  const summary = result ? describeTestResult(result) : null;

  return (
    <section aria-label="Test connection" className="space-y-3 rounded-lg border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-sm font-medium">Test connection</p>
          <p className="text-sm text-muted-foreground">
            {unsaved
              ? 'Save your changes first: the test uses the saved settings.'
              : 'Makes a minimal call to the provider (30 s limit).'}
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          disabled={test.isPending || unsaved}
          onClick={() =>
            test.mutate(connection.id, {
              onSuccess: setResult,
              onError: (error) => toast.error(describeError(error)),
            })
          }
        >
          <PlugZapIcon aria-hidden="true" />
          {test.isPending ? 'Testing…' : 'Test now'}
        </Button>
      </div>
      <div role="status" aria-live="polite">
        {summary && result ? (
          <div
            className={cn(
              'flex gap-2 rounded-md p-3 text-sm',
              result.ok
                ? 'bg-emerald-500/10 text-emerald-900 dark:text-emerald-200'
                : 'bg-destructive/10 text-destructive',
            )}
          >
            {result.ok ? (
              <CircleCheckIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            ) : (
              <CircleXIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            )}
            <div className="min-w-0">
              <p className="font-medium">{summary.title}</p>
              <p className="break-words">{summary.detail}</p>
            </div>
          </div>
        ) : null}
      </div>
    </section>
  );
}
