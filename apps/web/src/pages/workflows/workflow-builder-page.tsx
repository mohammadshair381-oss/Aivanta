import type { WorkflowNodeType } from '@triggerx/shared';
import {
  ArrowDownIcon,
  BotIcon,
  CircleDotIcon,
  CircleStopIcon,
  GitBranchIcon,
  GlobeIcon,
  type LucideIcon,
  SendIcon,
  SquareFunctionIcon,
} from 'lucide-react';
import { Fragment } from 'react';
import { useParams } from 'react-router';
import { PageHeader } from '@/components/common/page-header';
import { ErrorState, PageSkeleton } from '@/components/common/states';
import { EnabledBadge } from '@/components/common/status-badge';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { useWorkflow } from '@/lib/api/hooks';
import { formatRelative } from '@/lib/format';

const NODE_ICONS: Partial<Record<WorkflowNodeType, LucideIcon>> = {
  start: CircleDotIcon,
  prompt: BotIcon,
  browser_task: GlobeIcon,
  condition: GitBranchIcon,
  switch: GitBranchIcon,
  notify: SendIcon,
  end: CircleStopIcon,
};

export function WorkflowBuilderPage() {
  const { workflowId = '' } = useParams();
  const { data: workflow, isPending, error, refetch } = useWorkflow(workflowId);

  if (error) {
    return (
      <>
        <PageHeader title="Workflow" />
        <ErrorState title="Could not load this workflow" error={error} onRetry={() => void refetch()} />
      </>
    );
  }
  if (isPending) return <PageSkeleton />;

  return (
    <>
      <PageHeader
        title={workflow.name}
        description={workflow.description}
        actions={
          <>
            <EnabledBadge enabled={workflow.enabled} />
            <Badge variant="outline">v{workflow.version}</Badge>
          </>
        }
      />
      <Card>
        <CardHeader>
          <CardTitle>Flow</CardTitle>
          <CardDescription>Updated {formatRelative(workflow.updatedAt)}</CardDescription>
        </CardHeader>
        <CardContent>
          <div
            role="region"
            aria-label="Workflow canvas"
            className="rounded-lg border bg-[radial-gradient(circle,var(--border)_1px,transparent_1px)] [background-size:16px_16px] p-6"
          >
            <ol className="mx-auto flex max-w-sm flex-col items-center" aria-label="Workflow steps">
              {workflow.nodes.map((node, index) => {
                const Icon = NODE_ICONS[node.type] ?? SquareFunctionIcon;
                const edge = workflow.edges.find((e) => e.from === node.id);
                return (
                  <Fragment key={node.id}>
                    <li className="flex w-full items-center gap-3 rounded-lg border bg-card px-4 py-3 shadow-xs">
                      <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted">
                        <Icon className="size-4" aria-hidden="true" />
                      </span>
                      <span className="min-w-0">
                        <span className="block truncate font-medium">{node.label}</span>
                        <span className="text-xs text-muted-foreground">{node.type.replace(/_/g, ' ')}</span>
                      </span>
                    </li>
                    {index < workflow.nodes.length - 1 ? (
                      <li
                        aria-hidden="true"
                        className="flex flex-col items-center py-1 text-muted-foreground"
                      >
                        <ArrowDownIcon className="size-4" />
                        {edge?.label ? <span className="text-xs">{edge.label}</span> : null}
                      </li>
                    ) : null}
                  </Fragment>
                );
              })}
            </ol>
          </div>
        </CardContent>
      </Card>
    </>
  );
}

export { WorkflowBuilderPage as Component };
