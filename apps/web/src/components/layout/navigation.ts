import {
  ActivityIcon,
  BellRingIcon,
  BotIcon,
  CpuIcon,
  GaugeIcon,
  GlobeIcon,
  HistoryIcon,
  type LucideIcon,
  MegaphoneIcon,
  PlugIcon,
  SettingsIcon,
  WorkflowIcon,
  ZapIcon,
} from 'lucide-react';

export interface NavItem {
  label: string;
  to: string;
  icon: LucideIcon;
}

export const NAV_GROUPS: { label: string; items: NavItem[] }[] = [
  {
    label: 'Overview',
    items: [
      { label: 'Dashboard', to: '/', icon: GaugeIcon },
      { label: 'Runs', to: '/runs', icon: HistoryIcon },
      { label: 'Monitoring', to: '/monitoring', icon: ActivityIcon },
      { label: 'Alerts', to: '/alerts', icon: BellRingIcon },
    ],
  },
  {
    label: 'Automation',
    items: [
      { label: 'Automations', to: '/automations', icon: MegaphoneIcon },
      { label: 'Triggers', to: '/triggers', icon: ZapIcon },
      { label: 'Prompts', to: '/prompts', icon: BotIcon },
      { label: 'Workflows', to: '/workflows', icon: WorkflowIcon },
      { label: 'Browser tasks', to: '/browser-tasks', icon: GlobeIcon },
      { label: 'Agent tasks', to: '/agent-tasks', icon: CpuIcon },
    ],
  },
  {
    label: 'Configuration',
    items: [
      { label: 'Providers', to: '/providers', icon: PlugIcon },
      { label: 'Settings', to: '/settings', icon: SettingsIcon },
    ],
  },
];
