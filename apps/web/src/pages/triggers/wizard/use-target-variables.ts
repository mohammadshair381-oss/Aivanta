// The variables of what a trigger runs: a prompt version (the latest, or the pinned one), a
// browser task or a workflow (their latest inputs).
import type { PromptVariable, TargetType } from '@aivanta/shared';
import { useBrowserTask, usePrompt, useWorkflow } from '@/lib/api/hooks';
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
  type: TargetType = 'prompt',
) {
  // An automation takes no input: nothing is loaded for it.
  const isAutomation = type === 'social_post';
  const targetType = isAutomation ? 'prompt' : type;
  targetId = isAutomation ? '' : targetId;
  const isPrompt = targetType === 'prompt';
  const prompt = usePrompt(isPrompt && targetId ? targetId : undefined);
  const task = useBrowserTask(targetType === 'browser_task' && targetId ? targetId : undefined);
  const workflow = useWorkflow(targetType === 'workflow' && targetId ? targetId : undefined);
  const other = targetType === 'workflow' ? workflow : task;
  const version = isPrompt && versionPolicy === 'pinned' && pinned ? Number(pinned) : null;
  const pinnedVersion = usePromptVersion(targetId, isPrompt && targetId ? version : null);
  const variables: PromptVariable[] | undefined = isAutomation
    ? []
    : isPrompt
      ? version === null
        ? prompt.data?.variables
        : pinnedVersion.data?.snapshot.variables
      : other.data?.variables;
  const source = isPrompt ? prompt.data : other.data;
  return {
    prompt: source as TargetSummary | undefined,
    variables,
    isLoading:
      Boolean(targetId) &&
      (isPrompt ? prompt.isPending || (version !== null && pinnedVersion.isPending) : other.isPending),
    error: (isPrompt ? prompt.error : other.error) ?? pinnedVersion.error,
  };
}
