// Connections of the selected step as form controls (P12-11): a keyboard and screen-reader way to
// build the graph that does the same as dragging between handles on the canvas.
import { XIcon } from 'lucide-react';
import { useId } from 'react';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { type WorkflowEdgeDto, type WorkflowNodeDto, canFail, edgeId, exitsOf } from './graph-model';

interface Props {
  node: WorkflowNodeDto;
  nodes: WorkflowNodeDto[];
  edges: WorkflowEdgeDto[];
  onChange: (edges: WorkflowEdgeDto[]) => void;
  readOnly: boolean;
}

/** Every exit of a step, including its error exit when it can fail. */
function exitsWithError(node: WorkflowNodeDto) {
  const exits = exitsOf(node).map((e) => ({ id: e.id, label: e.label }));
  return canFail(node.type) ? [...exits, { id: 'error', label: 'error' }] : exits;
}

const exitName = (label: string | null) => (label ? ` (${label})` : '');
const nameOf = (nodes: WorkflowNodeDto[], id: string) => nodes.find((n) => n.id === id)?.label || id;

function AddSelect({
  label,
  options,
  onPick,
  disabled,
}: {
  label: string;
  options: Array<{ value: string; text: string }>;
  onPick: (value: string) => void;
  disabled: boolean;
}) {
  if (!options.length) return null;
  return (
    <Select value="" onValueChange={onPick} disabled={disabled}>
      <SelectTrigger aria-label={label} className="h-8 w-full text-xs">
        <SelectValue placeholder={label} />
      </SelectTrigger>
      <SelectContent>
        {options.map((o) => (
          <SelectItem key={o.value} value={o.value}>
            {o.text}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function Connection({ text, onRemove, disabled }: { text: string; onRemove: () => void; disabled: boolean }) {
  return (
    <li className="flex items-center justify-between gap-2 rounded-md border px-2 py-1 text-xs">
      <span className="min-w-0 truncate">{text}</span>
      {disabled ? null : (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-6"
          aria-label={`Remove: ${text}`}
          onClick={onRemove}
        >
          <XIcon aria-hidden="true" />
        </Button>
      )}
    </li>
  );
}

export function NextSteps({ node, nodes, edges, onChange, readOnly }: Props) {
  const headingId = useId();
  const add = (source: string, handle: string, target: string) => {
    const id = edgeId(source, handle, target);
    if (edges.some((e) => e.id === id)) return;
    onChange([...edges, { id, source, target, handle }]);
  };
  const remove = (id: string) => onChange(edges.filter((e) => e.id !== id));

  const incoming = edges.filter((e) => e.target === node.id);
  const beforeOptions =
    node.type === 'start'
      ? []
      : nodes
          .filter((n) => n.id !== node.id && n.type !== 'end')
          .flatMap((n) =>
            exitsWithError(n)
              .filter((x) => !incoming.some((e) => e.source === n.id && e.handle === x.id))
              .map((x) => ({
                value: `${n.id}\u0000${x.id}`,
                text: `${n.label || n.id}${exitName(x.label)}`,
              })),
          );
  const targets = nodes.filter((n) => n.id !== node.id && n.type !== 'start');

  return (
    <section aria-labelledby={headingId} className="space-y-3 border-t pt-3">
      <h3 id={headingId} className="text-sm font-medium">
        Connections
      </h3>
      {node.type === 'start' ? null : (
        <div className="space-y-1.5">
          <p className="text-xs text-muted-foreground">Comes after</p>
          {incoming.length ? (
            <ul className="space-y-1">
              {incoming.map((e) => (
                <Connection
                  key={e.id}
                  text={`${nameOf(nodes, e.source)}${exitName(e.handle === 'next' || e.handle === 'branch' ? null : e.handle.replace(/^case:/, ''))}`}
                  onRemove={() => remove(e.id)}
                  disabled={readOnly}
                />
              ))}
            </ul>
          ) : (
            <p className="text-xs text-muted-foreground">Nothing yet: this step never runs.</p>
          )}
          <AddSelect
            label="Add a step before this one"
            options={beforeOptions}
            disabled={readOnly}
            onPick={(value) => {
              const [source, handle] = value.split('\u0000') as [string, string];
              add(source, handle, node.id);
            }}
          />
        </div>
      )}
      {exitsWithError(node).map((exit) => {
        const out = edges.filter((e) => e.source === node.id && e.handle === exit.id);
        const options = targets
          .filter((t) => !out.some((e) => e.target === t.id))
          .map((t) => ({ value: t.id, text: t.label || t.id }));
        return (
          <div key={exit.id} className="space-y-1.5">
            <p className="text-xs text-muted-foreground">Goes to{exitName(exit.label)}</p>
            {out.length ? (
              <ul className="space-y-1">
                {out.map((e) => (
                  <Connection
                    key={e.id}
                    text={nameOf(nodes, e.target)}
                    onRemove={() => remove(e.id)}
                    disabled={readOnly}
                  />
                ))}
              </ul>
            ) : null}
            <AddSelect
              label={`Add a next step${exitName(exit.label)}`}
              options={options}
              disabled={readOnly}
              onPick={(target) => add(node.id, exit.id, target)}
            />
          </div>
        );
      })}
    </section>
  );
}
