/** REST paths shared by the web client, the mock layer and (from Phase 3) the API. */
export const apiRoutes = {
  auth: {
    me: '/api/auth/me',
    login: '/api/auth/login',
    register: '/api/auth/register',
    registration: '/api/auth/registration',
    logout: '/api/auth/logout',
  },
  profile: '/api/me/profile',
  password: '/api/me/password',
  workspaceSettings: '/api/settings/workspace',
  user: (id: string) => `/api/users/${encodeURIComponent(id)}`,
  userPassword: (id: string) => `/api/users/${encodeURIComponent(id)}/password`,
  dashboard: '/api/dashboard/summary',
  monitoring: '/api/monitoring/overview',
  runs: '/api/runs',
  run: (id: string) => `/api/runs/${encodeURIComponent(id)}`,
  triggers: '/api/triggers',
  trigger: (id: string) => `/api/triggers/${encodeURIComponent(id)}`,
  prompts: '/api/prompts',
  prompt: (id: string) => `/api/prompts/${encodeURIComponent(id)}`,
  workflows: '/api/workflows',
  workflow: (id: string) => `/api/workflows/${encodeURIComponent(id)}`,
  browserTasks: '/api/browser-tasks',
  browserTask: (id: string) => `/api/browser-tasks/${encodeURIComponent(id)}`,
  providers: '/api/providers',
  provider: (id: string) => `/api/providers/${encodeURIComponent(id)}`,
  providerTest: (id: string) => `/api/providers/${encodeURIComponent(id)}/test`,
  providerModels: (id: string) => `/api/providers/${encodeURIComponent(id)}/models`,
  pricing: '/api/settings/pricing',
  users: '/api/users',
} as const;

/**
 * Router pattern for an id-taking route helper: `routePattern(apiRoutes.user)` → "/api/users/:id".
 * (The helpers URL-encode their argument, so ":id" cannot be passed to them directly.)
 */
export function routePattern(build: (id: string) => string, param = 'id'): string {
  return build('__param__').replace('__param__', `:${param}`);
}
