// Browser automation queries and mutations (Phase 9).
import {
  type BrowserNetworkSettings,
  type SaveBrowserTask,
  apiRoutes,
  browserNetworkSettingsSchema,
  browserTaskDetailSchema,
  firingResultSchema,
  secretListSchema,
  secretSummarySchema,
  sessionProfileListSchema,
  sessionProfileSchema,
} from '@triggerx/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { z } from 'zod';
import { config } from '@/config';
import { apiRequest, apiRequestVoid } from './client';
import { queryKeys } from './hooks';

const keys = {
  secrets: ['secrets'] as const,
  sessions: ['browserSessions'] as const,
  network: ['browserNetwork'] as const,
};

function useTaskWrite<T>(fn: (input: T) => Promise<z.infer<typeof browserTaskDetailSchema>>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: (task) => {
      client.setQueryData(queryKeys.browserTask(task.id), task);
      void client.invalidateQueries({ queryKey: queryKeys.browserTasks });
    },
  });
}

export const useCreateBrowserTask = () =>
  useTaskWrite((body: SaveBrowserTask) =>
    apiRequest(apiRoutes.browserTasks, browserTaskDetailSchema, { method: 'POST', body }),
  );

export const useSaveBrowserTask = () =>
  useTaskWrite(({ id, body }: { id: string; body: SaveBrowserTask }) =>
    apiRequest(apiRoutes.browserTask(id), browserTaskDetailSchema, { method: 'PUT', body }),
  );

export const useArchiveBrowserTask = () =>
  useTaskWrite(({ id, archived }: { id: string; archived: boolean }) =>
    apiRequest(
      archived ? apiRoutes.browserTaskArchive(id) : apiRoutes.browserTaskUnarchive(id),
      browserTaskDetailSchema,
      {
        method: 'POST',
      },
    ),
  );

/** P9-10: run the saved task now, optionally only up to a step. */
export function useTestBrowserTask() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({
      id,
      upToStep,
      input,
    }: {
      id: string;
      upToStep: number | null;
      input: Record<string, unknown>;
    }) =>
      apiRequest(apiRoutes.browserTaskTestRun(id), firingResultSchema, {
        method: 'POST',
        body: { upToStep, input },
      }),
    onSuccess: () => void client.invalidateQueries({ queryKey: ['runs'] }),
  });
}

// ── Secrets ──
export const useSecrets = () =>
  useQuery({
    queryKey: keys.secrets,
    queryFn: ({ signal }) => apiRequest(apiRoutes.secrets, secretListSchema, { signal }),
  });

function useSecretWrite<T>(fn: (input: T) => Promise<unknown>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => void client.invalidateQueries({ queryKey: keys.secrets }),
  });
}
export const useCreateSecret = () =>
  useSecretWrite((body: { name: string; value: string; description: string }) =>
    apiRequest(apiRoutes.secrets, secretSummarySchema, { method: 'POST', body }),
  );
export const useUpdateSecret = () =>
  useSecretWrite(({ id, ...body }: { id: string; value?: string; description?: string }) =>
    apiRequest(apiRoutes.secret(id), secretSummarySchema, { method: 'PATCH', body }),
  );
export const useDeleteSecret = () =>
  useSecretWrite((id: string) => apiRequestVoid(apiRoutes.secret(id), { method: 'DELETE' }));

// ── Session profiles ──
export const useSessionProfiles = () =>
  useQuery({
    queryKey: keys.sessions,
    queryFn: ({ signal }) => apiRequest(apiRoutes.browserSessions, sessionProfileListSchema, { signal }),
  });
export function useImportSessionProfile() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: { name: string; description: string; storageState: unknown }) =>
      apiRequest(apiRoutes.browserSessions, sessionProfileSchema, { method: 'POST', body }),
    onSuccess: () => void client.invalidateQueries({ queryKey: keys.sessions }),
  });
}
export function useDeleteSessionProfile() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiRequestVoid(apiRoutes.browserSession(id), { method: 'DELETE' }),
    onSuccess: () => void client.invalidateQueries({ queryKey: keys.sessions }),
  });
}

// ── Network settings (admin) ──
export const useBrowserNetwork = () =>
  useQuery({
    queryKey: keys.network,
    queryFn: ({ signal }) => apiRequest(apiRoutes.networkSettings, browserNetworkSettingsSchema, { signal }),
  });
export function useSaveBrowserNetwork() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: BrowserNetworkSettings) =>
      apiRequest(apiRoutes.networkSettings, browserNetworkSettingsSchema, { method: 'PUT', body }),
    onSuccess: (data) => client.setQueryData(keys.network, data),
  });
}

/** Artifacts are served by the API to signed-in members only (cookie sent with the request). */
export const artifactUrl = (id: string) => new URL(apiRoutes.artifact(id), config.VITE_API_URL).toString();
