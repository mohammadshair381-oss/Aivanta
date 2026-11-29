import {
  type ChangePasswordRequest,
  type CreateProviderConnection,
  type CreateUserRequest,
  type MeResponse,
  type ResetPasswordRequest,
  type UpdateUserRequest,
  type WorkspaceSettings,
  type LoginRequest,
  type RegisterRequest,
  type RunStatus,
  type UpdateProfileRequest,
  apiHealthSchema,
  apiRoutes,
  browserTaskDetailSchema,
  browserTaskListSchema,
  dashboardSummarySchema,
  meResponseSchema,
  monitoringOverviewSchema,
  promptDetailSchema,
  registrationStatusSchema,
  promptListSchema,
  providerConnectionListSchema,
  providerConnectionSchema,
  runDetailSchema,
  runListSchema,
  triggerDetailSchema,
  triggerListSchema,
  userListSchema,
  userSchema,
  workspaceSettingsSchema,
  workflowDetailSchema,
  workflowListSchema,
} from '@triggerx/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { config } from '@/config';
import { apiRequest, apiRequestVoid, withQuery } from './client';
import { setCsrfToken } from './session';

/** Lists are loaded in one page for now; server-side pagination arrives with the live API. */
const LIST_PAGE_SIZE = 100;

export const queryKeys = {
  health: ['health'] as const,
  me: ['me'] as const,
  dashboard: ['dashboard'] as const,
  monitoring: ['monitoring'] as const,
  runs: (filters: RunFilters) => ['runs', filters] as const,
  run: (id: string) => ['run', id] as const,
  triggers: ['triggers'] as const,
  trigger: (id: string) => ['trigger', id] as const,
  prompts: ['prompts'] as const,
  prompt: (id: string) => ['prompt', id] as const,
  workflows: ['workflows'] as const,
  workflow: (id: string) => ['workflow', id] as const,
  browserTasks: ['browserTasks'] as const,
  browserTask: (id: string) => ['browserTask', id] as const,
  providers: ['providers'] as const,
  providerModels: (id: string) => ['providerModels', id] as const,
  pricing: ['pricing'] as const,
  users: ['users'] as const,
  registration: ['registration'] as const,
  workspaceSettings: ['workspaceSettings'] as const,
};

const listPath = (path: string, extra: Record<string, string | undefined> = {}) =>
  withQuery(path, { pageSize: LIST_PAGE_SIZE, ...extra });

export const useApiHealth = () =>
  useQuery({
    queryKey: queryKeys.health,
    queryFn: async ({ signal }) => {
      // /health answers 503 with a valid body when degraded, so read it directly.
      const response = await fetch(new URL('/health', config.VITE_API_URL), { signal });
      return apiHealthSchema.parse(await response.json());
    },
    refetchInterval: 30_000,
    retry: false,
  });

export const useMe = () =>
  useQuery({
    queryKey: queryKeys.me,
    queryFn: async ({ signal }) =>
      rememberSession(await apiRequest(apiRoutes.auth.me, meResponseSchema, { signal })),
    retry: false,
  });

export const useDashboardSummary = () =>
  useQuery({
    queryKey: queryKeys.dashboard,
    queryFn: ({ signal }) => apiRequest(apiRoutes.dashboard, dashboardSummarySchema, { signal }),
  });

export const useMonitoringOverview = () =>
  useQuery({
    queryKey: queryKeys.monitoring,
    queryFn: ({ signal }) => apiRequest(apiRoutes.monitoring, monitoringOverviewSchema, { signal }),
    refetchInterval: 15_000,
  });

export interface RunFilters {
  status?: RunStatus;
  triggerId?: string;
  /** Only runs whose attempts were all used up by retryable failures. */
  deadLettered?: boolean;
}

/** `live` reloads on every mount and every 10 s (until run events stream over SSE in Phase 8). */
export const useRuns = (filters: RunFilters = {}, { live = false }: { live?: boolean } = {}) =>
  useQuery({
    queryKey: queryKeys.runs(filters),
    ...(live ? { staleTime: 0, refetchInterval: 10_000 } : {}),
    queryFn: ({ signal }) =>
      apiRequest(
        listPath(apiRoutes.runs, {
          status: filters.status,
          triggerId: filters.triggerId,
          deadLettered: filters.deadLettered === undefined ? undefined : String(filters.deadLettered),
        }),
        runListSchema,
        { signal },
      ),
  });

export const useRun = (id: string) =>
  useQuery({
    queryKey: queryKeys.run(id),
    queryFn: ({ signal }) => apiRequest(apiRoutes.run(id), runDetailSchema, { signal }),
  });

export const useTriggers = () =>
  useQuery({
    queryKey: queryKeys.triggers,
    queryFn: ({ signal }) => apiRequest(listPath(apiRoutes.triggers), triggerListSchema, { signal }),
  });

export const useTrigger = (id: string | undefined) =>
  useQuery({
    queryKey: queryKeys.trigger(id ?? ''),
    queryFn: ({ signal }) => apiRequest(apiRoutes.trigger(id as string), triggerDetailSchema, { signal }),
    enabled: Boolean(id),
  });

export const usePrompts = () =>
  useQuery({
    queryKey: queryKeys.prompts,
    queryFn: ({ signal }) => apiRequest(listPath(apiRoutes.prompts), promptListSchema, { signal }),
  });

export const usePrompt = (id: string | undefined) =>
  useQuery({
    queryKey: queryKeys.prompt(id ?? ''),
    queryFn: ({ signal }) => apiRequest(apiRoutes.prompt(id as string), promptDetailSchema, { signal }),
    enabled: Boolean(id),
  });

export const useWorkflows = () =>
  useQuery({
    queryKey: queryKeys.workflows,
    queryFn: ({ signal }) => apiRequest(listPath(apiRoutes.workflows), workflowListSchema, { signal }),
  });

export const useWorkflow = (id: string | undefined) =>
  useQuery({
    queryKey: queryKeys.workflow(id ?? ''),
    queryFn: ({ signal }) => apiRequest(apiRoutes.workflow(id as string), workflowDetailSchema, { signal }),
    enabled: Boolean(id),
  });

export const useBrowserTasks = () =>
  useQuery({
    queryKey: queryKeys.browserTasks,
    queryFn: ({ signal }) => apiRequest(listPath(apiRoutes.browserTasks), browserTaskListSchema, { signal }),
  });

export const useBrowserTask = (id: string | undefined) =>
  useQuery({
    queryKey: queryKeys.browserTask(id ?? ''),
    queryFn: ({ signal }) =>
      apiRequest(apiRoutes.browserTask(id as string), browserTaskDetailSchema, { signal }),
    enabled: Boolean(id),
  });

export const useProviders = () =>
  useQuery({
    queryKey: queryKeys.providers,
    queryFn: ({ signal }) =>
      apiRequest(listPath(apiRoutes.providers), providerConnectionListSchema, { signal }),
  });

export const useUsers = () =>
  useQuery({
    queryKey: queryKeys.users,
    queryFn: ({ signal }) => apiRequest(listPath(apiRoutes.users), userListSchema, { signal }),
  });

export function useCreateProvider() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateProviderConnection) =>
      apiRequest(apiRoutes.providers, providerConnectionSchema, { method: 'POST', body }),
    onSuccess: () => client.invalidateQueries({ queryKey: queryKeys.providers }),
  });
}

/** Keep the CSRF token from every session response. */
function rememberSession(me: MeResponse): MeResponse {
  setCsrfToken(me.csrfToken);
  return me;
}

export const useRegistrationStatus = () =>
  useQuery({
    queryKey: queryKeys.registration,
    queryFn: ({ signal }) => apiRequest(apiRoutes.auth.registration, registrationStatusSchema, { signal }),
    retry: false,
  });

export function useLogin() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (body: LoginRequest) =>
      rememberSession(await apiRequest(apiRoutes.auth.login, meResponseSchema, { method: 'POST', body })),
    onSuccess: (me) => client.setQueryData(queryKeys.me, me),
  });
}

export function useRegister() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (body: RegisterRequest) =>
      rememberSession(await apiRequest(apiRoutes.auth.register, meResponseSchema, { method: 'POST', body })),
    onSuccess: (me) => client.setQueryData(queryKeys.me, me),
  });
}

export function useLogout() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => apiRequestVoid(apiRoutes.auth.logout, { method: 'POST' }),
    onSettled: () => {
      setCsrfToken('');
      client.clear();
    },
  });
}

export function useUpdateProfile() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (body: UpdateProfileRequest) =>
      rememberSession(await apiRequest(apiRoutes.profile, meResponseSchema, { method: 'PATCH', body })),
    onSuccess: (me) => client.setQueryData(queryKeys.me, me),
  });
}

export const useChangePassword = () =>
  useMutation({
    mutationFn: (body: ChangePasswordRequest) => apiRequestVoid(apiRoutes.password, { method: 'POST', body }),
  });

// --- user management (admins) ---------------------------------------------------------------

export function useCreateUser() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateUserRequest) =>
      apiRequest(apiRoutes.users, userSchema, { method: 'POST', body }),
    onSuccess: () => client.invalidateQueries({ queryKey: queryKeys.users }),
  });
}

export function useUpdateUser() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...body }: UpdateUserRequest & { id: string }) =>
      apiRequest(apiRoutes.user(id), userSchema, { method: 'PATCH', body }),
    onSuccess: () => client.invalidateQueries({ queryKey: queryKeys.users }),
  });
}

export const useResetUserPassword = () =>
  useMutation({
    mutationFn: ({ id, ...body }: ResetPasswordRequest & { id: string }) =>
      apiRequestVoid(apiRoutes.userPassword(id), { method: 'POST', body }),
  });

export const useWorkspaceSettings = (enabled = true) =>
  useQuery({
    queryKey: queryKeys.workspaceSettings,
    queryFn: ({ signal }) => apiRequest(apiRoutes.workspaceSettings, workspaceSettingsSchema, { signal }),
    enabled,
  });

export function useUpdateWorkspaceSettings() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: Partial<WorkspaceSettings>) =>
      apiRequest(apiRoutes.workspaceSettings, workspaceSettingsSchema, { method: 'PATCH', body }),
    onSuccess: (settings) => client.setQueryData(queryKeys.workspaceSettings, settings),
  });
}
