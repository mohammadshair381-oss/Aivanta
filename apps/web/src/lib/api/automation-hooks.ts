// Publishing automations: queries and mutations for automations, their posts and publishing accounts.
import {
  type ApproveSocialPost,
  type AutomationAction,
  type AutomationDetail,
  type AutomationInput,
  type CreatePublishingAccount,
  type ResolveSocialPost,
  type SocialPost,
  type UpdatePublishingAccount,
  apiRoutes,
  automationDetailSchema,
  automationListSchema,
  firingResultSchema,
  publishingAccountCheckSchema,
  publishingAccountListSchema,
  publishingAccountSchema,
  socialPostListSchema,
  socialPostSchema,
} from '@aivanta/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest, apiRequestVoid, withQuery } from './client';

export const automationKeys = {
  list: ['automations'] as const,
  detail: (id: string) => ['automation', id] as const,
  executions: (id: string) => ['automation', id, 'executions'] as const,
  accounts: ['publishingAccounts'] as const,
};

/** Posts move on while the page is open (written, published, confirmed), so lists refresh on their own. */
const REFRESH_MS = 10_000;

export const useAutomations = () =>
  useQuery({
    queryKey: automationKeys.list,
    queryFn: ({ signal }) => apiRequest(apiRoutes.automations, automationListSchema, { signal }),
    refetchInterval: REFRESH_MS,
  });

export const useAutomation = (id: string | undefined) =>
  useQuery({
    queryKey: automationKeys.detail(id ?? ''),
    queryFn: ({ signal }) =>
      apiRequest(apiRoutes.automation(id as string), automationDetailSchema, { signal }),
    enabled: Boolean(id),
    refetchInterval: REFRESH_MS,
  });

export const useExecutions = (automationId: string) =>
  useQuery({
    queryKey: automationKeys.executions(automationId),
    queryFn: ({ signal }) =>
      apiRequest(
        withQuery(apiRoutes.automationExecutions(automationId), { pageSize: 100 }),
        socialPostListSchema,
        { signal },
      ),
    refetchInterval: REFRESH_MS,
  });

/** After a write: store the returned automation and refresh the list. */
function useAutomationWrite<TInput>(mutationFn: (input: TInput) => Promise<AutomationDetail>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: (automation) => {
      client.setQueryData(automationKeys.detail(automation.id), automation);
      void client.invalidateQueries({ queryKey: automationKeys.list });
      void client.invalidateQueries({ queryKey: automationKeys.executions(automation.id) });
      // The automation's trigger changed with it.
      void client.invalidateQueries({ queryKey: ['triggers'] });
    },
  });
}

export const useCreateAutomation = () =>
  useAutomationWrite((body: AutomationInput) =>
    apiRequest(apiRoutes.automations, automationDetailSchema, { method: 'POST', body }),
  );

export const useUpdateAutomation = () =>
  useAutomationWrite(({ id, body }: { id: string; body: AutomationInput }) =>
    apiRequest(apiRoutes.automation(id), automationDetailSchema, { method: 'PUT', body }),
  );

export const useAutomationAction = () =>
  useAutomationWrite(({ id, action }: { id: string; action: AutomationAction }) =>
    apiRequest(apiRoutes.automationStatus(id), automationDetailSchema, { method: 'POST', body: { action } }),
  );

export function useDeleteAutomation() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiRequestVoid(apiRoutes.automation(id), { method: 'DELETE' }),
    onSuccess: (_, id) => {
      client.removeQueries({ queryKey: automationKeys.detail(id) });
      void client.invalidateQueries({ queryKey: automationKeys.list });
      void client.invalidateQueries({ queryKey: ['triggers'] });
    },
  });
}

export function useRunAutomation() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      apiRequest(apiRoutes.automationRun(id), firingResultSchema, { method: 'POST' }),
    onSuccess: (_, id) => {
      // The automation's key is also the prefix of its executions.
      void client.invalidateQueries({ queryKey: automationKeys.detail(id) });
      void client.invalidateQueries({ queryKey: automationKeys.list });
      void client.invalidateQueries({ queryKey: ['runs'] });
    },
  });
}

/** After a decision on one post: refresh its automation's posts and totals. */
function usePostWrite<TInput>(mutationFn: (input: TInput) => Promise<SocialPost>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: (post) => {
      void client.invalidateQueries({ queryKey: automationKeys.detail(post.automationId) });
      void client.invalidateQueries({ queryKey: automationKeys.list });
    },
  });
}

export const useApprovePost = () =>
  usePostWrite(({ id, ...body }: ApproveSocialPost & { id: string }) =>
    apiRequest(apiRoutes.socialPostApprove(id), socialPostSchema, { method: 'POST', body }),
  );

export const useRejectPost = () =>
  usePostWrite(({ id, reason }: { id: string; reason: string }) =>
    apiRequest(apiRoutes.socialPostReject(id), socialPostSchema, { method: 'POST', body: { reason } }),
  );

export const useResolvePost = () =>
  usePostWrite(({ id, ...body }: ResolveSocialPost & { id: string }) =>
    apiRequest(apiRoutes.socialPostResolve(id), socialPostSchema, { method: 'POST', body }),
  );

export const useSharePost = () =>
  usePostWrite(({ id, url, shared }: { id: string; url: string; shared: boolean }) =>
    apiRequest(apiRoutes.socialPostShare(id), socialPostSchema, { method: 'POST', body: { url, shared } }),
  );

export const usePublishingAccounts = () =>
  useQuery({
    queryKey: automationKeys.accounts,
    queryFn: ({ signal }) =>
      apiRequest(apiRoutes.publishingAccounts, publishingAccountListSchema, { signal }),
  });

export function useSavePublishingAccount() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { id?: string; body: CreatePublishingAccount | UpdatePublishingAccount }) =>
      input.id
        ? apiRequest(apiRoutes.publishingAccount(input.id), publishingAccountSchema, {
            method: 'PUT',
            body: input.body,
          })
        : apiRequest(apiRoutes.publishingAccounts, publishingAccountSchema, {
            method: 'POST',
            body: input.body,
          }),
    onSuccess: () => void client.invalidateQueries({ queryKey: automationKeys.accounts }),
  });
}

export function useCheckPublishingAccount() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      apiRequest(apiRoutes.publishingAccountCheck(id), publishingAccountCheckSchema, { method: 'POST' }),
    onSuccess: () => void client.invalidateQueries({ queryKey: automationKeys.accounts }),
  });
}

export function useDeletePublishingAccount() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiRequestVoid(apiRoutes.publishingAccount(id), { method: 'DELETE' }),
    onSuccess: () => void client.invalidateQueries({ queryKey: automationKeys.accounts }),
  });
}
