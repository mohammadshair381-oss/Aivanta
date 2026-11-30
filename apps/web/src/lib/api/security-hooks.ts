// Account security (Phase 11): sessions, two-factor sign-in, personal API tokens, the workspace
// 2FA requirement, and the second sign-in step.
import {
  type CreateApiToken,
  type SecuritySettings,
  apiRoutes,
  apiTokenListSchema,
  createdApiTokenSchema,
  meResponseSchema,
  recoveryCodesSchema,
  securitySettingsSchema,
  sessionListSchema,
  twoFactorSetupSchema,
  twoFactorStatusSchema,
} from '@triggerx/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest, apiRequestVoid } from './client';
import { queryKeys } from './hooks';
import { setCsrfToken } from './session';

export const securityKeys = {
  sessions: ['mySessions'] as const,
  twoFactor: ['twoFactor'] as const,
  tokens: ['apiTokens'] as const,
  settings: ['securitySettings'] as const,
};

export const useMySessions = () =>
  useQuery({
    queryKey: securityKeys.sessions,
    queryFn: ({ signal }) => apiRequest(apiRoutes.mySessions, sessionListSchema, { signal }),
  });

export function useRevokeSession() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiRequestVoid(apiRoutes.mySession(id), { method: 'DELETE' }),
    onSuccess: () => client.invalidateQueries({ queryKey: securityKeys.sessions }),
  });
}

export function useRevokeOtherSessions() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => apiRequestVoid(apiRoutes.myOtherSessions, { method: 'DELETE' }),
    onSuccess: () => client.invalidateQueries({ queryKey: securityKeys.sessions }),
  });
}

export const useTwoFactor = () =>
  useQuery({
    queryKey: securityKeys.twoFactor,
    queryFn: ({ signal }) => apiRequest(apiRoutes.twoFactor, twoFactorStatusSchema, { signal }),
  });

export const useStartTwoFactorSetup = () =>
  useMutation({
    mutationFn: () => apiRequest(apiRoutes.twoFactorSetup, twoFactorSetupSchema, { method: 'POST' }),
  });

/** Turning 2FA on or off changes what /me reports, so both are refreshed. */
function useSecurityMutation<TInput, TOutput>(fn: (input: TInput) => Promise<TOutput>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: securityKeys.twoFactor }),
        client.invalidateQueries({ queryKey: queryKeys.me }),
      ]);
    },
  });
}

export const useEnableTwoFactor = () =>
  useSecurityMutation((body: { secret: string; code: string }) =>
    apiRequest(apiRoutes.twoFactorEnable, recoveryCodesSchema, { method: 'POST', body }),
  );

export const useDisableTwoFactor = () =>
  useSecurityMutation((body: { password: string }) =>
    apiRequestVoid(apiRoutes.twoFactorDisable, { method: 'POST', body }),
  );

export const useRegenerateRecoveryCodes = () =>
  useSecurityMutation((body: { code: string }) =>
    apiRequest(apiRoutes.twoFactorRecoveryCodes, recoveryCodesSchema, { method: 'POST', body }),
  );

export function useLoginSecondFactor() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (code: string) => {
      const me = await apiRequest(apiRoutes.loginSecondFactor, meResponseSchema, {
        method: 'POST',
        body: { code },
      });
      setCsrfToken(me.csrfToken);
      return me;
    },
    onSuccess: (me) => client.setQueryData(queryKeys.me, me),
  });
}

export const useApiTokens = () =>
  useQuery({
    queryKey: securityKeys.tokens,
    queryFn: ({ signal }) => apiRequest(apiRoutes.apiTokens, apiTokenListSchema, { signal }),
  });

export function useCreateApiToken() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateApiToken) =>
      apiRequest(apiRoutes.apiTokens, createdApiTokenSchema, { method: 'POST', body }),
    onSuccess: () => client.invalidateQueries({ queryKey: securityKeys.tokens }),
  });
}

export function useRevokeApiToken() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiRequestVoid(apiRoutes.apiToken(id), { method: 'DELETE' }),
    onSuccess: () => client.invalidateQueries({ queryKey: securityKeys.tokens }),
  });
}

export const useSecuritySettings = (enabled = true) =>
  useQuery({
    queryKey: securityKeys.settings,
    enabled,
    queryFn: ({ signal }) => apiRequest(apiRoutes.securitySettings, securitySettingsSchema, { signal }),
  });

export function useUpdateSecuritySettings() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: SecuritySettings) =>
      apiRequest(apiRoutes.securitySettings, securitySettingsSchema, { method: 'PUT', body }),
    onSuccess: (value) => {
      client.setQueryData(securityKeys.settings, value);
      void client.invalidateQueries({ queryKey: securityKeys.twoFactor });
    },
  });
}
