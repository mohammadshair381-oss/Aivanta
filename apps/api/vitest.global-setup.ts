import { startTestReplSet } from '@triggerx/db/testing';
import type { TestProject } from 'vitest/node';

export default async function setup(project: TestProject) {
  const replSet = await startTestReplSet();
  project.provide('mongoUri', replSet.uri);
  return async () => {
    await replSet.stop();
  };
}
