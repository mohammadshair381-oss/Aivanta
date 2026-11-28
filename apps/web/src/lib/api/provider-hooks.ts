// Provider connection, model listing and pricing queries (Phase 4).
import {
  type UpdatePricingTable,
  type UpdateProviderConnection,
  apiRoutes,
  pricingTableSchema,
  providerConnectionSchema,
  providerModelsResponseSchema,
  providerTestResultSchema,
} from '@triggerx/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest, apiRequestVoid, withQuery } from './client';
import { queryKeys } from './hooks';

export function useUpdateProvider() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...body }: UpdateProviderConnection & { id: string }) =>
      apiRequest(apiRoutes.provider(id), providerConnectionSchema, { method: 'PATCH', body }),
    onSuccess: (connection) => {
      void client.invalidateQueries({ queryKey: queryKeys.providers });
      void client.invalidateQueries({ queryKey: queryKeys.providerModels(connection.id) });
    },
  });
}

export function useDeleteProvider() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiRequestVoid(apiRoutes.provider(id), { method: 'DELETE' }),
    onSuccess: () => client.invalidateQueries({ queryKey: queryKeys.providers }),
  });
}

/** Test connection: provider failures come back as `{ ok: false, error }`, not as a thrown error. */
export function useTestProvider() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      apiRequest(apiRoutes.providerTest(id), providerTestResultSchema, { method: 'POST' }),
    onSuccess: (result) => {
      void client.invalidateQueries({ queryKey: queryKeys.providers });
      if (result.ok)
        void client.invalidateQueries({ queryKey: queryKeys.providerModels(result.connection.id) });
    },
  });
}

export const useProviderModels = (id: string | undefined, enabled = true) =>
  useQuery({
    queryKey: queryKeys.providerModels(id ?? ''),
    queryFn: ({ signal }) =>
      apiRequest(apiRoutes.providerModels(id as string), providerModelsResponseSchema, { signal }),
    enabled: Boolean(id) && enabled,
    staleTime: 5 * 60_000,
  });

export function useRefreshProviderModels() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      apiRequest(withQuery(apiRoutes.providerModels(id), { refresh: 'true' }), providerModelsResponseSchema),
    onSuccess: (models, id) => client.setQueryData(queryKeys.providerModels(id), models),
  });
}

export const usePricing = () =>
  useQuery({
    queryKey: queryKeys.pricing,
    queryFn: ({ signal }) => apiRequest(apiRoutes.pricing, pricingTableSchema, { signal }),
  });

export function useUpdatePricing() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: UpdatePricingTable) =>
      apiRequest(apiRoutes.pricing, pricingTableSchema, { method: 'PUT', body }),
    onSuccess: (table) => client.setQueryData(queryKeys.pricing, table),
  });
}
