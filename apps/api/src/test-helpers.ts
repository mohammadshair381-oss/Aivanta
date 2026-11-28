import { createLogger } from '@triggerx/core/logger';
import type { Express } from 'express';
import { type AppDependencies, createApp } from './app';

export const silentLogger = createLogger({ service: 'api-test', level: 'silent' });

export function buildTestApp(overrides: Partial<AppDependencies> & Pick<AppDependencies, 'db'>): Express {
  return createApp({
    logger: silentLogger,
    version: '0.0.0-test',
    webOrigins: ['http://localhost:5173'],
    nodeEnv: 'test',
    ...overrides,
  });
}
