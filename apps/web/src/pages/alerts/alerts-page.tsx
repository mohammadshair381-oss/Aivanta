// Alerts (P11-03, P11-04): rules the worker evaluates every minute, and the channels their notices
// go to. Everyone can see rules and their state; admins create and change them and the channels.
import type { AlertRule, Channel } from '@triggerx/shared';
import { BellRingIcon, PencilIcon, PlusIcon, SendIcon, Trash2Icon } from 'lucide-react';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { PageHeader } from '@/components/common/page-header';
import { EmptyState, ErrorState, TableSkeleton } from '@/components/common/states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { describeError } from '@/lib/api/client';
import { useTriggers } from '@/lib/api/hooks';
import {
  useAlertRules,
  useChannels,
  useDeleteAlertRule,
  useDeleteChannel,
  useTestChannel,
} from '@/lib/api/monitoring-hooks';
import { formatRelative } from '@/lib/format';
import { usePermissions } from '@/lib/permissions';
import { cn } from '@/lib/utils';
import { ALERT_TYPE_INFO, CHANNEL_TYPE_LABELS, channelTarget, describeCondition } from './alert-meta';
import { ChannelDialog } from './channel-dialog';
import { RuleDialog } from './rule-dialog';

function StateBadge({ rule }: { rule: AlertRule }) {
  if (!rule.enabled) return <Badge variant="outline">Off</Badge>;
  return (
    <Badge
      className={cn(
        rule.state === 'firing'
          ? 'bg-red-500/15 text-red-800 dark:text-red-300'
          : 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300',
      )}
      variant="secondary"
    >
      {rule.state === 'firing' ? 'Firing' : 'OK'}
    </Badge>
  );
}

function RulesTab() {
  const { isAdmin } = usePermissions();
  const rules = useAlertRules();
  const triggers = useTriggers();
  const remove = useDeleteAlertRule();
  const [editing, setEditing] = useState<AlertRule | null | 'new'>(null);
  const triggerName = (id: string) => triggers.data?.items.find((t) => t.id === id)?.name;

  if (rules.error) return <ErrorState error={rules.error} onRetry={() => void rules.refetch()} />;
  if (rules.isPending) return <TableSkeleton rows={4} columns={3} />;
  const items = [...rules.data.items].sort(
    (a, b) => Number(b.state === 'firing' && b.enabled) - Number(a.state === 'firing' && a.enabled),
  );

  return (
    <div className="space-y-4">
      {isAdmin ? (
        <div className="flex justify-end">
          <Button onClick={() => setEditing('new')}>
            <PlusIcon aria-hidden="true" />
            New alert
          </Button>
        </div>
      ) : null}
      {items.length === 0 ? (
        <EmptyState
          icon={BellRingIcon}
          title="No alerts yet"
          description={
            isAdmin
              ? 'Create an alert to hear about failures, backlogs or spend.'
              : 'An admin can set up alerts.'
          }
        />
      ) : (
        <ul className="space-y-3">
          {items.map((rule) => (
            <li key={rule.id}>
              <Card className={cn(rule.enabled && rule.state === 'firing' && 'border-red-500/50')}>
                <CardContent className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="font-medium">{rule.name}</h3>
                      <StateBadge rule={rule} />
                    </div>
                    <p className="text-sm">
                      <span className="text-muted-foreground">
                        {ALERT_TYPE_INFO[rule.params.type].label}:{' '}
                      </span>
                      {describeCondition(rule.params, triggerName)}
                    </p>
                    {rule.lastValue ? (
                      <p className="text-sm text-muted-foreground">
                        Last check: {rule.lastValue}
                        {rule.lastEvaluatedAt ? ` (${formatRelative(rule.lastEvaluatedAt)})` : ''}
                      </p>
                    ) : null}
                    {rule.state === 'firing' && rule.firedAt ? (
                      <p className="text-sm text-destructive">Firing since {formatRelative(rule.firedAt)}</p>
                    ) : null}
                  </div>
                  {isAdmin ? (
                    <div className="flex shrink-0 gap-1">
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`Edit ${rule.name}`}
                        onClick={() => setEditing(rule)}
                      >
                        <PencilIcon aria-hidden="true" />
                      </Button>
                      <ConfirmDialog
                        trigger={
                          <Button variant="ghost" size="icon" aria-label={`Delete ${rule.name}`}>
                            <Trash2Icon aria-hidden="true" />
                          </Button>
                        }
                        title={`Delete "${rule.name}"?`}
                        description="The alert stops being checked. Past notifications stay."
                        confirmLabel="Delete alert"
                        destructive
                        onConfirm={() =>
                          remove.mutateAsync(rule.id).then(
                            () => void toast.success(`Deleted "${rule.name}"`),
                            (err: unknown) => void toast.error(describeError(err)),
                          )
                        }
                      />
                    </div>
                  ) : null}
                </CardContent>
              </Card>
            </li>
          ))}
        </ul>
      )}
      {editing ? (
        <RuleDialog
          key={editing === 'new' ? 'new' : editing.id}
          rule={editing === 'new' ? null : editing}
          open
          onOpenChange={(open) => !open && setEditing(null)}
        />
      ) : null}
    </div>
  );
}

function ChannelsTab() {
  const channels = useChannels();
  const remove = useDeleteChannel();
  const test = useTestChannel();
  const [editing, setEditing] = useState<Channel | null | 'new'>(null);

  if (channels.error) return <ErrorState error={channels.error} onRetry={() => void channels.refetch()} />;
  if (channels.isPending) return <TableSkeleton rows={3} columns={3} />;

  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <Button onClick={() => setEditing('new')}>
          <PlusIcon aria-hidden="true" />
          Add channel
        </Button>
      </div>
      {channels.data.items.length === 0 ? (
        <EmptyState
          icon={SendIcon}
          title="No channels"
          description="Add Slack, Discord, a webhook or email to reach people outside TriggerX."
        />
      ) : (
        <ul className="space-y-3">
          {channels.data.items.map((channel) => (
            <li key={channel.id}>
              <Card>
                <CardContent className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="font-medium">{channel.name}</h3>
                      <Badge variant="outline">{CHANNEL_TYPE_LABELS[channel.config.type]}</Badge>
                      {!channel.enabled ? <Badge variant="outline">Off</Badge> : null}
                    </div>
                    <p className="truncate text-sm text-muted-foreground">{channelTarget(channel)}</p>
                    {channel.lastTest ? (
                      <p
                        className={cn(
                          'text-sm',
                          channel.lastTest.ok ? 'text-muted-foreground' : 'text-destructive',
                        )}
                      >
                        Test {formatRelative(channel.lastTest.at)}:{' '}
                        {channel.lastTest.ok ? 'delivered' : channel.lastTest.error}
                      </p>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 flex-wrap gap-1">
                    <ConfirmDialog
                      trigger={
                        <Button variant="outline" size="sm">
                          <SendIcon aria-hidden="true" />
                          Send test
                        </Button>
                      }
                      title={`Send a test to "${channel.name}"?`}
                      description={
                        channel.config.type === 'in_app'
                          ? 'A test notice appears under the bell.'
                          : `A real message goes to ${channelTarget(channel)}. The result shows here in a few seconds.`
                      }
                      confirmLabel="Send test"
                      onConfirm={() =>
                        test.mutateAsync(channel.id).then(
                          () =>
                            void toast.success(
                              channel.config.type === 'in_app' ? 'Test notice sent' : 'Test queued',
                            ),
                          (err: unknown) => void toast.error(describeError(err)),
                        )
                      }
                    />
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={`Edit ${channel.name}`}
                      onClick={() => setEditing(channel)}
                    >
                      <PencilIcon aria-hidden="true" />
                    </Button>
                    <ConfirmDialog
                      trigger={
                        <Button variant="ghost" size="icon" aria-label={`Delete ${channel.name}`}>
                          <Trash2Icon aria-hidden="true" />
                        </Button>
                      }
                      title={`Delete "${channel.name}"?`}
                      description="Alerts that used it stop sending there."
                      confirmLabel="Delete channel"
                      destructive
                      onConfirm={() =>
                        remove.mutateAsync(channel.id).then(
                          () => void toast.success(`Deleted "${channel.name}"`),
                          (err: unknown) => void toast.error(describeError(err)),
                        )
                      }
                    />
                  </div>
                </CardContent>
              </Card>
            </li>
          ))}
        </ul>
      )}
      {editing ? (
        <ChannelDialog
          key={editing === 'new' ? 'new' : editing.id}
          channel={editing === 'new' ? null : editing}
          open
          onOpenChange={(open) => !open && setEditing(null)}
        />
      ) : null}
    </div>
  );
}

export function AlertsPage() {
  const { isAdmin } = usePermissions();
  const [params, setParams] = useSearchParams();
  const tab = isAdmin && params.get('tab') === 'channels' ? 'channels' : 'rules';
  return (
    <>
      <PageHeader title="Alerts" description="Get told when runs fail, workers stop or spend climbs." />
      <Tabs
        value={tab}
        onValueChange={(value) => setParams(value === 'rules' ? {} : { tab: value }, { replace: true })}
      >
        <TabsList>
          <TabsTrigger value="rules">Rules</TabsTrigger>
          {isAdmin ? <TabsTrigger value="channels">Channels</TabsTrigger> : null}
        </TabsList>
        <TabsContent value="rules" className="mt-4">
          <RulesTab />
        </TabsContent>
        {isAdmin ? (
          <TabsContent value="channels" className="mt-4">
            <ChannelsTab />
          </TabsContent>
        ) : null}
      </Tabs>
    </>
  );
}

export { AlertsPage as Component };
