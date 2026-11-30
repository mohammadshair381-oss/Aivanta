import { NavLink, Outlet } from 'react-router';
import { PageHeader } from '@/components/common/page-header';
import { cn } from '@/lib/utils';

const SECTIONS = [
  { to: 'profile', label: 'Profile' },
  { to: 'users', label: 'Users' },
  { to: 'pricing', label: 'Pricing' },
  { to: 'secrets', label: 'Secrets' },
  { to: 'browser-sessions', label: 'Browser sessions' },
  { to: 'network', label: 'Network' },
  { to: 'email', label: 'Email' },
  { to: 'security', label: 'Security' },
  { to: 'api-tokens', label: 'API tokens' },
  { to: 'audit', label: 'Audit log' },
  { to: 'appearance', label: 'Appearance' },
];

export function SettingsLayout() {
  return (
    <>
      <PageHeader
        title="Settings"
        description="Your account, workspace members, pricing, secrets and preferences."
      />
      <nav aria-label="Settings sections" className="-mx-1 flex gap-1 overflow-x-auto border-b px-1">
        {SECTIONS.map((section) => (
          <NavLink
            key={section.to}
            to={section.to}
            className={({ isActive }) =>
              cn(
                '-mb-px border-b-2 px-3 py-2 text-sm whitespace-nowrap transition-colors',
                isActive
                  ? 'border-primary font-medium text-foreground'
                  : 'border-transparent text-muted-foreground hover:text-foreground',
              )
            }
          >
            {section.label}
          </NavLink>
        ))}
      </nav>
      <Outlet />
    </>
  );
}

export { SettingsLayout as Component };
