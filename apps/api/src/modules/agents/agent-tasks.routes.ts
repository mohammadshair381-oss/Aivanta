import { apiRoutes, createAgentTaskSchema, firingResultSchema } from '@aivanta/shared';
import { type AnyRoute, defineRoute, mustAuth } from '../../http/route';
import type { AgentTasksService } from './agent-tasks.service';

/** Agent tasks start an autonomous agent: admins only. They are listed and followed as runs. */
export function agentTasksRoutes(tasks: AgentTasksService): AnyRoute[] {
  return [
    defineRoute({
      method: 'post',
      path: apiRoutes.agentTasks,
      summary: 'Submit an agent task (runs on the OpenCode runtime)',
      tag: 'Agent tasks',
      access: { roles: ['admin'] },
      body: createAgentTaskSchema,
      response: { status: 201, schema: firingResultSchema },
      handler: async ({ auth, body, req }) => ({ body: await tasks.create(mustAuth(auth), body, req) }),
    }),
  ];
}
