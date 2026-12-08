import type { Repositories } from '@aivanta/db';
import { isObjectId } from '@aivanta/db';
import {
  type TaskAction,
  apiRoutes,
  routePattern,
  taskCreateSchema,
  taskDetailSchema,
  taskDraftSchema,
  taskPlanResultSchema,
  taskSettingsSchema,
  taskSummarySchema,
} from '@aivanta/shared';
import { z } from 'zod';
import { ValidationError } from '../../errors';
import { type AnyRoute, defineRoute, mustAuth } from '../../http/route';
import type { AuditLog } from '../audit';
import { TASKS_DEFAULT_CONNECTION_KEY, type TaskPlannerService } from './planner.service';
import type { TasksService } from './tasks.service';

const EDITORS = { roles: ['admin', 'editor'] } as const;
const EVERYONE = { roles: ['admin', 'editor', 'viewer'] } as const;
const idParams = z.object({ id: z.string().min(1).max(64) });

/**
 * Tasks (ADR-044): plan a task from Name, Instruction and Target, save the confirmed plan, run,
 * pause, resume and delete it, and the workspace's choice of AI connection for tasks.
 */
export function tasksRoutes(
  planner: TaskPlannerService,
  tasks: TasksService,
  deps: { repos: Repositories; audit: AuditLog },
): AnyRoute[] {
  const action = (name: TaskAction, summary: string) =>
    defineRoute({
      method: 'post',
      path: routePattern((id) => apiRoutes.taskAction(id, name)),
      summary,
      tag: 'Tasks',
      access: EDITORS,
      params: idParams,
      response: { status: 200, schema: taskDetailSchema },
      handler: async ({ auth, params, req }) => ({
        body: await tasks.act(mustAuth(auth), params.id, name, req),
      }),
    });
  return [
    defineRoute({
      method: 'get',
      path: apiRoutes.tasks,
      summary: 'Every task, with its status, timing and last run',
      tag: 'Tasks',
      access: EVERYONE,
      response: { status: 200, schema: z.object({ items: z.array(taskSummarySchema) }) },
      handler: async ({ auth }) => ({ body: await tasks.list(mustAuth(auth)) }),
    }),
    defineRoute({
      method: 'post',
      path: apiRoutes.tasks,
      summary: 'Save a planned task (it runs now, or on the schedule its instruction states)',
      tag: 'Tasks',
      access: EDITORS,
      body: taskCreateSchema,
      response: { status: 201, schema: taskDetailSchema },
      handler: async ({ auth, body, req }) => ({
        status: 201,
        body: await tasks.create(mustAuth(auth), body, req),
      }),
    }),
    defineRoute({
      method: 'get',
      path: routePattern(apiRoutes.task),
      summary: 'One task: its instruction, plan and recent runs',
      tag: 'Tasks',
      access: EVERYONE,
      params: idParams,
      response: { status: 200, schema: taskDetailSchema },
      handler: async ({ auth, params }) => ({ body: await tasks.get(mustAuth(auth), params.id) }),
    }),
    defineRoute({
      method: 'delete',
      path: routePattern(apiRoutes.task),
      summary: 'Delete a task (its run history is kept)',
      tag: 'Tasks',
      access: EDITORS,
      params: idParams,
      response: { status: 204 },
      handler: async ({ auth, params, req }) => {
        await tasks.remove(mustAuth(auth), params.id, req);
      },
    }),
    action('run', 'Run a task once more, now'),
    action('pause', 'Pause a task: its schedule stops until it is resumed'),
    action('resume', 'Resume a paused task from its next scheduled time'),
    defineRoute({
      method: 'post',
      path: apiRoutes.tasksPlan,
      summary: 'Plan a task from its name, instruction and target (nothing is saved)',
      tag: 'Tasks',
      access: { roles: ['admin', 'editor'] },
      rateLimit: 'providerCalls',
      body: taskDraftSchema,
      response: { status: 200, schema: taskPlanResultSchema },
      handler: async ({ auth, body, req }) => ({ body: await planner.plan(mustAuth(auth), body, req) }),
    }),
    defineRoute({
      method: 'get',
      path: apiRoutes.taskSettings,
      summary: 'The AI connection tasks use',
      tag: 'Tasks',
      access: { roles: ['admin', 'editor', 'viewer'] },
      response: { status: 200, schema: taskSettingsSchema },
      handler: async ({ auth }) => ({
        body: {
          defaultConnectionId: await deps.repos.settings.get<string | null>(
            { workspaceId: mustAuth(auth).workspaceId },
            TASKS_DEFAULT_CONNECTION_KEY,
            null,
          ),
        },
      }),
    }),
    defineRoute({
      method: 'put',
      path: apiRoutes.taskSettings,
      summary: 'Choose the AI connection tasks use',
      tag: 'Tasks',
      access: { roles: ['admin'] },
      body: taskSettingsSchema,
      response: { status: 200, schema: taskSettingsSchema },
      handler: async ({ auth, body, req }) => {
        const a = mustAuth(auth);
        const ctx = { workspaceId: a.workspaceId };
        const id = body.defaultConnectionId;
        if (id) {
          const connection = isObjectId(id) ? await deps.repos.providers.get(ctx, id) : null;
          if (!connection?.enabled) {
            throw new ValidationError([
              { path: 'body.defaultConnectionId', message: 'Choose an enabled AI connection' },
            ]);
          }
        }
        await deps.repos.settings.set(ctx, TASKS_DEFAULT_CONNECTION_KEY, id, a.userId);
        await deps.audit.record(a.workspaceId, req, {
          actorUserId: a.userId,
          action: 'settings.tasks_update',
          outcome: 'success',
          targetType: 'settings',
          targetId: TASKS_DEFAULT_CONNECTION_KEY,
          metadata: { defaultConnectionId: id },
        });
        return { body: { defaultConnectionId: id } };
      },
    }),
  ];
}
