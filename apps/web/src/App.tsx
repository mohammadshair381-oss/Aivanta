import { useEffect, useState } from 'react';
import { type ApiHealthState, fetchApiHealth } from './lib/api-health';

const POLL_INTERVAL_MS = 15_000;

const LABELS: Record<ApiHealthState['kind'], string> = {
  loading: 'Checking…',
  ok: 'Operational',
  degraded: 'Degraded',
  unreachable: 'Unreachable',
};

export function App({ apiUrl }: { apiUrl: string }) {
  const [state, setState] = useState<ApiHealthState>({ kind: 'loading' });

  useEffect(() => {
    const controller = new AbortController();
    const check = () => {
      fetchApiHealth(apiUrl, controller.signal)
        .then(setState)
        .catch(() => undefined); // aborted on unmount
    };
    check();
    const timer = setInterval(check, POLL_INTERVAL_MS);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [apiUrl]);

  return (
    <main className="shell">
      <header>
        <h1>TriggerX</h1>
        <p className="tagline">Run AI work on autopilot.</p>
      </header>

      <section className="card" aria-labelledby="api-status-heading">
        <h2 id="api-status-heading">API status</h2>
        <p className={`status status--${state.kind}`} role="status" aria-live="polite">
          <span className="dot" aria-hidden="true" />
          {LABELS[state.kind]}
        </p>
        {(state.kind === 'ok' || state.kind === 'degraded') && (
          <dl className="facts">
            <dt>Database</dt>
            <dd>{state.health.db === 'up' ? 'Connected' : 'Disconnected'}</dd>
            <dt>Version</dt>
            <dd>{state.health.version}</dd>
          </dl>
        )}
        {state.kind === 'unreachable' && <p className="hint">{state.reason}</p>}
        <p className="hint">
          Endpoint: <code>{apiUrl}</code>
        </p>
      </section>
    </main>
  );
}
