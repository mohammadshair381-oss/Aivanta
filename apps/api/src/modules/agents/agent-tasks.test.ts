// Agent tasks API (ADR-039): admins submit an instruction; it becomes a queued agent_task run with
// its job, listed and followed through the runs API. The API never contacts OpenCode itself.
import type { TestDatabase } from '@aivanta/db/testing';
import type { JobQueue } from '@aivanta/queue';
import { type FiringResult, type RunDetail, type RunSummary, apiRoutes } from '@aivanta/shared';
import type { Express } from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import {
  type TestClient,
  addMember,
  bootstrapAdmin,
  buildTestApp,
  clearDatabase,
  openTestDatabase,
} from '../../test-helpers';
import { agentTaskName } from './agent-tasks.service';

const INSTRUCTION =
  'Create a folder named Aivanta-Test inside the mounted workspace. Inside it, create a file named hello.txt containing exactly: Hello from OpenCode!';

let db: TestDatabase;
let app: Express;
let queue: JobQueue;
let admin: TestClient;
let editor: TestClient;
let viewer: TestClient;

const issues = (body: unknown) =>
  ((body as { error: { details?: Array<{ path: string; message: string }> } }).error.details ?? []).map(
    (d) => `${d.path}: ${d.message}`,
  );

beforeAll(async () => {
  db = await openTestDatabase(inject('mongoUri'), 'api_agent_tasks');
});
afterAll(async () => {
  await db.dropAndClose();
});
beforeEach(async () => {
  await clearDatabase(db);
  ({ app, queue } = await buildTestApp(db));
  admin = await bootstrapAdmin(app);
  editor = await addMember(app, admin, 'editor');
  viewer = await addMember(app, admin, 'viewer');
});

describe('agent tasks (ADR-039)', () => {
  it('queues an agent_task run with its job, and lists it under its target type', async () => {
    const res = await admin.write('post', apiRoutes.agentTasks, {
      instruction: INSTRUCTION,
      check: { path: 'Aivanta-Test\\hello.txt', content: 'Hello from OpenCode!' },
      timeoutSeconds: 300,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const { run } = res.body as FiringResult;
    expect(run).toMatchObject({
      status: 'queued',
      source: 'manual',
      trigger: null,
      maxAttempts: 1,
      target: { type: 'agent_task', name: agentTaskName(INSTRUCTION) },
    });
    expect(await queue.get(run.id)).toMatchObject({ type: 'agent_run', status: 'queued', maxAttempts: 1 });

    const detail = (await viewer.get(apiRoutes.run(run.id))).body as RunDetail;
    expect(detail.input).toEqual({
      instruction: INSTRUCTION,
      check: { path: 'Aivanta-Test/hello.txt', content: 'Hello from OpenCode!' },
    });

    const listed = (await viewer.get(`${apiRoutes.runs}?targetType=agent_task`)).body as {
      items: RunSummary[];
    };
    expect(listed.items.map((r) => r.id)).toEqual([run.id]);
    const prompts = (await viewer.get(`${apiRoutes.runs}?targetType=prompt`)).body as { items: RunSummary[] };
    expect(prompts.items).toEqual([]);

    const audit = await db.connection.collection('auditEvents').findOne({ action: 'agent_task.create' });
    expect(audit).toMatchObject({ targetType: 'run', targetId: run.id, outcome: 'success' });
  });

  it('is for admins only, also when running a task again', async () => {
    expect((await editor.write('post', apiRoutes.agentTasks, { instruction: INSTRUCTION })).status).toBe(403);
    expect((await viewer.write('post', apiRoutes.agentTasks, { instruction: INSTRUCTION })).status).toBe(403);
    const { run } = (await admin.write('post', apiRoutes.agentTasks, { instruction: INSTRUCTION }))
      .body as FiringResult;
    const byEditor = await editor.write('post', apiRoutes.runRerun(run.id));
    expect(byEditor.status).toBe(403);
    expect((await admin.write('post', apiRoutes.runRerun(run.id))).status).toBe(201);
  });

  it('rejects checks outside the workspace and empty instructions', async () => {
    for (const path of ['../outside.txt', 'C:\\Windows\\win.ini', '/etc/passwd', 'a/../../b.txt']) {
      const res = await admin.write('post', apiRoutes.agentTasks, {
        instruction: INSTRUCTION,
        check: { path, content: 'x' },
      });
      expect(res.status, path).toBe(400);
      expect(issues(res.body).join(' '), path).toMatch(/body\.check\.path/);
    }
    const empty = await admin.write('post', apiRoutes.agentTasks, { instruction: '   ' });
    expect(issues(empty.body)).toEqual(['body.instruction: Describe the task']);
    const tooLong = await admin.write('post', apiRoutes.agentTasks, {
      instruction: INSTRUCTION,
      timeoutSeconds: 7200,
    });
    expect(tooLong.status).toBe(400);
  });

  it('names a task after the first line of its instruction', () => {
    expect(agentTaskName('Tidy the notes\nthen more')).toBe('Tidy the notes');
    expect(agentTaskName('x'.repeat(100))).toHaveLength(80);
  });
});
