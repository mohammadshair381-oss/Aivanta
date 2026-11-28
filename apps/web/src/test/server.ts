import { setupServer } from 'msw/node';
import { config } from '@/config';
import { createFixtures } from '@/mocks/fixtures';
import { createHandlers } from '@/mocks/handlers';

/** Fixed clock so fixture data is identical in every test run. */
export const TEST_NOW = new Date('2026-06-01T12:00:00.000Z');

export const server = setupServer(
  ...createHandlers({ apiUrl: config.VITE_API_URL, fixtures: createFixtures(TEST_NOW) }),
);

export const apiUrl = (path: string) => new URL(path, config.VITE_API_URL).toString();
