import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import CodeEditorImpl from './code-editor-impl';

describe('CodeEditor keyboard access (P12-11)', () => {
  it('lets Tab move focus out instead of trapping it to indent (WCAG 2.1.2)', async () => {
    const user = userEvent.setup();
    render(
      <>
        <CodeEditorImpl
          value="Hello {{ name }}"
          onChange={() => undefined}
          label="Template"
          language="template"
        />
        <button type="button">After the editor</button>
      </>,
    );
    const content = screen.getByRole('textbox', { name: 'Template' });
    content.focus();
    expect(document.activeElement).toBe(content);
    await user.tab();
    expect(screen.getByRole('button', { name: 'After the editor' })).toBe(document.activeElement);
    expect(content.textContent).toBe('Hello {{ name }}');
  });
});
