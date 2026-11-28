import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { parseWebEnv } from './env';

const health = (overrides: Record<string, unknown> = {}) => ({
  service: 'api',
  status: 'ok',
  version: '0.1.0',
  db: 'up',
  uptimeSeconds: 3,
  timestamp: '2026-11-28T10:00:00.000Z',
  ...overrides,
});

function mockFetch(impl: () => Promise<Response>) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(impl);
}

afterEach(() => cleanup());

describe('App', () => {
  it('shows the product name and an operational API with its database state', async () => {
    const fetchSpy = mockFetch(async () => Response.json(health()));
    render(<App apiUrl="http://api.test:4000" />);
    expect(screen.getByRole('heading', { level: 1, name: 'TriggerX' })).toBeTruthy();
    expect(await screen.findByText('Operational')).toBeTruthy();
    expect(screen.getByText('Connected')).toBeTruthy();
    expect(screen.getByText('0.1.0')).toBeTruthy();
    expect(String(fetchSpy.mock.calls[0]?.[0])).toBe('http://api.test:4000/health');
  });

  it('shows a degraded API when the database is down (HTTP 503)', async () => {
    mockFetch(async () => Response.json(health({ status: 'degraded', db: 'down' }), { status: 503 }));
    render(<App apiUrl="http://api.test:4000" />);
    expect(await screen.findByText('Degraded')).toBeTruthy();
    expect(screen.getByText('Disconnected')).toBeTruthy();
  });

  it('shows an unreachable API when the request fails', async () => {
    mockFetch(async () => {
      throw new TypeError('Failed to fetch');
    });
    render(<App apiUrl="http://api.test:4000" />);
    expect(await screen.findByText('Unreachable')).toBeTruthy();
    expect(screen.getByText(/did not respond/)).toBeTruthy();
  });

  it('rejects responses that do not match the health contract', async () => {
    mockFetch(async () => Response.json({ hello: 'world' }, { status: 200 }));
    render(<App apiUrl="http://api.test:4000" />);
    expect(await screen.findByText('Unreachable')).toBeTruthy();
    expect(screen.getByText(/Unexpected response/)).toBeTruthy();
  });
});

describe('parseWebEnv', () => {
  it('applies defaults', () => {
    expect(parseWebEnv({})).toEqual({ VITE_API_URL: 'http://localhost:4000', VITE_API_MODE: 'live' });
  });

  it('lists every invalid key', () => {
    expect(() => parseWebEnv({ VITE_API_URL: 'nope', VITE_API_MODE: 'fake' })).toThrow(
      /apps\/web \(2 problem\(s\)\)[\s\S]*VITE_API_URL[\s\S]*VITE_API_MODE/,
    );
  });
});
