/** Every route of the dashboard with the h1 it must render (fixture data is deterministic). */
export interface RouteCase {
  name: string;
  path: string;
  heading: string | RegExp;
}

export const ROUTES: RouteCase[] = [
  { name: 'dashboard', path: '/', heading: 'Dashboard' },
  { name: 'runs', path: '/runs', heading: 'Runs' },
  { name: 'run-detail', path: '/runs/run_1000', heading: 'Daily news digest' },
  { name: 'run-detail-browser', path: '/runs/run_993', heading: 'Competitor price check' },
  { name: 'run-detail-workflow', path: '/runs/run_989', heading: 'Ticket escalation' },
  { name: 'triggers', path: '/triggers', heading: 'Triggers' },
  { name: 'trigger-new', path: '/triggers/new', heading: 'New trigger' },
  { name: 'trigger-upcoming', path: '/triggers/upcoming', heading: 'Upcoming runs' },
  { name: 'trigger-detail', path: '/triggers/trg_1', heading: 'Morning news briefing' },
  { name: 'trigger-edit', path: '/triggers/trg_1/edit', heading: 'Edit Morning news briefing' },
  { name: 'automations', path: '/automations', heading: 'Automations' },
  { name: 'automation-new', path: '/automations/new', heading: 'New automation' },
  { name: 'automation-detail', path: '/automations/aut_1', heading: 'Daily shop posts' },
  { name: 'automation-edit', path: '/automations/aut_1/edit', heading: 'Edit Daily shop posts' },
  { name: 'automation-accounts', path: '/automations/accounts', heading: 'Publishing accounts' },
  { name: 'prompts', path: '/prompts', heading: 'Prompts' },
  { name: 'prompt-new', path: '/prompts/new', heading: 'New prompt' },
  { name: 'prompt-edit', path: '/prompts/prm_1', heading: 'Daily news digest' },
  { name: 'workflows', path: '/workflows', heading: 'Workflows' },
  { name: 'workflow-new', path: '/workflows/new', heading: 'New workflow' },
  { name: 'workflow-builder', path: '/workflows/wf_1', heading: 'Daily digest' },
  { name: 'browser-tasks', path: '/browser-tasks', heading: 'Browser tasks' },
  { name: 'browser-task-new', path: '/browser-tasks/new', heading: 'New browser task' },
  { name: 'browser-task-edit', path: '/browser-tasks/bt_1', heading: 'Competitor price check' },
  { name: 'providers', path: '/providers', heading: 'Providers' },
  { name: 'monitoring', path: '/monitoring', heading: 'Monitoring' },
  { name: 'monitoring-7d', path: '/monitoring?range=7d', heading: 'Monitoring' },
  { name: 'alerts', path: '/alerts', heading: 'Alerts' },
  { name: 'alerts-channels', path: '/alerts?tab=channels', heading: 'Alerts' },
  { name: 'settings-profile', path: '/settings/profile', heading: 'Settings' },
  { name: 'settings-users', path: '/settings/users', heading: 'Settings' },
  { name: 'settings-pricing', path: '/settings/pricing', heading: 'Settings' },
  { name: 'settings-secrets', path: '/settings/secrets', heading: 'Settings' },
  { name: 'settings-browser-sessions', path: '/settings/browser-sessions', heading: 'Settings' },
  { name: 'settings-network', path: '/settings/network', heading: 'Settings' },
  { name: 'settings-email', path: '/settings/email', heading: 'Settings' },
  { name: 'settings-security', path: '/settings/security', heading: 'Settings' },
  { name: 'settings-api-tokens', path: '/settings/api-tokens', heading: 'Settings' },
  { name: 'settings-audit', path: '/settings/audit', heading: 'Settings' },
  { name: 'settings-appearance', path: '/settings/appearance', heading: 'Settings' },
  { name: 'login', path: '/login', heading: 'Sign in to Aivanta' },
  { name: 'register', path: '/register', heading: 'Create an Aivanta account' },
  { name: 'not-found', path: '/no-such-page', heading: 'Page not found' },
];

/** List pages and the empty-state title each shows when there is no data. */
export const LIST_PAGES = [
  { path: '/runs', heading: 'Runs', emptyTitle: 'No runs yet' },
  { path: '/triggers', heading: 'Triggers', emptyTitle: 'No triggers yet' },
  { path: '/automations', heading: 'Automations', emptyTitle: 'No automations yet' },
  { path: '/prompts', heading: 'Prompts', emptyTitle: 'No prompts yet' },
  { path: '/workflows', heading: 'Workflows', emptyTitle: 'No workflows yet' },
  { path: '/browser-tasks', heading: 'Browser tasks', emptyTitle: 'No browser tasks yet' },
  { path: '/providers', heading: 'Providers', emptyTitle: 'No providers connected' },
  { path: '/settings/users', heading: 'Settings', emptyTitle: 'No members' },
];
