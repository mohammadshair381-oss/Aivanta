// The workflow builder (P10-04, P10-08): palette, canvas, settings panel and toolbar, with undo/redo,
// copy/paste, auto-layout, keyboard shortcuts, problems shown on the canvas while editing, and an
// unsaved-changes guard.
import type { GraphIssueDto, WorkflowDetail, WorkflowNodeType } from '@triggerx/shared';
import {
  ClipboardPasteIcon,
  CopyIcon,
  LayoutGridIcon,
  Redo2Icon,
  SaveIcon,
  Trash2Icon,
  TriangleAlertIcon,
  Undo2Icon,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';
import { UnsavedChangesGuard } from '@/components/common/unsaved-changes-guard';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { ApiRequestError, describeError } from '@/lib/api/client';
import { useCreateWorkflow, useSaveWorkflow, validateWorkflow } from '@/lib/api/workflow-hooks';
import {
  NODE_INFO,
  PALETTE,
  autoLayout,
  historyOf,
  newNode,
  pasteNodes,
  record,
  redo,
  undo,
} from './graph-model';
import { NextSteps } from './next-steps';
import { NodePanel } from './node-panel';
import { type Graph, WorkflowCanvas } from './workflow-canvas';
import { NODE_ICONS } from './workflow-node';

export interface Draft {
  name: string;
  description: string;
  tags: string[];
  timeoutSeconds: number;
  variables: WorkflowDetail['variables'];
  graph: Graph;
}

const issuesByNode = (issues: GraphIssueDto[]) => {
  const map = new Map<string, string[]>();
  for (const issue of issues)
    if (issue.nodeId) map.set(issue.nodeId, [...(map.get(issue.nodeId) ?? []), issue.message]);
  return map;
};

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));

export function WorkflowEditor({
  workflow,
  initial,
  readOnly,
}: {
  workflow: WorkflowDetail | null;
  initial: Draft;
  readOnly: boolean;
}) {
  const navigate = useNavigate();
  const create = useCreateWorkflow();
  const save = useSaveWorkflow();
  const [history, setHistory] = useState(() => historyOf(initial.graph));
  const [settings, setSettings] = useState(() => ({
    name: initial.name,
    description: initial.description,
    tags: initial.tags.join(', '),
    timeoutSeconds: String(initial.timeoutSeconds),
    note: '',
  }));
  const [variables, setVariables] = useState(initial.variables);
  const [saved, setSaved] = useState(() => JSON.stringify({ graph: initial.graph, name: initial.name }));
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [issues, setIssues] = useState<GraphIssueDto[]>([]);
  const [busy, setBusy] = useState(false);
  const clipboard = useRef<Graph | null>(null);
  const graph = history.present;

  const dirty =
    !readOnly &&
    (JSON.stringify({ graph, name: settings.name }) !== saved ||
      settings.description !== initial.description ||
      settings.tags !== initial.tags.join(', ') ||
      settings.timeoutSeconds !== String(initial.timeoutSeconds) ||
      JSON.stringify(variables) !== JSON.stringify(initial.variables));

  const change = (next: Graph, recordIt = true) =>
    setHistory((h) => (recordIt ? record(h, next) : { ...h, present: next }));

  // Problems on the canvas while editing (P10-04), checked by the same rules as saving.
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      validateWorkflow(graph, controller.signal).then(
        (result) => setIssues(result.issues),
        () => undefined,
      );
    }, 500);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [graph]);
  const nodeIssues = useMemo(() => issuesByNode(issues), [issues]);

  const selectedNodes = graph.nodes.filter((n) => selected.has(n.id));
  const single = selectedNodes.length === 1 ? selectedNodes[0] : undefined;

  function addNode(type: WorkflowNodeType) {
    const lowest = Math.max(0, ...graph.nodes.map((n) => n.position.y));
    const node = newNode(
      type,
      graph.nodes.map((n) => n.id),
      { x: 0, y: lowest + 130 },
    );
    change({ ...graph, nodes: [...graph.nodes, node] });
    setSelected(new Set([node.id]));
  }

  function removeSelected() {
    const ids = new Set(selectedNodes.filter((n) => n.type !== 'start').map((n) => n.id));
    if (!ids.size) return;
    change({
      nodes: graph.nodes.filter((n) => !ids.has(n.id)),
      edges: graph.edges.filter((e) => !ids.has(e.source) && !ids.has(e.target)),
    });
    setSelected(new Set());
  }

  function copy() {
    if (!selectedNodes.length) return;
    clipboard.current = {
      nodes: selectedNodes,
      edges: graph.edges.filter((e) => selected.has(e.source) && selected.has(e.target)),
    };
    toast.success(`Copied ${selectedNodes.length} step${selectedNodes.length === 1 ? '' : 's'}`);
  }

  function paste() {
    if (!clipboard.current) return;
    const pasted = pasteNodes(
      clipboard.current,
      graph.nodes.map((n) => n.id),
    );
    change({ nodes: [...graph.nodes, ...pasted.nodes], edges: [...graph.edges, ...pasted.edges] });
    setSelected(new Set(pasted.nodes.map((n) => n.id)));
  }

  async function submit() {
    if (readOnly || busy) return;
    setBusy(true);
    const body = {
      name: settings.name.trim(),
      description: settings.description.trim(),
      tags: settings.tags
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean),
      nodes: graph.nodes,
      edges: graph.edges,
      variables,
      timeoutSeconds: Number(settings.timeoutSeconds) || 900,
      baseVersion: workflow?.latestVersion ?? 0,
      note: settings.note.trim(),
    };
    try {
      const result = workflow
        ? await save.mutateAsync({ id: workflow.id, body })
        : await create.mutateAsync(body);
      setSaved(JSON.stringify({ graph, name: settings.name }));
      setSettings((s) => ({ ...s, note: '' }));
      toast.success(workflow ? `Saved version ${result.latestVersion}` : `Created "${result.name}"`);
      if (!workflow) void navigate(`/workflows/${result.id}`, { replace: true });
    } catch (err) {
      if (err instanceof ApiRequestError && Array.isArray(err.details)) {
        const details = err.details as Array<{ path: string; message: string }>;
        setIssues(
          details
            .filter((d) => d.path.startsWith('graph'))
            .map((d) => ({ nodeId: d.path.split('.')[1] ?? null, message: d.message })),
        );
        toast.error(
          details.length === 1
            ? (details[0]?.message ?? err.message)
            : `${details.length} problems to fix before saving`,
        );
      } else toast.error(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  // Keyboard shortcuts (P10-08), except while typing in a field.
  const onKeyDown = (event: React.KeyboardEvent) => {
    const mod = event.ctrlKey || event.metaKey;
    if (!mod) return;
    const key = event.key.toLowerCase();
    if (key === 's') {
      event.preventDefault();
      void submit();
      return;
    }
    if (readOnly || isTyping(event.target)) return;
    if (key === 'z' && !event.shiftKey) setHistory(undo);
    else if (key === 'y' || (key === 'z' && event.shiftKey)) setHistory(redo);
    else if (key === 'c') copy();
    else if (key === 'v') paste();
    else return;
    event.preventDefault();
  };

  const general = issues.filter((i) => !i.nodeId);
  return (
    <div className="space-y-4" onKeyDown={onKeyDown}>
      <UnsavedChangesGuard when={dirty && !busy} />
      <div className="grid gap-4 xl:grid-cols-[11rem_minmax(0,1fr)_20rem]">
        {!readOnly ? (
          <Card className="xl:self-start">
            <CardHeader>
              <CardTitle className="text-sm">Add a step</CardTitle>
            </CardHeader>
            <CardContent>
              <ul aria-label="Step types" className="grid grid-cols-2 gap-1 sm:grid-cols-4 xl:grid-cols-1">
                {PALETTE.map((type) => {
                  const Icon = NODE_ICONS[type];
                  return (
                    <li key={type}>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="w-full justify-start"
                        title={NODE_INFO[type].hint}
                        onClick={() => addNode(type)}
                      >
                        <Icon aria-hidden="true" />
                        {NODE_INFO[type].label}
                      </Button>
                    </li>
                  );
                })}
              </ul>
            </CardContent>
          </Card>
        ) : null}
        <div className="min-w-0 space-y-2">
          {!readOnly ? (
            <div role="toolbar" aria-label="Canvas" className="flex flex-wrap items-center gap-1">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={!history.past.length}
                onClick={() => setHistory(undo)}
                title="Ctrl+Z"
              >
                <Undo2Icon aria-hidden="true" />
                Undo
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={!history.future.length}
                onClick={() => setHistory(redo)}
                title="Ctrl+Shift+Z"
              >
                <Redo2Icon aria-hidden="true" />
                Redo
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => change({ ...graph, nodes: autoLayout(graph.nodes, graph.edges) })}
              >
                <LayoutGridIcon aria-hidden="true" />
                Tidy up
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={!selectedNodes.length}
                onClick={copy}
                title="Ctrl+C"
              >
                <CopyIcon aria-hidden="true" />
                Copy
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={paste} title="Ctrl+V">
                <ClipboardPasteIcon aria-hidden="true" />
                Paste
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={!selectedNodes.some((n) => n.type !== 'start')}
                onClick={removeSelected}
                title="Delete"
              >
                <Trash2Icon aria-hidden="true" />
                Delete
              </Button>
              <span className="ml-auto text-xs text-muted-foreground" aria-live="polite">
                {issues.length
                  ? `${issues.length} problem${issues.length === 1 ? '' : 's'} to fix`
                  : 'No problems found'}
              </span>
            </div>
          ) : null}
          <WorkflowCanvas
            label="Workflow canvas"
            graph={graph}
            selected={selected}
            onSelect={setSelected}
            onChange={readOnly ? undefined : change}
            issues={nodeIssues}
          />
          {general.length ? (
            <ul aria-label="Problems" className="space-y-1 text-sm text-destructive">
              {general.map((issue) => (
                <li key={issue.message} className="flex items-start gap-1.5">
                  <TriangleAlertIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                  {issue.message}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
        <Card
          className="xl:self-start"
          role="region"
          aria-label={single ? 'Step settings' : 'Workflow settings'}
        >
          <CardHeader>
            <CardTitle className="text-sm">{single ? 'Step' : 'Workflow'}</CardTitle>
          </CardHeader>
          <CardContent>
            {single ? (
              <div className="space-y-4">
                <NodePanel
                  key={single.id}
                  node={single}
                  readOnly={readOnly}
                  onChange={(node) =>
                    change({ ...graph, nodes: graph.nodes.map((n) => (n.id === node.id ? node : n)) })
                  }
                />
                <NextSteps
                  node={single}
                  nodes={graph.nodes}
                  edges={graph.edges}
                  readOnly={readOnly}
                  onChange={(edges) => change({ ...graph, edges })}
                />
              </div>
            ) : (
              <div className="space-y-5">
                <WorkflowSettings settings={settings} onChange={setSettings} readOnly={readOnly} />
                <InputsEditor value={variables} onChange={setVariables} readOnly={readOnly} />
              </div>
            )}
          </CardContent>
        </Card>
      </div>
      {!readOnly ? (
        <div className="flex flex-wrap items-end gap-3">
          <div className="w-full max-w-sm space-y-1">
            <Label htmlFor="workflow-note">What changed (optional)</Label>
            <Input
              id="workflow-note"
              value={settings.note}
              onChange={(e) => setSettings((s) => ({ ...s, note: e.target.value }))}
            />
          </div>
          <Button
            type="button"
            disabled={busy || (workflow !== null && !dirty)}
            onClick={() => void submit()}
          >
            <SaveIcon aria-hidden="true" />
            {workflow ? 'Save version' : 'Create workflow'}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function WorkflowSettings({
  settings,
  onChange,
  readOnly,
}: {
  settings: { name: string; description: string; tags: string; timeoutSeconds: string; note: string };
  onChange: (update: (s: typeof settings) => typeof settings) => void;
  readOnly: boolean;
}) {
  const set =
    (key: keyof typeof settings) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      onChange((s) => ({ ...s, [key]: e.target.value }));
  return (
    <fieldset disabled={readOnly} className="space-y-3">
      <div className="space-y-1">
        <Label htmlFor="workflow-name">Name</Label>
        <Input id="workflow-name" value={settings.name} onChange={set('name')} />
      </div>
      <div className="space-y-1">
        <Label htmlFor="workflow-description">Description</Label>
        <Textarea
          id="workflow-description"
          rows={2}
          value={settings.description}
          onChange={set('description')}
        />
      </div>
      <div className="space-y-1">
        <Label htmlFor="workflow-tags">Tags</Label>
        <Input id="workflow-tags" value={settings.tags} onChange={set('tags')} />
        <p className="text-xs text-muted-foreground">Comma-separated.</p>
      </div>
      <div className="space-y-1">
        <Label htmlFor="workflow-timeout">Time limit (s)</Label>
        <Input
          id="workflow-timeout"
          type="number"
          value={settings.timeoutSeconds}
          onChange={set('timeoutSeconds')}
        />
        <p className="text-xs text-muted-foreground">
          Running time of the whole workflow; time spent in delays does not count.
        </p>
      </div>
      <p className="text-xs text-muted-foreground">Select a step on the canvas to change its settings.</p>
    </fieldset>
  );
}

const VARIABLE_TYPES = ['string', 'number', 'boolean', 'json'] as const;

/** What the workflow takes as input (triggers map their data to these; P10-11). */
function InputsEditor({
  value,
  onChange,
  readOnly,
}: {
  value: Draft['variables'];
  onChange: (value: Draft['variables']) => void;
  readOnly: boolean;
}) {
  const update = (i: number, patch: Partial<Draft['variables'][number]>) =>
    onChange(value.map((v, j) => (j === i ? { ...v, ...patch } : v)));
  return (
    <fieldset disabled={readOnly} className="space-y-2 border-t pt-4">
      <legend className="text-sm font-medium">Inputs</legend>
      <p className="text-xs text-muted-foreground">
        Named values a trigger passes in, used as {'{{ input.name }}'}. A test run can send any JSON.
      </p>
      {value.map((v, i) => (
        <div key={i} className="flex items-center gap-1.5">
          <Input
            aria-label={`Input ${i + 1} name`}
            value={v.name}
            className="font-mono text-xs"
            onChange={(e) => update(i, { name: e.target.value })}
          />
          <select
            aria-label={`Input ${i + 1} type`}
            value={v.type}
            onChange={(e) => update(i, { type: e.target.value as (typeof VARIABLE_TYPES)[number] })}
            className="h-9 rounded-md border bg-transparent px-2 text-xs"
          >
            {VARIABLE_TYPES.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={`Remove input ${i + 1}`}
            onClick={() => onChange(value.filter((_, j) => j !== i))}
          >
            <Trash2Icon aria-hidden="true" />
          </Button>
        </div>
      ))}
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() =>
          onChange([
            ...value,
            {
              name: `input${value.length + 1}`,
              type: 'string',
              required: false,
              defaultValue: null,
              description: '',
              options: [],
            },
          ])
        }
      >
        Add input
      </Button>
    </fieldset>
  );
}
