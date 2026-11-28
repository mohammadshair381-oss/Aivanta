// Network guard for the provider test suite (P4-11). Every HTTP request goes through msw; a request
// without a matching handler is rejected *and* recorded, and any recorded request fails the test.
import { afterAll, afterEach, beforeAll, expect } from 'vitest';
import { server } from './server';

const unhandled: string[] = [];

beforeAll(() => {
  server.events.on('request:unhandled', ({ request }) => {
    unhandled.push(`${request.method} ${request.url}`);
  });
  server.listen({ onUnhandledFrame: 'error' });
});

afterEach(() => {
  server.resetHandlers();
  const leaked = unhandled.splice(0);
  expect(leaked, 'tests must not make real network calls').toEqual([]);
});

afterAll(() => server.close());

/** Clear the record after a test that deliberately triggers the guard. */
export function takeUnhandledRequests(): string[] {
  return unhandled.splice(0);
}
