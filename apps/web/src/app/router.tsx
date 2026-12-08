import { type RouteObject, createBrowserRouter } from 'react-router';
import { AppShell } from '@/components/layout/app-shell';
import { AuthLayout } from '@/components/layout/auth-layout';
import { RequireAuth } from '@/components/layout/require-auth';
import type { RouteHandle } from '@/components/layout/breadcrumbs';
import { PageSkeleton } from '@/components/common/states';
import { NotFoundPage, RouteErrorPage } from '@/pages/not-found-page';

const handle = (crumb: RouteHandle['crumb']): RouteHandle => ({ crumb });

/**
 * Every page is lazy-loaded so each route ships as its own chunk; a skeleton is shown while a
 * route chunk loads on the first visit.
 */
export const routes: RouteObject[] = [
  {
    element: <AuthLayout />,
    errorElement: <RouteErrorPage />,
    children: [
      { path: '/login', lazy: () => import('@/pages/auth/login-page'), HydrateFallback: PageSkeleton },
      { path: '/register', lazy: () => import('@/pages/auth/register-page'), HydrateFallback: PageSkeleton },
    ],
  },
  {
    path: '/',
    element: (
      <RequireAuth>
        <AppShell />
      </RequireAuth>
    ),
    errorElement: <RouteErrorPage />,
    handle: handle('Dashboard'),
    children: [
      { index: true, lazy: () => import('@/pages/dashboard-page'), HydrateFallback: PageSkeleton },
      {
        path: 'runs',
        handle: handle('Runs'),
        children: [
          { index: true, lazy: () => import('@/pages/runs/runs-page'), HydrateFallback: PageSkeleton },
          {
            path: ':runId',
            handle: handle((m) => `Run ${m.params.runId ?? ''}`),
            lazy: () => import('@/pages/runs/run-detail-page'),
            HydrateFallback: PageSkeleton,
          },
        ],
      },
      {
        path: 'triggers',
        handle: handle('Triggers'),
        children: [
          {
            index: true,
            lazy: () => import('@/pages/triggers/triggers-page'),
            HydrateFallback: PageSkeleton,
          },
          {
            path: 'new',
            handle: handle('New trigger'),
            lazy: () => import('@/pages/triggers/trigger-wizard-page'),
            HydrateFallback: PageSkeleton,
          },
          {
            path: 'upcoming',
            handle: handle('Upcoming runs'),
            lazy: () => import('@/pages/triggers/upcoming-page'),
            HydrateFallback: PageSkeleton,
          },
          {
            path: ':triggerId',
            handle: handle('Trigger'),
            children: [
              {
                index: true,
                lazy: () => import('@/pages/triggers/trigger-detail-page'),
                HydrateFallback: PageSkeleton,
              },
              {
                path: 'edit',
                handle: handle('Edit'),
                lazy: () => import('@/pages/triggers/trigger-wizard-page'),
                HydrateFallback: PageSkeleton,
              },
            ],
          },
        ],
      },
      {
        path: 'automations',
        handle: handle('Automations'),
        children: [
          {
            index: true,
            lazy: () => import('@/pages/automations/automations-page'),
            HydrateFallback: PageSkeleton,
          },
          {
            path: 'new',
            handle: handle('New automation'),
            lazy: () => import('@/pages/automations/automation-editor-page'),
            HydrateFallback: PageSkeleton,
          },
          {
            path: 'accounts',
            handle: handle('Publishing accounts'),
            lazy: () => import('@/pages/automations/publishing-accounts-page'),
            HydrateFallback: PageSkeleton,
          },
          {
            path: ':automationId',
            handle: handle('Automation'),
            children: [
              {
                index: true,
                lazy: () => import('@/pages/automations/automation-detail-page'),
                HydrateFallback: PageSkeleton,
              },
              {
                path: 'edit',
                handle: handle('Edit'),
                lazy: () => import('@/pages/automations/automation-editor-page'),
                HydrateFallback: PageSkeleton,
              },
            ],
          },
        ],
      },
      {
        path: 'prompts',
        handle: handle('Prompts'),
        children: [
          { index: true, lazy: () => import('@/pages/prompts/prompts-page'), HydrateFallback: PageSkeleton },
          {
            path: 'new',
            handle: handle('New prompt'),
            lazy: () => import('@/pages/prompts/prompt-editor-page'),
            HydrateFallback: PageSkeleton,
          },
          {
            path: ':promptId',
            handle: handle('Edit prompt'),
            lazy: () => import('@/pages/prompts/prompt-editor-page'),
            HydrateFallback: PageSkeleton,
          },
        ],
      },
      {
        path: 'workflows',
        handle: handle('Workflows'),
        children: [
          {
            index: true,
            lazy: () => import('@/pages/workflows/workflows-page'),
            HydrateFallback: PageSkeleton,
          },
          {
            path: ':workflowId',
            handle: handle('Workflow'),
            lazy: () => import('@/pages/workflows/workflow-builder-page'),
            HydrateFallback: PageSkeleton,
          },
        ],
      },
      {
        path: 'browser-tasks',
        handle: handle('Browser tasks'),
        children: [
          {
            index: true,
            lazy: () => import('@/pages/browser-tasks/browser-tasks-page'),
            HydrateFallback: PageSkeleton,
          },
          {
            path: 'new',
            handle: handle('New task'),
            lazy: () => import('@/pages/browser-tasks/browser-task-editor-page'),
            HydrateFallback: PageSkeleton,
          },
          {
            path: ':taskId',
            handle: handle('Edit task'),
            lazy: () => import('@/pages/browser-tasks/browser-task-editor-page'),
            HydrateFallback: PageSkeleton,
          },
        ],
      },
      {
        path: 'agent-tasks',
        handle: handle('Agent tasks'),
        lazy: () => import('@/pages/agents/agent-tasks-page'),
        HydrateFallback: PageSkeleton,
      },
      {
        path: 'providers',
        handle: handle('Providers'),
        lazy: () => import('@/pages/providers/providers-page'),
        HydrateFallback: PageSkeleton,
      },
      {
        path: 'monitoring',
        handle: handle('Monitoring'),
        lazy: () => import('@/pages/monitoring-page'),
        HydrateFallback: PageSkeleton,
      },
      {
        path: 'alerts',
        handle: handle('Alerts'),
        lazy: () => import('@/pages/alerts/alerts-page'),
        HydrateFallback: PageSkeleton,
      },
      {
        path: 'settings',
        handle: handle('Settings'),
        lazy: () => import('@/pages/settings/settings-layout'),
        HydrateFallback: PageSkeleton,
        children: [
          {
            index: true,
            lazy: async () => ({ Component: (await import('./settings-redirect')).SettingsRedirect }),
          },
          {
            path: 'profile',
            handle: handle('Profile'),
            lazy: () => import('@/pages/settings/profile-page'),
            HydrateFallback: PageSkeleton,
          },
          {
            path: 'users',
            handle: handle('Users'),
            lazy: () => import('@/pages/settings/users-page'),
            HydrateFallback: PageSkeleton,
          },
          {
            path: 'pricing',
            handle: handle('Pricing'),
            lazy: () => import('@/pages/settings/pricing-page'),
            HydrateFallback: PageSkeleton,
          },
          {
            path: 'secrets',
            handle: handle('Secrets'),
            lazy: () => import('@/pages/settings/secrets-page'),
            HydrateFallback: PageSkeleton,
          },
          {
            path: 'browser-sessions',
            handle: handle('Browser sessions'),
            lazy: () => import('@/pages/settings/sessions-page'),
            HydrateFallback: PageSkeleton,
          },
          {
            path: 'email',
            handle: handle('Email'),
            lazy: () => import('@/pages/settings/email-page'),
            HydrateFallback: PageSkeleton,
          },
          {
            path: 'network',
            handle: handle('Network'),
            lazy: () => import('@/pages/settings/network-page'),
            HydrateFallback: PageSkeleton,
          },
          {
            path: 'security',
            handle: handle('Security'),
            lazy: () => import('@/pages/settings/security-page'),
            HydrateFallback: PageSkeleton,
          },
          {
            path: 'api-tokens',
            handle: handle('API tokens'),
            lazy: () => import('@/pages/settings/api-tokens-page'),
            HydrateFallback: PageSkeleton,
          },
          {
            path: 'audit',
            handle: handle('Audit log'),
            lazy: () => import('@/pages/settings/audit-page'),
            HydrateFallback: PageSkeleton,
          },
          {
            path: 'appearance',
            handle: handle('Appearance'),
            lazy: () => import('@/pages/settings/appearance-page'),
            HydrateFallback: PageSkeleton,
          },
        ],
      },
      { path: '*', handle: handle('Not found'), element: <NotFoundPage /> },
    ],
  },
];

export const createAppRouter = () => createBrowserRouter(routes);
