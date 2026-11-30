// The in-app notification center (P11-04): alert and recovery notices for the workspace.
import type { Notification } from '@triggerx/shared';
import { BellIcon, CheckCheckIcon } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { ScrollArea } from '@/components/ui/scroll-area';
import { useMarkNotificationsRead, useNotifications } from '@/lib/api/monitoring-hooks';
import { formatRelative } from '@/lib/format';
import { cn } from '@/lib/utils';

const KIND_DOT: Record<Notification['kind'], string> = {
  firing: 'bg-red-500',
  resolved: 'bg-emerald-500',
  test: 'bg-sky-500',
};

export function NotificationBell() {
  const [open, setOpen] = useState(false);
  const { data } = useNotifications();
  const markRead = useMarkNotificationsRead();
  const unread = data?.unread ?? 0;
  const items = data?.items ?? [];

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="relative"
          aria-label={unread ? `Notifications, ${unread} unread` : 'Notifications'}
        >
          <BellIcon aria-hidden="true" />
          {unread ? (
            <span className="absolute top-1 right-1 flex min-w-4 items-center justify-center rounded-full bg-red-600 px-1 text-[10px] leading-4 font-semibold text-white">
              {unread > 9 ? '9+' : unread}
            </span>
          ) : null}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[min(22rem,calc(100vw-2rem))] p-0">
        <div className="flex items-center justify-between gap-2 border-b px-3 py-2">
          <h2 className="text-sm font-medium">Notifications</h2>
          <Button
            variant="ghost"
            size="sm"
            disabled={!unread || markRead.isPending}
            onClick={() => markRead.mutate('all')}
          >
            <CheckCheckIcon aria-hidden="true" />
            Mark all read
          </Button>
        </div>
        {items.length === 0 ? (
          <p className="px-3 py-8 text-center text-sm text-muted-foreground">
            Nothing yet. Alerts you set up show up here.
          </p>
        ) : (
          <ScrollArea className="max-h-80">
            <ul className="divide-y">
              {items.map((n) => (
                <li key={n.id}>
                  <button
                    type="button"
                    className={cn(
                      'flex w-full gap-3 px-3 py-2.5 text-left hover:bg-muted/60 focus-visible:bg-muted/60 focus-visible:outline-none',
                      !n.read && 'bg-muted/30',
                    )}
                    onClick={() => !n.read && markRead.mutate([n.id])}
                  >
                    <span
                      className={cn('mt-1.5 size-2 shrink-0 rounded-full', KIND_DOT[n.kind])}
                      aria-hidden="true"
                    />
                    <span className="min-w-0 space-y-0.5">
                      <span className={cn('block text-sm', !n.read && 'font-medium')}>{n.title}</span>
                      <span className="block text-xs break-words text-muted-foreground">{n.message}</span>
                      <span className="block text-xs text-muted-foreground">
                        {formatRelative(n.createdAt)}
                        {n.read ? '' : ' · unread'}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </ScrollArea>
        )}
        <div className="border-t px-3 py-2 text-right">
          <Link
            to="/alerts"
            className="text-sm underline-offset-4 hover:underline"
            onClick={() => setOpen(false)}
          >
            Manage alerts
          </Link>
        </div>
      </PopoverContent>
    </Popover>
  );
}
