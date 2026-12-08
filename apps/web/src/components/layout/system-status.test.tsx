import { apiRoutes } from '@aivanta/shared';
import { screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { SidebarProvider } from '@/components/ui/sidebar';
import { renderWithProviders } from '@/test/render';
import { apiUrl, server } from '@/test/server';
import { SystemStatus } from './system-status';

const ready = (overrides: Record<string, string> = {}, isReady = true) =>
  http.get(apiUrl('/ready'), () =>
    HttpResponse.json(
      {
        service: 'api',
        ready: isReady,
        checks: { database: 'up', migrations: 'current', indexes: 'in_sync', ...overrides },
        timestamp: new Date().toISOString(),
      },
      { status: isReady ? 200 : 503 },
    ),
  );
const scheduler = (healthy: boolean) =>
  http.get(apiUrl(apiRoutes.schedulerStatus), () =>
    HttpResponse.json({
      healthy,
      leaderId: healthy ? 'w1' : null,
      lastTickAt: null,
      lagMs: null,
      runsCreated: 0,
      misfires: 0,
    }),
  );
const show = () =>
  renderWithProviders(
    <SidebarProvider>
      <SystemStatus />
    </SidebarProvider>,
  );

describe('SystemStatus', () => {
  it('says all systems are operational only when the API is ready and a worker runs the scheduler', async () => {
    server.use(ready(), scheduler(true));
    show();
    expect(await screen.findByText('All systems operational')).toBeTruthy();
  });

  it('names pending database setup instead of claiming all is well', async () => {
    server.use(ready({ migrations: 'pending', indexes: 'out_of_sync' }, false), scheduler(true));
    show();
    expect(await screen.findByText('Database setup needed')).toBeTruthy();
  });

  it('reports a missing worker, an unreachable database and an unreachable API', async () => {
    server.use(ready(), scheduler(false));
    const first = show();
    expect(await screen.findByText('Worker offline: schedules are not running')).toBeTruthy();
    first.unmount();

    server.use(ready({ database: 'down', migrations: 'unknown', indexes: 'unknown' }, false));
    const second = show();
    expect(await screen.findByText('Database unreachable')).toBeTruthy();
    second.unmount();

    server.use(http.get(apiUrl('/ready'), () => HttpResponse.error()));
    show();
    expect(await screen.findByText('API unreachable')).toBeTruthy();
  });
});
