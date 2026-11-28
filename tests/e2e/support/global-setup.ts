import type { FullConfig } from '@playwright/test';
import { startLiveStack } from './live-stack';

/** Start the real stack only when the "live" project is part of this run. */
export default async function globalSetup(config: FullConfig) {
  const projectArgs = process.argv.filter((arg) => arg.startsWith('--project'));
  const screenshotsOnly = process.argv.some((arg) => arg.includes('@screenshots'));
  const liveSelected =
    !screenshotsOnly &&
    (projectArgs.length === 0 || process.argv.some((arg) => /(^|=)live$/.test(arg))) &&
    config.projects.some((project) => project.name === 'live');
  if (!liveSelected) return undefined;
  return startLiveStack();
}
