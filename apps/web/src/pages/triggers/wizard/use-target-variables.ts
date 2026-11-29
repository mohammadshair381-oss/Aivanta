// The variables of what a trigger runs: a prompt version (the latest, or the pinned one) or a
// browser task (its latest variables).
import type { PromptVariable } from '@triggerx/shared';
import { useBrowserTask, usePrompt } from '@/lib/api/hooks';
import { usePromptVersion } from '@/lib/api/prompt-hooks';

export interface TargetSummary {
  name: string;
  description: string;
  latestVersion: number;
  updatedAt: string;
  versions: Array<{ version: number; note: string }>;
}

export function useTargetVariables(
  targetId: string,
  versionPolicy: 'latest' | 'pinned',
  pinned: string,
  targetType: 'prompt' | 'browser_task' = 'prompt',
) {
  const isPrompt = targetType === 'prompt';
  const prompt = usePrompt(isPrompt && targetId ? targetId : undefined);
  const task = useBrowserTask(!isPrompt && targetId ? targetId : undefined);
  const version = isPrompt && versionPolicy === 'pinned' && pinned ? Number(pinned) : null;
  const pinnedVersion = usePromptVersion(targetId, isPrompt && targetId ? version : null);
  const variables: PromptVariable[] | undefined = isPrompt
    ? version === null
      ? prompt.data?.variables
      : pinnedVersion.data?.snapshot.variables
    : task.data?.variables;
  const source = isPrompt ? prompt.data : task.data;
  return {
    prompt: source as TargetSummary | undefined,
    variables,
    isLoading:
      Boolean(targetId) &&
      (isPrompt ? prompt.isPending || (version !== null && pinnedVersion.isPending) : task.isPending),
    error: (isPrompt ? prompt.error : task.error) ?? pinnedVersion.error,
  };
}
