// The variables of the prompt version a trigger runs: the latest version, or the pinned one.
import type { PromptVariable } from '@triggerx/shared';
import { usePrompt } from '@/lib/api/hooks';
import { usePromptVersion } from '@/lib/api/prompt-hooks';

export function useTargetVariables(promptId: string, versionPolicy: 'latest' | 'pinned', pinned: string) {
  const prompt = usePrompt(promptId || undefined);
  const version = versionPolicy === 'pinned' && pinned ? Number(pinned) : null;
  const pinnedVersion = usePromptVersion(promptId, promptId ? version : null);
  const variables: PromptVariable[] | undefined =
    version === null ? prompt.data?.variables : pinnedVersion.data?.snapshot.variables;
  return {
    prompt: prompt.data,
    variables,
    isLoading: Boolean(promptId) && (prompt.isPending || (version !== null && pinnedVersion.isPending)),
    error: prompt.error ?? pinnedVersion.error,
  };
}
