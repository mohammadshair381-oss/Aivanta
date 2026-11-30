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
  mySessions: '/api/me/sessions',
  mySession: (id: string) => `/api/me/sessions/${encodeURIComponent(id)}`,
  myOtherSessions: '/api/me/sessions/others',
  twoFactor: '/api/me/2fa',
  twoFactorSetup: '/api/me/2fa/setup',
  twoFactorEnable: '/api/me/2fa/enable',
  twoFactorDisable: '/api/me/2fa/disable',
  twoFactorRecoveryCodes: '/api/me/2fa/recovery-codes',
  loginSecondFactor: '/api/auth/login/2fa',
  apiTokens: '/api/me/tokens',
  apiToken: (id: string) => `/api/me/tokens/${encodeURIComponent(id)}`,
  securitySettings: '/api/settings/security',
  alertRules: '/api/alerts/rules',
  alertRule: (id: string) => `/api/alerts/rules/${encodeURIComponent(id)}`,
  alertChannels: '/api/alerts/channels',
  alertChannel: (id: string) => `/api/alerts/channels/${encodeURIComponent(id)}`,
  alertChannelTest: (id: string) => `/api/alerts/channels/${encodeURIComponent(id)}/test`,
  notifications: '/api/notifications',
  notificationsRead: '/api/notifications/read',
  audit: '/api/audit',
  auditExport: '/api/audit/export',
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
  triggerSchedulePreview: '/api/triggers/schedule-preview',
  triggerEnabled: (id: string) => `/api/triggers/${encodeURIComponent(id)}/enabled`,
  triggerDuplicate: (id: string) => `/api/triggers/${encodeURIComponent(id)}/duplicate`,
  triggerRun: (id: string) => `/api/triggers/${encodeURIComponent(id)}/run`,
  triggerWebhook: (id: string) => `/api/triggers/${encodeURIComponent(id)}/webhook`,
  triggerWebhookRotate: (id: string) => `/api/triggers/${encodeURIComponent(id)}/webhook/rotate`,
  /** Public inbound webhook endpoint (no session; the token in the URL identifies the trigger). */
  webhookReceive: (token: string) => `/hooks/${encodeURIComponent(token)}`,
  triggerUpcoming: '/api/triggers/upcoming',
  runCancel: (id: string) => `/api/runs/${encodeURIComponent(id)}/cancel`,
  runRerun: (id: string) => `/api/runs/${encodeURIComponent(id)}/rerun`,
  runStream: (id: string) => `/api/runs/${encodeURIComponent(id)}/stream`,
  runsStream: '/api/runs/stream',
  schedulerStatus: '/api/scheduler/status',
  prompts: '/api/prompts',
  prompt: (id: string) => `/api/prompts/${encodeURIComponent(id)}`,
  promptTags: '/api/prompts/tags',
  promptPreview: '/api/prompts/preview',
  promptExport: '/api/prompts/export',
  promptImport: '/api/prompts/import',
  promptVersion: (id: string, version: number | string) =>
    `/api/prompts/${encodeURIComponent(id)}/versions/${encodeURIComponent(String(version))}`,
  promptRestore: (id: string, version: number | string) =>
    `/api/prompts/${encodeURIComponent(id)}/versions/${encodeURIComponent(String(version))}/restore`,
  promptArchive: (id: string) => `/api/prompts/${encodeURIComponent(id)}/archive`,
  promptUnarchive: (id: string) => `/api/prompts/${encodeURIComponent(id)}/unarchive`,
  promptDuplicate: (id: string) => `/api/prompts/${encodeURIComponent(id)}/duplicate`,
  promptPlayground: (id: string) => `/api/prompts/${encodeURIComponent(id)}/playground`,
  workflows: '/api/workflows',
  workflow: (id: string) => `/api/workflows/${encodeURIComponent(id)}`,
  workflowArchive: (id: string) => `/api/workflows/${encodeURIComponent(id)}/archive`,
  workflowUnarchive: (id: string) => `/api/workflows/${encodeURIComponent(id)}/unarchive`,
  workflowDuplicate: (id: string) => `/api/workflows/${encodeURIComponent(id)}/duplicate`,
  workflowTestRun: (id: string) => `/api/workflows/${encodeURIComponent(id)}/test-run`,
  workflowExport: (id: string) => `/api/workflows/${encodeURIComponent(id)}/export`,
  workflowVersion: (id: string, version: number | string) =>
    `/api/workflows/${encodeURIComponent(id)}/versions/${encodeURIComponent(String(version))}`,
  workflowImport: '/api/workflows/import',
  workflowValidate: '/api/workflows/validate',
  workflowTemplates: '/api/workflow-templates',
  browserTasks: '/api/browser-tasks',
  browserTask: (id: string) => `/api/browser-tasks/${encodeURIComponent(id)}`,
  browserTaskArchive: (id: string) => `/api/browser-tasks/${encodeURIComponent(id)}/archive`,
  browserTaskUnarchive: (id: string) => `/api/browser-tasks/${encodeURIComponent(id)}/unarchive`,
  browserTaskTestRun: (id: string) => `/api/browser-tasks/${encodeURIComponent(id)}/test-run`,
  secrets: '/api/secrets',
  secret: (id: string) => `/api/secrets/${encodeURIComponent(id)}`,
  browserSessions: '/api/browser-sessions',
  browserSession: (id: string) => `/api/browser-sessions/${encodeURIComponent(id)}`,
  artifact: (id: string) => `/api/artifacts/${encodeURIComponent(id)}`,
  networkSettings: '/api/settings/network',
  emailSettings: '/api/settings/email',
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

/** Router pattern for a two-parameter helper, e.g. `routePattern2(apiRoutes.promptVersion, 'id', 'version')`. */
export function routePattern2(
  build: (a: string, b: string) => string,
  first: string,
  second: string,
): string {
  return build('__first__', '__second__')
    .replace('__first__', `:${first}`)
    .replace('__second__', `:${second}`);
}
