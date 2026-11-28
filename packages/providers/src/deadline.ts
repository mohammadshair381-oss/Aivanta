import { DEFAULT_TIMEOUT_MS } from './types';

export interface Deadline {
  signal: AbortSignal;
  timedOut(): boolean;
  callerAborted(): boolean;
  dispose(): void;
}

/**
 * Combine the caller's AbortSignal with a timeout, remembering which one fired so errors can be
 * reported as `timeout` (provider too slow) or passed through as a cancellation.
 */
export function createDeadline(timeoutMs: number | undefined, callerSignal?: AbortSignal): Deadline {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new DOMException('Provider request timed out', 'TimeoutError'));
  }, timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const onCallerAbort = () => controller.abort(callerSignal?.reason);
  if (callerSignal?.aborted) onCallerAbort();
  else callerSignal?.addEventListener('abort', onCallerAbort, { once: true });

  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    callerAborted: () => Boolean(callerSignal?.aborted) && !timedOut,
    dispose: () => {
      clearTimeout(timer);
      callerSignal?.removeEventListener('abort', onCallerAbort);
    },
  };
}

/** Run `task` under a deadline, mapping failures through `mapError`. */
export async function withDeadline<T>(
  timeoutMs: number | undefined,
  callerSignal: AbortSignal | undefined,
  task: (signal: AbortSignal) => Promise<T>,
  mapError: (error: unknown, context: { timedOut: boolean; callerAborted: boolean }) => Error,
): Promise<T> {
  const deadline = createDeadline(timeoutMs, callerSignal);
  try {
    return await task(deadline.signal);
  } catch (error) {
    throw mapError(error, { timedOut: deadline.timedOut(), callerAborted: deadline.callerAborted() });
  } finally {
    deadline.dispose();
  }
}
