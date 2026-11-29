// Starter templates (P10-10). They open in the builder unsaved: the prompt and browser task nodes
// need the user's own targets before the workflow passes validation.
import type { WorkflowExport, WorkflowTemplate } from '@triggerx/shared';

type Node = WorkflowExport['nodes'][number];

const node = (
  id: string,
  type: Node['type'],
  label: string,
  x: number,
  y: number,
  config: Record<string, unknown> = {},
): Node => ({
  id,
  type,
  label,
  config,
  retries: 0,
  timeoutSeconds: null,
  continueOnError: false,
  position: { x, y },
});
const edge = (source: string, target: string, handle = 'next') => ({
  id: `${source}-${target}-${handle}`,
  source,
  target,
  handle,
});

const base = (name: string, description: string): Omit<WorkflowExport, 'nodes' | 'edges'> => ({
  kind: 'triggerx.workflow',
  schemaVersion: 1,
  name,
  description,
  tags: ['template'],
  variables: [],
  timeoutSeconds: 900,
});

export const WORKFLOW_TEMPLATES: WorkflowTemplate[] = [
  {
    id: 'scrape-summarise-post',
    name: 'Scrape, summarise, post',
    description:
      'A browser task reads a page, a prompt summarises it, and the summary is POSTed to a webhook.',
    workflow: {
      ...base('Scrape, summarise, post', 'Browser task → AI summary → webhook.'),
      nodes: [
        node('start', 'start', 'Start', 0, 0),
        node('scrape', 'browser_task', 'Read the page', 0, 120, { targetId: '', input: {} }),
        node('summarise', 'prompt', 'Summarise', 0, 240, {
          targetId: '',
          input: { text: '{{ steps.scrape.output }}' },
        }),
        node('post', 'notify', 'Post the summary', 0, 360, {
          channel: 'webhook',
          url: 'https://hooks.example.com/summary',
          body: '{{ steps.summarise.output }}',
        }),
        node('done', 'end', 'Done', 0, 480, { output: '{{ steps.summarise.output }}' }),
      ],
      edges: [
        edge('start', 'scrape'),
        edge('scrape', 'summarise'),
        edge('summarise', 'post'),
        edge('post', 'done'),
      ],
    },
  },
  {
    id: 'classify-and-route',
    name: 'Classify and route',
    description: 'A webhook payload is classified by AI; urgent items notify a channel, the rest are logged.',
    workflow: {
      ...base('Classify and route', 'Webhook → AI classify → branch → notify.'),
      nodes: [
        node('start', 'start', 'Incoming item', 0, 0),
        node('classify', 'prompt', 'Classify', 0, 120, {
          targetId: '',
          input: { text: '{{ input.payload }}' },
        }),
        node('urgent', 'condition', 'Urgent?', 0, 240, {
          left: '{{ steps.classify.output.urgency }}',
          operator: 'equals',
          right: 'high',
        }),
        node('page', 'notify', 'Alert the team', -180, 360, {
          channel: 'webhook',
          url: 'https://hooks.example.com/urgent',
          body: '{"item": {{ steps.classify.output | json }}}',
        }),
        node('note', 'set_variable', 'Mark as routine', 180, 360, { name: 'route', value: 'routine' }),
        node('done', 'end', 'Done', 0, 480, { output: '{{ steps.classify.output }}' }),
      ],
      edges: [
        edge('start', 'classify'),
        edge('classify', 'urgent'),
        edge('urgent', 'page', 'true'),
        edge('urgent', 'note', 'false'),
        edge('page', 'done'),
        edge('note', 'done'),
      ],
    },
  },
  {
    id: 'enrich-each',
    name: 'Enrich each item',
    description: 'For each item of a list, a prompt adds details and the result is POSTed to an API.',
    workflow: {
      ...base('Enrich each item', 'List → for each → AI enrich → HTTP POST.'),
      nodes: [
        node('start', 'start', 'List of items', 0, 0),
        node('each', 'for_each', 'For each item', 0, 120, { items: '{{ input.items }}', max: 50 }),
        node('enrich', 'prompt', 'Enrich', 0, 240, { targetId: '', input: { text: '{{ item }}' } }),
        node('save', 'http', 'Save the item', 0, 360, {
          method: 'POST',
          url: 'https://api.example.com/items',
          headers: [],
          body: '{{ steps.enrich.output }}',
          timeoutSeconds: 30,
        }),
        node('done', 'end', 'Done', 260, 120, { output: '{{ steps.each.output }}' }),
      ],
      edges: [
        edge('start', 'each'),
        edge('each', 'enrich', 'body'),
        edge('enrich', 'save'),
        edge('each', 'done', 'done'),
      ],
    },
  },
];
