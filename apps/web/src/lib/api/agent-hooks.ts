import { type CreateAgentTask, apiRoutes, firingResultSchema } from '@aivanta/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from './client';

/** Submit an agent task (admins). It becomes a queued run; follow it like any other run. */
export function useCreateAgentTask() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateAgentTask) =>
      apiRequest(apiRoutes.agentTasks, firingResultSchema, { method: 'POST', body }),
    onSuccess: () => void client.invalidateQueries({ queryKey: ['runs'] }),
  });
}
