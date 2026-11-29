// Workflow queries and mutations (Phase 10).
import {
  type EmailSettings,
  type SaveWorkflow,
  type WorkflowExport,
  apiRoutes,
  emailSettingsSchema,
  firingResultSchema,
  workflowDetailSchema,
  workflowExportSchema,
  workflowTemplateListSchema,
  workflowValidationSchema,
  workflowVersionSchema,
} from '@triggerx/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { z } from 'zod';
import { apiRequest } from './client';
import { queryKeys } from './hooks';

const keys = {
  templates: ['workflowTemplates'] as const,
  version: (id: string, version: number) => ['workflowVersion', id, version] as const,
  email: ['emailSettings'] as const,
};

type Detail = z.infer<typeof workflowDetailSchema>;

function useWorkflowWrite<T>(fn: (input: T) => Promise<Detail>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: (workflow) => {
      client.setQueryData(queryKeys.workflow(workflow.id), workflow);
      void client.invalidateQueries({ queryKey: queryKeys.workflows });
    },
  });
}

export const useCreateWorkflow = () =>
  useWorkflowWrite((body: SaveWorkflow) =>
    apiRequest(apiRoutes.workflows, workflowDetailSchema, { method: 'POST', body }),
  );

export const useSaveWorkflow = () =>
  useWorkflowWrite(({ id, body }: { id: string; body: SaveWorkflow }) =>
    apiRequest(apiRoutes.workflow(id), workflowDetailSchema, { method: 'PUT', body }),
  );

export const useArchiveWorkflow = () =>
  useWorkflowWrite(({ id, archived }: { id: string; archived: boolean }) =>
    apiRequest(
      archived ? apiRoutes.workflowArchive(id) : apiRoutes.workflowUnarchive(id),
      workflowDetailSchema,
      {
        method: 'POST',
      },
    ),
  );

export const useDuplicateWorkflow = () =>
  useWorkflowWrite((id: string) =>
    apiRequest(apiRoutes.workflowDuplicate(id), workflowDetailSchema, { method: 'POST' }),
  );

export const useImportWorkflow = () =>
  useWorkflowWrite((body: WorkflowExport) =>
    apiRequest(apiRoutes.workflowImport, workflowDetailSchema, { method: 'POST', body }),
  );

/** The portable JSON of a saved workflow (P10-10). */
export const fetchWorkflowExport = (id: string) =>
  apiRequest(apiRoutes.workflowExport(id), workflowExportSchema);

/** P10-04: problems with a graph, shown on the canvas while editing. */
export const validateWorkflow = (body: { nodes: unknown[]; edges: unknown[] }, signal?: AbortSignal) =>
  apiRequest(apiRoutes.workflowValidate, workflowValidationSchema, { method: 'POST', body, signal });

export const useWorkflowTemplates = () =>
  useQuery({
    queryKey: keys.templates,
    queryFn: ({ signal }) => apiRequest(apiRoutes.workflowTemplates, workflowTemplateListSchema, { signal }),
    staleTime: Infinity,
  });

/** The graph of the version a run used (the run overlay draws it). */
export const useWorkflowVersion = (id: string | undefined, version: number | null | undefined) =>
  useQuery({
    queryKey: keys.version(id ?? '', version ?? 0),
    queryFn: ({ signal }) =>
      apiRequest(apiRoutes.workflowVersion(id as string, version as number), workflowVersionSchema, {
        signal,
      }),
    enabled: Boolean(id && version),
    staleTime: Infinity,
  });

/** P10-09: run the saved workflow with sample input. */
export function useTestRunWorkflow() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: Record<string, unknown> }) =>
      apiRequest(apiRoutes.workflowTestRun(id), firingResultSchema, { method: 'POST', body: { input } }),
    onSuccess: () => void client.invalidateQueries({ queryKey: ['runs'] }),
  });
}

// ── Email (SMTP) setting, admins ──
export const useEmailSettings = () =>
  useQuery({
    queryKey: keys.email,
    queryFn: ({ signal }) => apiRequest(apiRoutes.emailSettings, emailSettingsSchema, { signal }),
  });

export function useSaveEmailSettings() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: EmailSettings) =>
      apiRequest(apiRoutes.emailSettings, emailSettingsSchema, { method: 'PUT', body }),
    onSuccess: (value) => client.setQueryData(keys.email, value),
  });
}
