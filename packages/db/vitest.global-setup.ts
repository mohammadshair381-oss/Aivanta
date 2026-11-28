import type { TestProject } from 'vitest/node';
import { startTestReplSet } from './src/testing';

export default async function setup(project: TestProject) {
  const replSet = await startTestReplSet();
  project.provide('mongoUri', replSet.uri);
  return async () => {
    await replSet.stop();
  };
}
