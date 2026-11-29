// Prompt queries and mutations (Phase 5).
import {
  type CreatePrompt,
  type PlaygroundRequest,
  type PromptDetail,
  type PromptExportFile,
  type RenderPreviewRequest,
  type SavePromptVersion,
  apiRoutes,
  playgroundRunListSchema,
  playgroundRunSchema,
  promptDetailSchema,
  promptExportFileSchema,
  promptImportResultSchema,
  promptListSchema,
  promptTagsSchema,
  promptVersionSchema,
  renderPreviewSchema,
} from '@triggerx/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest, withQuery } from './client';

export interface PromptFilters {
  tag?: string;
  archived: 'false' | 'true' | 'all';
}

export const promptKeys = {
  all: ['prompts'] as const,
  list: (filters: PromptFilters) => ['prompts', 'list', filters] as const,
  tags: ['prompts', 'tags'] as const,
  detail: (id: string) => ['prompt', id] as const,
  version: (id: string, version: number) => ['prompt', id, 'version', version] as const,
  runs: (id: string) => ['prompt', id, 'runs'] as const,
};

export const usePromptList = (filters: PromptFilters) =>
  useQuery({
    queryKey: promptKeys.list(filters),
    queryFn: ({ signal }) =>
      apiRequest(
        withQuery(apiRoutes.prompts, { pageSize: 100, archived: filters.archived, tag: filters.tag }),
        promptListSchema,
        { signal },
      ),
  });

export const usePromptTags = () =>
  useQuery({
    queryKey: promptKeys.tags,
    queryFn: ({ signal }) => apiRequest(apiRoutes.promptTags, promptTagsSchema, { signal }),
  });

export const usePromptVersion = (id: string, version: number | null) =>
  useQuery({
    queryKey: promptKeys.version(id, version ?? 0),
    queryFn: ({ signal }) =>
      apiRequest(apiRoutes.promptVersion(id, version as number), promptVersionSchema, { signal }),
    enabled: version !== null,
    staleTime: Number.POSITIVE_INFINITY, // versions never change
  });

export const usePlaygroundRuns = (id: string | undefined) =>
  useQuery({
    queryKey: promptKeys.runs(id ?? ''),
    queryFn: ({ signal }) =>
      apiRequest(apiRoutes.promptPlayground(id as string), playgroundRunListSchema, { signal }),
    enabled: Boolean(id),
  });

/** After any write: refresh lists and tags, and store the returned detail. */
function usePromptWrite<TInput>(mutationFn: (input: TInput) => Promise<PromptDetail>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: (prompt) => {
      client.setQueryData(promptKeys.detail(prompt.id), prompt);
      void client.invalidateQueries({ queryKey: promptKeys.all });
    },
  });
}

export const useCreatePrompt = () =>
  usePromptWrite((body: CreatePrompt) =>
    apiRequest(apiRoutes.prompts, promptDetailSchema, { method: 'POST', body }),
  );

export const useSavePrompt = () =>
  usePromptWrite(({ id, ...body }: SavePromptVersion & { id: string }) =>
    apiRequest(apiRoutes.prompt(id), promptDetailSchema, { method: 'PUT', body }),
  );

export const useRestorePromptVersion = () =>
  usePromptWrite(({ id, version, baseVersion }: { id: string; version: number; baseVersion: number }) =>
    apiRequest(apiRoutes.promptRestore(id, version), promptDetailSchema, {
      method: 'POST',
      body: { baseVersion },
    }),
  );

export const useSetPromptArchived = () =>
  usePromptWrite(({ id, archived }: { id: string; archived: boolean }) =>
    apiRequest(archived ? apiRoutes.promptArchive(id) : apiRoutes.promptUnarchive(id), promptDetailSchema, {
      method: 'POST',
    }),
  );

export const useDuplicatePrompt = () =>
  usePromptWrite((id: string) =>
    apiRequest(apiRoutes.promptDuplicate(id), promptDetailSchema, { method: 'POST' }),
  );

export const useRenderPreview = () =>
  useMutation({
    mutationFn: (body: RenderPreviewRequest) =>
      apiRequest(apiRoutes.promptPreview, renderPreviewSchema, { method: 'POST', body }),
  });

export function useRunPlayground(id: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: PlaygroundRequest) =>
      apiRequest(apiRoutes.promptPlayground(id), playgroundRunSchema, { method: 'POST', body }),
    onSuccess: () => client.invalidateQueries({ queryKey: promptKeys.runs(id) }),
  });
}

export const fetchPromptExport = (ids?: string[]) =>
  apiRequest(withQuery(apiRoutes.promptExport, { ids: ids?.join(',') }), promptExportFileSchema);

export function useImportPrompts() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (file: PromptExportFile) =>
      apiRequest(apiRoutes.promptImport, promptImportResultSchema, { method: 'POST', body: file }),
    onSuccess: () => client.invalidateQueries({ queryKey: promptKeys.all }),
  });
}
