// Mock API for VITE_API_MODE=mock. Loaded lazily, so it is not part of the initial bundle in live mode.
//
// Requests to the API origin are answered in-page by the MSW handlers (via `getResponse`); every
// other request (JS chunks, fonts, …) goes straight to the network. We deliberately do not use the
// MSW service worker: it routes *every* same-origin request through a main-thread round trip, which
// made first loads take 10 s+ under CPU load (see docs/DECISIONS.md ADR-014).
import { getResponse } from 'msw';
import { MOCK_SCENARIO_KEY, type MockScenario, createHandlers } from './handlers';

function readScenario(): MockScenario {
  try {
    const value = sessionStorage.getItem(MOCK_SCENARIO_KEY);
    return value === 'error' || value === 'empty' || value === 'slow' ? value : null;
  } catch {
    return null;
  }
}

export function startMockApi(apiUrl: string): void {
  const handlers = createHandlers({ apiUrl, latencyMs: 250, scenario: readScenario });
  const apiOrigin = new URL(apiUrl).origin;
  const networkFetch = window.fetch.bind(window);

  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    if (new URL(request.url).origin !== apiOrigin) return networkFetch(input, init);
    const mocked = await getResponse(handlers, request);
    return (
      mocked ??
      Response.json(
        {
          error: {
            code: 'not_found',
            message: `No mock for ${request.method} ${request.url}`,
            requestId: 'mock',
          },
        },
        { status: 404 },
      )
    );
  };
}
