// Browser runs (P9-10, P9-11): what each step did, and the screenshots it took.
import type { Artifact, RunStep } from '@triggerx/shared';
import { CircleCheckIcon, CircleMinusIcon, CircleXIcon, FileCodeIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { config } from '@/config';
import { STEP_LABELS } from '../browser-tasks/editor/task-form';
import { artifactUrl } from '@/lib/api/browser-hooks';
import { formatDuration } from '@/lib/format';
import { cn } from '@/lib/utils';

const ICON = { succeeded: CircleCheckIcon, failed: CircleXIcon, skipped: CircleMinusIcon } as const;
const TONE = {
  succeeded: 'text-emerald-600',
  failed: 'text-destructive',
  skipped: 'text-muted-foreground',
} as const;

export function RunSteps({ steps }: { steps: RunStep[] }) {
  const latest = Math.max(0, ...steps.map((s) => s.attempt));
  const shown = steps.filter((s) => s.attempt === latest);
  if (shown.length === 0) return <p className="text-sm text-muted-foreground">No steps recorded yet.</p>;
  return (
    <ol aria-label="Steps" className="space-y-2">
      {shown.map((step) => {
        const Icon = ICON[step.status];
        return (
          <li
            key={`${step.attempt}-${step.index}`}
            className={cn(
              'rounded-lg border p-3 text-sm',
              step.status === 'failed' && 'border-destructive/40 bg-destructive/5',
            )}
          >
            <div className="flex flex-wrap items-center gap-2">
              <Icon aria-hidden="true" className={cn('size-4 shrink-0', TONE[step.status])} />
              <span className="tabular-nums text-muted-foreground">{step.index}</span>
              <span className="font-medium">
                {step.label ||
                  STEP_LABELS[step.type as keyof typeof STEP_LABELS] ||
                  step.type.replace(/_/g, ' ')}
              </span>
              <span className="sr-only">{step.status}</span>
              <span className="ml-auto text-xs text-muted-foreground tabular-nums">
                {formatDuration(step.durationMs)}
              </span>
            </div>
            {step.detail ? (
              <p className="mt-1 font-mono text-xs break-all text-muted-foreground">{step.detail}</p>
            ) : null}
            {step.error ? (
              <p className="mt-1 text-xs text-destructive">
                {step.selector ? <span className="font-mono">{step.selector}: </span> : null}
                {step.error}
              </p>
            ) : null}
            {step.screenshotId ? (
              <ArtifactImage
                id={step.screenshotId}
                alt={`Screenshot of step ${step.index}`}
                className="max-h-48 rounded border"
                linkClassName="mt-2 block w-fit"
              />
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}

export function ArtifactGallery({ artifacts }: { artifacts: Artifact[] }) {
  const shots = artifacts.filter((a) => a.kind === 'screenshot');
  const others = artifacts.filter((a) => a.kind !== 'screenshot');
  if (artifacts.length === 0)
    return <p className="text-sm text-muted-foreground">This run saved no files.</p>;
  return (
    <div className="space-y-4">
      <ul aria-label="Screenshots" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {shots.map((a) => (
          <li key={a.id} className="space-y-1">
            <ArtifactImage
              id={a.id}
              alt={a.name}
              className="aspect-video w-full rounded border object-cover object-top"
              linkClassName="block"
            />
            <p className="truncate text-xs text-muted-foreground">{a.name}</p>
          </li>
        ))}
      </ul>
      {others.length ? (
        <ul aria-label="Other files" className="space-y-1 text-sm">
          {others.map((a) => (
            <li key={a.id}>
              <a
                href={artifactUrl(a.id)}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 underline underline-offset-4"
              >
                <FileCodeIcon aria-hidden="true" className="size-4" />
                {a.name}
              </a>{' '}
              <span className="text-xs text-muted-foreground">{Math.ceil(a.sizeBytes / 1024)} KB</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/**
 * A run screenshot, linked to the full-size file. The API serves it to the signed-in user (cookie);
 * in mock mode, where only fetch() is mocked, it is fetched and shown from a blob URL.
 */
function ArtifactImage({
  id,
  alt,
  className,
  linkClassName,
}: {
  id: string;
  alt: string;
  className: string;
  linkClassName: string;
}) {
  const url = artifactUrl(id);
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  useEffect(() => {
    if (config.VITE_API_MODE !== 'mock') return;
    let revoked = false;
    let objectUrl: string | null = null;
    void fetch(url)
      .then((res) => res.blob())
      .then((blob) => {
        if (revoked) return;
        objectUrl = URL.createObjectURL(blob);
        setBlobUrl(objectUrl);
      })
      .catch(() => undefined);
    return () => {
      revoked = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [url]);
  const src = config.VITE_API_MODE === 'mock' ? blobUrl : url;
  return (
    <a href={src ?? url} target="_blank" rel="noreferrer" className={linkClassName}>
      {src ? (
        <img src={src} alt={alt} loading="lazy" className={className} />
      ) : (
        <span role="img" aria-label={alt} className={`${className} block bg-muted`} />
      )}
    </a>
  );
}
