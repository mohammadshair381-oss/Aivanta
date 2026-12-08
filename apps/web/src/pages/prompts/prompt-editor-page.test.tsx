import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderRoutes } from '@/test/render';
import { formFromSnapshot, promptFormSchema, snapshotFromForm } from './editor/prompt-form';
import { PromptEditorPage } from './prompt-editor-page';

const renderEditor = (path: string) =>
  renderRoutes(
    [
      { path: '/prompts/new', element: <PromptEditorPage /> },
      { path: '/prompts/:promptId', element: <PromptEditorPage /> },
      { path: '/prompts', element: <p>Prompt list</p> },
    ],
    path,
  );

/** CodeMirror's content element, by its accessible name. */
// The code editor is loaded on demand; its first load can be slow while the whole suite runs.
const editorBox = (name: string) => screen.findByRole('textbox', { name }, { timeout: 12_000 });

describe('prompt form model', () => {
  it('round-trips a snapshot and validates text fields', () => {
    const snapshot = {
      name: 'X',
      description: '',
      tags: ['a', 'b'],
      systemPrompt: '',
      template: '{{ v }}',
      variables: [
        {
          name: 'v',
          type: 'enum' as const,
          required: true,
          defaultValue: null,
          description: '',
          options: ['p'],
        },
      ],
      settings: {
        connectionId: 'c1',
        model: 'm',
        temperature: 0.5,
        maxTokens: 10,
        topP: null,
        outputFormat: 'json' as const,
        jsonSchema: { type: 'object' },
      },
    };
    expect(snapshotFromForm(formFromSnapshot(snapshot))).toEqual(snapshot);
    const invalid = promptFormSchema.safeParse({
      ...formFromSnapshot(snapshot),
      temperature: '3',
      jsonSchemaText: '[1]',
    });
    expect(invalid.error?.issues.map((i) => i.path[0])).toEqual(['temperature', 'jsonSchemaText']);
  });
});

describe('PromptEditorPage', () => {
  it('detects variables from the template as you type', async () => {
    const user = userEvent.setup();
    renderEditor('/prompts/new');
    const template = await editorBox('Prompt template');
    await user.click(template);
    await user.keyboard('{Control>}a{/Control}');
    // Pasted at once: typed character by character, a variable keeps the type inferred when it first
    // appeared (definitions the user may have edited are never replaced).
    await user.paste('Hello {{ customer.name }}, limit {{ max | default(5) }}');
    const list = await screen.findByRole('list', { name: 'Variable definitions' });
    await waitFor(() =>
      expect(
        within(list)
          .getAllByText(/^(customer|max)$/)
          .map((n) => n.textContent),
      ).toEqual(['customer', 'max']),
    );
    expect(within(list).getByRole('combobox', { name: 'Type of customer' }).textContent).toBe('json');
    expect(within(list).getByRole('combobox', { name: 'Type of max' }).textContent).toBe('number');
  });

  it('opens a saved prompt without unsaved changes when variables are stored in another order', async () => {
    // Regression: prm_1 stores [input, audience] while the template uses audience first.
    renderEditor('/prompts/prm_1');
    expect((await screen.findByRole('button', { name: 'Save version' })).hasAttribute('disabled')).toBe(true);
    await screen.findByRole('list', { name: 'Variable definitions' });
    expect(screen.queryByText('Unsaved changes')).toBeNull();
  });

  it('shows template syntax errors inline', async () => {
    const user = userEvent.setup();
    renderEditor('/prompts/new');
    await user.click(await editorBox('Prompt template'));
    await user.keyboard('{Control>}a{/Control}Hi {{{{ name | shout }}');
    expect(await screen.findByText(/Unknown filter "shout"/)).toBeTruthy();
  });

  it('saves a new version with a note and lists it in the history', async () => {
    const user = userEvent.setup();
    renderEditor('/prompts/prm_2');
    const details = (await screen.findByText('Details')).closest('[data-slot="card"]') as HTMLElement;
    const description = within(details).getByLabelText('Description');
    // The button appears once the member's role has loaded; nothing to save yet.
    expect((await screen.findByRole('button', { name: 'Save version' })).hasAttribute('disabled')).toBe(true);
    await user.type(description, ' (edited)');
    expect(await screen.findByText('Unsaved changes')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Save version' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Change note (optional)'), 'Clarified description');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/^Saved version \d+$/)).toBeTruthy();
    expect(screen.queryByText('Unsaved changes')).toBeNull();
    await user.click(screen.getByRole('tab', { name: /Versions/ }));
    expect(await screen.findByText('Clarified description')).toBeTruthy();
  });

  it('previews and runs the prompt in the playground', async () => {
    const user = userEvent.setup();
    renderEditor('/prompts/prm_1');
    await user.click(await screen.findByRole('tab', { name: 'Playground' }));
    await user.type(await screen.findByLabelText('input *'), 'Quarterly numbers');
    await user.click(screen.getByRole('button', { name: 'Preview' }));
    const rendered = await screen.findByLabelText('Rendered prompt');
    expect(rendered.textContent).toContain('Quarterly numbers');
    await user.click(screen.getByRole('button', { name: 'Run' }));
    const result = await screen.findByLabelText('Run result');
    expect(within(result).getByText('Tokens in / out')).toBeTruthy();
    expect(within(result).getByText('Cost (estimate)')).toBeTruthy();
    expect(await screen.findByRole('list', { name: 'Recent playground runs' })).toBeTruthy();
  });

  it('compares versions with a line diff', async () => {
    const user = userEvent.setup();
    renderEditor('/prompts/prm_4');
    await user.click(await screen.findByRole('tab', { name: /Versions/ }));
    const diff = await screen.findByLabelText(/Changes from version \d+ to version \d+/);
    expect(within(diff).getByText('Template')).toBeTruthy();
    expect(within(diff).getAllByText(/^Removed:/).length).toBeGreaterThan(0);
  });
});
