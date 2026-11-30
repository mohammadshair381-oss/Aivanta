// Monitoring (P11-01), alert rules and channels (P11-03/04), notifications and the audit log
// (P11-05).
import {
  type AuditQueryInput,
  type MonitoringRange,
  type SaveAlertRule,
  type SaveChannel,
  alertRuleListSchema,
  alertRuleSchema,
  apiRoutes,
  auditPageSchema,
  channelListSchema,
  channelSchema,
  monitoringOverviewSchema,
  notificationListSchema,
} from '@triggerx/shared';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest, apiRequestVoid, withQuery } from './client';

export type AuditFilters = Omit<AuditQueryInput, 'page' | 'pageSize'> & { page?: number };

export const monitoringKeys = {
  overview: (range: MonitoringRange) => ['monitoring', range] as const,
  rules: ['alertRules'] as const,
  channels: ['alertChannels'] as const,
  notifications: ['notifications'] as const,
  audit: (filters: AuditFilters) => ['audit', filters] as const,
};

export const useMonitoringOverview = (range: MonitoringRange = '24h') =>
  useQuery({
    queryKey: monitoringKeys.overview(range),
    queryFn: ({ signal }) =>
      apiRequest(withQuery(apiRoutes.monitoring, { range }), monitoringOverviewSchema, { signal }),
    refetchInterval: 15_000,
    placeholderData: keepPreviousData,
  });

export const useAlertRules = () =>
  useQuery({
    queryKey: monitoringKeys.rules,
    queryFn: ({ signal }) => apiRequest(apiRoutes.alertRules, alertRuleListSchema, { signal }),
    refetchInterval: 15_000,
  });

export function useSaveAlertRule() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string | null; body: SaveAlertRule }) =>
      id
        ? apiRequest(apiRoutes.alertRule(id), alertRuleSchema, { method: 'PUT', body })
        : apiRequest(apiRoutes.alertRules, alertRuleSchema, { method: 'POST', body }),
    onSuccess: () => client.invalidateQueries({ queryKey: monitoringKeys.rules }),
  });
}

export function useDeleteAlertRule() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiRequestVoid(apiRoutes.alertRule(id), { method: 'DELETE' }),
    onSuccess: () => client.invalidateQueries({ queryKey: monitoringKeys.rules }),
  });
}

export const useChannels = (enabled = true) =>
  useQuery({
    queryKey: monitoringKeys.channels,
    enabled,
    queryFn: ({ signal }) => apiRequest(apiRoutes.alertChannels, channelListSchema, { signal }),
  });

export function useSaveChannel() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string | null; body: SaveChannel }) =>
      id
        ? apiRequest(apiRoutes.alertChannel(id), channelSchema, { method: 'PUT', body })
        : apiRequest(apiRoutes.alertChannels, channelSchema, { method: 'POST', body }),
    onSuccess: () => client.invalidateQueries({ queryKey: monitoringKeys.channels }),
  });
}

export function useDeleteChannel() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiRequestVoid(apiRoutes.alertChannel(id), { method: 'DELETE' }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: monitoringKeys.channels });
      await client.invalidateQueries({ queryKey: monitoringKeys.rules });
    },
  });
}

export function useTestChannel() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiRequest(apiRoutes.alertChannelTest(id), channelSchema, { method: 'POST' }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: monitoringKeys.channels });
      await client.invalidateQueries({ queryKey: monitoringKeys.notifications });
    },
  });
}

export const useNotifications = () =>
  useQuery({
    queryKey: monitoringKeys.notifications,
    queryFn: ({ signal }) => apiRequest(apiRoutes.notifications, notificationListSchema, { signal }),
    refetchInterval: 30_000,
  });

export function useMarkNotificationsRead() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (ids: string[] | 'all') =>
      apiRequest(apiRoutes.notificationsRead, notificationListSchema, { method: 'POST', body: { ids } }),
    onSuccess: (data) => client.setQueryData(monitoringKeys.notifications, data),
  });
}

/** Query-string values for the audit filters (shared by the page and the CSV export). */
export const auditQueryParams = (filters: AuditFilters) => ({
  actor: filters.actor,
  action: filters.action,
  resource: filters.resource,
  resourceId: filters.resourceId,
  from: filters.from,
  to: filters.to,
});

export const useAuditLog = (filters: AuditFilters, enabled = true) =>
  useQuery({
    queryKey: monitoringKeys.audit(filters),
    enabled,
    placeholderData: keepPreviousData,
    queryFn: ({ signal }) =>
      apiRequest(
        withQuery(apiRoutes.audit, { ...auditQueryParams(filters), page: filters.page ?? 1, pageSize: 50 }),
        auditPageSchema,
        { signal },
      ),
  });
