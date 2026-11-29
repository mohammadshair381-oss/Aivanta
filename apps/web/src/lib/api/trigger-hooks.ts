// Trigger queries and mutations (Phase 6).
import {
  type RunNowRequest,
  type ScheduleConfig,
  type TriggerDetail,
  type TriggerInput,
  apiRoutes,
  firingResultSchema,
  schedulePreviewSchema,
  triggerDetailSchema,
  webhookCredentialsSchema,
} from '@triggerx/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest, apiRequestVoid } from './client';
import { queryKeys } from './hooks';

const triggerKeys = {
  webhook: (id: string) => ['trigger', id, 'webhook'] as const,
  preview: (schedule: ScheduleConfig | null) => ['schedulePreview', schedule] as const,
};

/** After any write: store the returned detail and refresh lists (runs too, since firing adds one). */
function useTriggerWrite<TInput>(mutationFn: (input: TInput) => Promise<TriggerDetail>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: (trigger) => {
      client.setQueryData(queryKeys.trigger(trigger.id), trigger);
      void client.invalidateQueries({ queryKey: queryKeys.triggers });
    },
  });
}

export const useCreateTrigger = () =>
  useTriggerWrite((body: TriggerInput) =>
    apiRequest(apiRoutes.triggers, triggerDetailSchema, { method: 'POST', body }),
  );

export const useUpdateTrigger = () =>
  useTriggerWrite(({ id, body }: { id: string; body: TriggerInput }) =>
    apiRequest(apiRoutes.trigger(id), triggerDetailSchema, { method: 'PUT', body }),
  );

export const useSetTriggerEnabled = () =>
  useTriggerWrite(({ id, enabled }: { id: string; enabled: boolean }) =>
    apiRequest(apiRoutes.triggerEnabled(id), triggerDetailSchema, { method: 'PUT', body: { enabled } }),
  );

export const useDuplicateTrigger = () =>
  useTriggerWrite((id: string) =>
    apiRequest(apiRoutes.triggerDuplicate(id), triggerDetailSchema, { method: 'POST' }),
  );

export function useDeleteTrigger() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiRequestVoid(apiRoutes.trigger(id), { method: 'DELETE' }),
    onSuccess: (_, id) => {
      client.removeQueries({ queryKey: queryKeys.trigger(id) });
      void client.invalidateQueries({ queryKey: queryKeys.triggers });
    },
  });
}

export function useRunTrigger() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...body }: RunNowRequest & { id: string }) =>
      apiRequest(apiRoutes.triggerRun(id), firingResultSchema, { method: 'POST', body }),
    onSuccess: (_, { id }) => {
      void client.invalidateQueries({ queryKey: queryKeys.trigger(id) });
      void client.invalidateQueries({ queryKey: queryKeys.triggers });
      void client.invalidateQueries({ queryKey: ['runs'] });
    },
  });
}

/** The webhook URL and signing secret; fetched only when the user asks to see them. */
export const useWebhookCredentials = (id: string, enabled: boolean) =>
  useQuery({
    queryKey: triggerKeys.webhook(id),
    queryFn: ({ signal }) => apiRequest(apiRoutes.triggerWebhook(id), webhookCredentialsSchema, { signal }),
    enabled,
  });

export function useRotateWebhook() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, part }: { id: string; part: 'url' | 'secret' }) =>
      apiRequest(apiRoutes.triggerWebhookRotate(id), webhookCredentialsSchema, {
        method: 'POST',
        body: { part },
      }),
    onSuccess: (credentials, { id }) => {
      client.setQueryData(triggerKeys.webhook(id), credentials);
      void client.invalidateQueries({ queryKey: queryKeys.trigger(id) });
    },
  });
}

/** Server-computed description and next 10 fire times for a complete schedule. */
export const schedulePreviewOptions = (schedule: ScheduleConfig) => ({
  queryKey: triggerKeys.preview(schedule),
  queryFn: ({ signal }: { signal?: AbortSignal }) =>
    apiRequest(apiRoutes.triggerSchedulePreview, schedulePreviewSchema, {
      method: 'POST',
      body: { schedule },
      signal,
    }),
  staleTime: 30_000,
});

/** The preview for the schedule being edited; `null` (an incomplete schedule) skips the call. */
export const useSchedulePreview = (schedule: ScheduleConfig | null) =>
  useQuery({
    ...schedulePreviewOptions(schedule as ScheduleConfig),
    enabled: schedule !== null,
    placeholderData: (previous) => previous,
  });
