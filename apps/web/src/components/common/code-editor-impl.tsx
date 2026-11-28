import { json } from '@codemirror/lang-json';
import { EditorView } from '@codemirror/view';
import CodeMirror from '@uiw/react-codemirror';
import { useTheme } from 'next-themes';
import { useMemo } from 'react';
import type { CodeEditorProps } from './code-editor';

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
        basicSetup={{ foldGutter: false, highlightActiveLine: !readOnly }}
      />
    </div>
  );
}
