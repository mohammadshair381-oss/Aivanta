// A node on the canvas: type, name, problems (P10-04), live run status (P10-09), and its exits.
import type { WorkflowNodeType } from '@triggerx/shared';
import { Handle, type NodeProps, Position } from '@xyflow/react';
import {
  ArrowLeftRightIcon,
  BotIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDotIcon,
  CircleMinusIcon,
  CircleStopIcon,
  CircleXIcon,
  GitBranchIcon,
  GitForkIcon,
  GitMergeIcon,
  GlobeIcon,
  LoaderCircleIcon,
  type LucideIcon,
  RepeatIcon,
  RotateCcwIcon,
  SendIcon,
  SplitIcon,
  SquareFunctionIcon,
  TimerIcon,
  VariableIcon,
} from 'lucide-react';
import { memo } from 'react';
import { formatDuration } from '@/lib/format';
import { cn } from '@/lib/utils';
import { type FlowNode, NODE_INFO, canFail, exitsOf } from './graph-model';

export const NODE_ICONS: Record<WorkflowNodeType, LucideIcon> = {
  start: CircleDotIcon,
  prompt: BotIcon,
  browser_task: GlobeIcon,
  http: ArrowLeftRightIcon,
  transform: SquareFunctionIcon,
  condition: GitBranchIcon,
  switch: SplitIcon,
  for_each: RepeatIcon,
  parallel: GitForkIcon,
  join: GitMergeIcon,
  delay: TimerIcon,
  set_variable: VariableIcon,
  notify: SendIcon,
  end: CircleStopIcon,
};

const STATUS = {
  running: {
    icon: LoaderCircleIcon,
    ring: 'ring-sky-500',
    text: 'text-sky-700 dark:text-sky-400',
    label: 'Running',
  },
  waiting: {
    icon: TimerIcon,
    ring: 'ring-amber-500',
    text: 'text-amber-700 dark:text-amber-400',
    label: 'Waiting',
  },
  succeeded: {
    icon: CircleCheckIcon,
    ring: 'ring-emerald-500',
    text: 'text-emerald-700 dark:text-emerald-400',
    label: 'Succeeded',
  },
  failed: { icon: CircleXIcon, ring: 'ring-destructive', text: 'text-destructive', label: 'Failed' },
  skipped: { icon: CircleMinusIcon, ring: 'ring-border', text: 'text-muted-foreground', label: 'Skipped' },
} as const;

function WorkflowNodeView({ data, selected }: NodeProps<FlowNode>) {
  const { node, issues, overlay } = data;
  const Icon = NODE_ICONS[node.type];
  const exits = exitsOf(node);
  const status = overlay ? STATUS[overlay.status] : null;
  const StatusIcon = status?.icon;
  return (
    <div
      className={cn(
        'w-52 rounded-lg border bg-card text-card-foreground shadow-xs transition-shadow',
        selected && 'ring-2 ring-primary',
        !selected && issues.length > 0 && 'ring-2 ring-destructive/70',
        !selected && !issues.length && status && `ring-2 ${status.ring}`,
        overlay?.status === 'skipped' && 'opacity-60',
      )}
      data-node-id={node.id}
    >
      {node.type !== 'start' ? (
        <Handle type="target" position={Position.Top} className="!size-2.5 !bg-muted-foreground" />
      ) : null}
      <div className="flex items-start gap-2 px-3 py-2">
        <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">{node.label || NODE_INFO[node.type].label}</p>
          <p className="truncate text-xs text-muted-foreground">
            {NODE_INFO[node.type].label} · <span className="font-mono">{node.id}</span>
          </p>
        </div>
        {NODE_INFO[node.type].sideEffect ? (
          <RotateCcwIcon
            aria-label="May run again after a crash"
            className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
          >
            <title>Leaves TriggerX; it can run more than once after a crash or retry</title>
          </RotateCcwIcon>
        ) : null}
      </div>
      {issues.length || status ? (
        <div className="flex items-center gap-2 border-t px-3 py-1.5 text-xs">
          {issues.length ? (
            <span className="flex min-w-0 items-center gap-1 text-destructive" title={issues.join('\n')}>
              <CircleAlertIcon aria-hidden="true" className="size-3.5 shrink-0" />
              <span className="truncate">{issues[0]}</span>
              {issues.length > 1 ? <span className="shrink-0">+{issues.length - 1}</span> : null}
            </span>
          ) : status && StatusIcon && overlay ? (
            <span className={cn('flex items-center gap-1', status.text)}>
              <StatusIcon
                aria-hidden="true"
                className={cn('size-3.5', overlay.status === 'running' && 'animate-spin')}
              />
              {status.label}
              {overlay.runs > 1 ? ` ×${overlay.runs}` : ''}
              {overlay.durationMs !== null ? (
                <span className="text-muted-foreground tabular-nums">
                  · {formatDuration(overlay.durationMs)}
                </span>
              ) : null}
            </span>
          ) : null}
        </div>
      ) : null}
      {exits.length > 1 || exits.some((e) => e.label) ? (
        <div className="flex justify-around border-t px-2 pt-1 pb-2 text-[11px] text-muted-foreground">
          {exits.map((exit) => (
            <span key={exit.id} className="truncate">
              {exit.label}
            </span>
          ))}
        </div>
      ) : null}
      {exits.map((exit, i) => (
        <Handle
          key={exit.id}
          id={exit.id}
          type="source"
          position={Position.Bottom}
          style={{ left: `${((i + 1) / (exits.length + 1)) * 100}%` }}
          className="!size-2.5 !bg-primary"
          data-exit={exit.id}
          title={exit.label ? `“${exit.label}” exit` : 'Exit'}
        />
      ))}
      {canFail(node.type) ? (
        <Handle
          id="error"
          type="source"
          position={Position.Right}
          className="!size-2.5 !bg-destructive"
          data-exit="error"
          title="On error"
        />
      ) : null}
    </div>
  );
}

export const WorkflowNode = memo(WorkflowNodeView);
