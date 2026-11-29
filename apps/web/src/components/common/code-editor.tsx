import { Suspense, lazy } from 'react';
import { Skeleton } from '@/components/ui/skeleton';

// CodeMirror is large, so it is loaded only on pages that show an editor.
const CodeMirrorEditor = lazy(() => import('./code-editor-impl'));

export interface CodeEditorProps {
  value: string;
  onChange?: (value: string) => void;
  language?: 'json' | 'text' | 'template';
  readOnly?: boolean;
  /** Accessible name for the editor. */
  label: string;
  minHeight?: string;
}

export function CodeEditor(props: CodeEditorProps) {
  return (
    <Suspense fallback={<Skeleton className="w-full" style={{ height: props.minHeight ?? '12rem' }} />}>
      <CodeMirrorEditor {...props} />
    </Suspense>
  );
}
