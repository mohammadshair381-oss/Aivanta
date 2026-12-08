// Run actions and live updates (Phase 8).
import { apiRoutes, runDetailSchema, runEventSchema } from '@aivanta/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { config } from '@/config';
import { apiRequest } from './client';
import { queryKeys } from './hooks';

function useRunAction(path: (id: string) => string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiRequest(path(id), runDetailSchema, { method: 'POST' }),
    onSuccess: (run) => {
      client.setQueryData(queryKeys.run(run.id), run);
      void client.invalidateQueries({ queryKey: ['runs'] });
    },
  });
}

/** Cancel: a queued run stops at once, a running one within seconds (P8-05). */
export const useCancelRun = () => useRunAction(apiRoutes.runCancel);

/** Re-run with the same input; resolves to the new run. */
export const useRerunRun = () => useRunAction(apiRoutes.runRerun);

/**
 * Live updates (P8-11): the API streams "this run changed" events over SSE; the affected queries
 * are refreshed. Without a `runId` every run of the workspace is watched (run lists). Mock mode
 * has no stream; the browser reconnects on its own after network drops.
 */
export function useRunEvents(runId?: string) {
  const client = useQueryClient();
  useEffect(() => {
    if (config.VITE_API_MODE !== 'live' || typeof EventSource === 'undefined') return;
    const path = runId ? apiRoutes.runStream(runId) : apiRoutes.runsStream;
    const source = new EventSource(new URL(path, config.VITE_API_URL), { withCredentials: true });
    let pending: ReturnType<typeof setTimeout> | null = null;
    // Changes made before the stream (re)connected send no event: refetch whenever it opens, or
    // a run that finished in the meantime would stay on its old status (here or as a trigger's
    // last run).
    source.addEventListener('open', () => {
      void client.invalidateQueries({ queryKey: runId ? queryKeys.run(runId) : ['runs'] });
      if (!runId) {
        void client.invalidateQueries({ queryKey: queryKeys.triggers });
        void client.invalidateQueries({ queryKey: ['trigger'] });
      }
    });
    source.addEventListener('run', (message) => {
      const event = runEventSchema.safeParse(JSON.parse((message as MessageEvent<string>).data));
      if (!event.success) return;
      void client.invalidateQueries({ queryKey: queryKeys.run(event.data.id) });
      // Batch list refreshes: a busy workspace sends many events per second. Triggers show their
      // last run's status, copied right after the run changes.
      pending ??= setTimeout(() => {
        pending = null;
        void client.invalidateQueries({ queryKey: ['runs'] });
        void client.invalidateQueries({ queryKey: ['trigger'] });
        void client.invalidateQueries({ queryKey: queryKeys.triggers });
      }, 500);
    });
    return () => {
      if (pending) clearTimeout(pending);
      source.close();
    };
  }, [client, runId]);
}
