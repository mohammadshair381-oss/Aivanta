import { json } from '@codemirror/lang-json';
import {
  Decoration,
  type DecorationSet,
  EditorView,
  MatchDecorator,
  ViewPlugin,
  type ViewUpdate,
} from '@codemirror/view';
import CodeMirror from '@uiw/react-codemirror';
import { useTheme } from 'next-themes';
import { useMemo } from 'react';
import type { CodeEditorProps } from './code-editor';

// Prompt templates: highlight {{ … }} placeholders (escaped \{{ is left alone).
const placeholderMatcher = new MatchDecorator({
  regexp: /(?<!\\)\{\{[^}]*\}\}/g,
  decoration: Decoration.mark({ class: 'cm-template-placeholder' }),
});
const templateHighlighting = [
  ViewPlugin.fromClass(
    class {
      placeholders: DecorationSet;
      constructor(view: EditorView) {
        this.placeholders = placeholderMatcher.createDeco(view);
      }
      update(update: ViewUpdate) {
        this.placeholders = placeholderMatcher.updateDeco(update, this.placeholders);
      }
    },
    { decorations: (plugin) => plugin.placeholders },
  ),
  EditorView.baseTheme({
    '.cm-template-placeholder': {
      color: 'var(--primary)',
      backgroundColor: 'color-mix(in oklch, var(--primary) 12%, transparent)',
      borderRadius: '3px',
      fontWeight: '600',
    },
  }),
];

export default function CodeEditorImpl({
  value,
  onChange,
  language = 'text',
  readOnly,
  label,
  minHeight = '12rem',
}: CodeEditorProps) {
  const { resolvedTheme } = useTheme();
  const extensions = useMemo(
    () => [
      EditorView.lineWrapping,
      EditorView.contentAttributes.of({ 'aria-label': label }),
      ...(language === 'json' ? [json()] : []),
      ...(language === 'template' ? templateHighlighting : []),
    ],
    [label, language],
  );

  return (
    <div className="overflow-hidden rounded-lg border text-sm">
      <CodeMirror
        value={value}
        onChange={onChange}
        readOnly={readOnly}
        editable={!readOnly}
        theme={resolvedTheme === 'dark' ? 'dark' : 'light'}
        extensions={extensions}
        minHeight={minHeight}
        // Tab moves focus like everywhere else (no keyboard trap, WCAG 2.1.2); indent with spaces.
        indentWithTab={false}
        basicSetup={{ foldGutter: false, highlightActiveLine: !readOnly }}
      />
    </div>
  );
}
