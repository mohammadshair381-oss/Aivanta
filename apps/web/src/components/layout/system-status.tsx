import { useSidebar } from '@/components/ui/sidebar';
import { useApiHealth } from '@/lib/api/hooks';
import { cn } from '@/lib/utils';

/** API health indicator in the sidebar footer (polls GET /health). */
export function SystemStatus() {
  const { data, isPending, isError } = useApiHealth();
  const { state } = useSidebar();
  const tone = isPending ? 'pending' : isError ? 'down' : data?.status === 'ok' ? 'ok' : 'degraded';
  const label = {
    pending: 'Checking API…',
    ok: 'All systems operational',
    degraded: 'API degraded',
    down: 'API unreachable',
  }[tone];

  return (
    <div
      role="status"
      aria-live="polite"
      className="flex items-center gap-2 px-2 py-1.5 text-xs text-muted-foreground"
    >
      <span
        aria-hidden="true"
        className={cn(
          'size-2 shrink-0 rounded-full',
          tone === 'ok' && 'bg-emerald-500',
          tone === 'degraded' && 'bg-amber-500',
          tone === 'down' && 'bg-red-500',
          tone === 'pending' && 'bg-muted-foreground',
        )}
      />
      <span className={cn(state === 'collapsed' && 'sr-only')}>{label}</span>
    </div>
  );
}
