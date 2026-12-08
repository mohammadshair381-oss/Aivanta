// useRunEvents (P8-11): live run updates over SSE, including changes made before the stream opened.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useRunEvents } from './run-hooks';

vi.mock('@/config', () => ({ config: { VITE_API_MODE: 'live', VITE_API_URL: 'http://api.test' } }));

class FakeEventSource {
  static last: FakeEventSource | null = null;
  readonly listeners = new Map<string, Array<(event: MessageEvent<string>) => void>>();
  closed = false;
  constructor(readonly url: URL) {
    FakeEventSource.last = this;
  }
  addEventListener(type: string, listener: (event: MessageEvent<string>) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  emit(type: string, data = '') {
    for (const listener of this.listeners.get(type) ?? []) listener(new MessageEvent(type, { data }));
  }
  close() {
    this.closed = true;
  }
}

describe('useRunEvents', () => {
  let client: QueryClient;
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );

  beforeEach(() => {
    client = new QueryClient();
    vi.stubGlobal('EventSource', FakeEventSource);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('refetches the run when the stream opens, so changes made before it connected are not missed', () => {
    // Regression: a re-run finished before its page subscribed and the page stayed "Queued".
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    const { unmount } = renderHook(() => useRunEvents('run_1'), { wrapper });
    const source = FakeEventSource.last as FakeEventSource;
    expect(source.url.pathname).toBe('/api/runs/run_1/stream');
    source.emit('open');
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['run', 'run_1'] });
    unmount();
    expect(source.closed).toBe(true);
  });

  it("refreshes the trigger list too: each trigger shows its last run's status", () => {
    // Regression: the Triggers list kept a finished run as "queued" until the page was reloaded.
    vi.useFakeTimers();
    try {
      const invalidate = vi.spyOn(client, 'invalidateQueries');
      renderHook(() => useRunEvents(), { wrapper });
      const source = FakeEventSource.last as FakeEventSource;
      source.emit('open');
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ['triggers'] });
      // And an open trigger page, whose "Last run" may have changed while disconnected.
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ['trigger'] });

      invalidate.mockClear();
      source.emit(
        'run',
        JSON.stringify({ id: 'run_3', status: 'succeeded', updatedAt: new Date().toISOString() }),
      );
      expect(invalidate).not.toHaveBeenCalledWith({ queryKey: ['triggers'] });
      // List refreshes are batched (a busy workspace sends many events per second).
      vi.advanceTimersByTime(500);
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ['triggers'] });
    } finally {
      vi.useRealTimers();
    }
  });

  it('refreshes the run named in each event', () => {
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    renderHook(() => useRunEvents(), { wrapper });
    FakeEventSource.last?.emit(
      'run',
      JSON.stringify({ id: 'run_2', status: 'succeeded', updatedAt: new Date().toISOString() }),
    );
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['run', 'run_2'] });
  });
});
