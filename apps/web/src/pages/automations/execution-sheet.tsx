// One execution of an automation: what was written, where it stands, its link, and the decisions
// a person can take (approve or reject; settle a post that could not be confirmed; tick off the
// groups it was shared in by hand).
import type { SocialPost } from '@aivanta/shared';
import { CopyIcon, ExternalLinkIcon, TriangleAlertIcon } from 'lucide-react';
import { type ReactNode, useId, useState } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/common/confirm-dialog';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Textarea } from '@/components/ui/textarea';
import { useApprovePost, useRejectPost, useResolvePost, useSharePost } from '@/lib/api/automation-hooks';
import { describeError } from '@/lib/api/client';
import { formatDateTime } from '@/lib/format';
import { PostStateBadge, formatInZone } from './automation-meta';

const fail = (error: unknown) => void toast.error(describeError(error));

async function copy(text: string, what: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(`${what} copied`);
  } catch {
    toast.error('Could not copy. Select the text and copy it yourself.');
  }
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-2">
      <h3 className="text-sm font-medium">{title}</h3>
      {children}
    </section>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0 space-y-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-sm break-words">{children}</dd>
    </div>
  );
}

/** Approve (after optional edits) or reject a post that is waiting. */
function Approval({ post }: { post: SocialPost }) {
  const id = useId();
  const approve = useApprovePost();
  const reject = useRejectPost();
  const [title, setTitle] = useState(post.content?.title ?? '');
  const [caption, setCaption] = useState(post.content?.caption ?? '');
  const [hashtags, setHashtags] = useState((post.content?.hashtags ?? []).join(' '));
  const busy = approve.isPending || reject.isPending;
  return (
    <Section title="Approve this post">
      <div className="space-y-3 rounded-lg border p-3">
        <div className="space-y-1">
          <Label htmlFor={`${id}-title`}>Title</Label>
          <Input id={`${id}-title`} value={title} onChange={(e) => setTitle(e.target.value)} />
        </div>
        <div className="space-y-1">
          <Label htmlFor={`${id}-caption`}>Caption</Label>
          <Textarea
            id={`${id}-caption`}
            rows={7}
            value={caption}
            onChange={(e) => setCaption(e.target.value)}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor={`${id}-tags`}>Hashtags</Label>
          <Input id={`${id}-tags`} value={hashtags} onChange={(e) => setHashtags(e.target.value)} />
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            disabled={busy || !caption.trim() || !title.trim()}
            onClick={() =>
              approve
                .mutateAsync({
                  id: post.id,
                  title: title.trim(),
                  caption: caption.trim(),
                  hashtags: hashtags.split(/\s+/).filter(Boolean),
                })
                .then(() => void toast.success('Approved. It is being published.'), fail)
            }
          >
            Approve and publish
          </Button>
          <ConfirmDialog
            trigger={
              <Button variant="outline" disabled={busy}>
                Reject
              </Button>
            }
            title="Reject this post?"
            description="It is not published. The automation keeps running and writes a new post at the next scheduled time."
            confirmLabel="Reject post"
            destructive
            onConfirm={() =>
              reject
                .mutateAsync({ id: post.id, reason: '' })
                .then(() => void toast.success('Post rejected'), fail)
            }
          />
        </div>
      </div>
    </Section>
  );
}

/** A post whose publication could not be confirmed: nothing more is sent until a person decides. */
function Verification({ post }: { post: SocialPost }) {
  const id = useId();
  const resolve = useResolvePost();
  const [url, setUrl] = useState('');
  const validUrl = /^https:\/\/\S+$/i.test(url.trim());
  return (
    <Section title="Check this post">
      <div className="space-y-3 rounded-lg border border-amber-500/40 bg-amber-500/5 p-3">
        <p className="text-sm">
          It is not certain whether this post reached the Page. To avoid posting it twice, nothing more was
          sent. Look at the Page, then choose:
        </p>
        <Button
          variant="outline"
          disabled={resolve.isPending}
          onClick={() =>
            resolve
              .mutateAsync({ id: post.id, outcome: 'check_again' })
              .then(() => void toast.success('Checking the Page again'), fail)
          }
        >
          Check the Page again
        </Button>
        <div className="space-y-1">
          <Label htmlFor={`${id}-url`}>It is on the Page: paste its link</Label>
          <div className="flex gap-2">
            <Input
              id={`${id}-url`}
              type="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://www.facebook.com/…"
            />
            <Button
              disabled={!validUrl || resolve.isPending}
              onClick={() =>
                resolve
                  .mutateAsync({ id: post.id, outcome: 'published', postUrl: url.trim() })
                  .then(() => void toast.success('Marked as published'), fail)
              }
            >
              Mark as published
            </Button>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <ConfirmDialog
            trigger={
              <Button variant="outline" disabled={resolve.isPending}>
                It is not there: publish it now
              </Button>
            }
            title="Publish this post now?"
            description="Only do this after checking the Page. If the post is already there, it will appear twice."
            confirmLabel="Publish now"
            onConfirm={() =>
              resolve
                .mutateAsync({ id: post.id, outcome: 'publish_again' })
                .then(() => void toast.success('Publishing'), fail)
            }
          />
          <Button
            variant="ghost"
            disabled={resolve.isPending}
            onClick={() =>
              resolve
                .mutateAsync({ id: post.id, outcome: 'not_published' })
                .then(() => void toast.success('Marked as not published'), fail)
            }
          >
            It is not there: leave it
          </Button>
        </div>
      </div>
    </Section>
  );
}

/** Groups are shared in by hand: the post's link, each group, and a tick once it is done. */
function GroupChecklist({ post, canEdit }: { post: SocialPost; canEdit: boolean }) {
  const share = useSharePost();
  const done = post.groups.filter((group) => group.sharedAt).length;
  return (
    <Section title={`Share in your groups (${done} of ${post.groups.length} done)`}>
      <p className="text-sm text-muted-foreground">
        Facebook does not allow automatic posting to groups. Copy the post’s link, open each group, share it
        there, then tick it off.
      </p>
      {post.postUrl ? (
        <Button variant="outline" size="sm" onClick={() => void copy(post.postUrl as string, 'Post link')}>
          <CopyIcon aria-hidden="true" />
          Copy post link
        </Button>
      ) : null}
      <ul className="divide-y rounded-lg border" aria-label="Groups to share in">
        {post.groups.map((group) => (
          <li key={group.url} className="flex flex-wrap items-center gap-3 p-3">
            <Checkbox
              id={`share-${post.id}-${group.url}`}
              checked={Boolean(group.sharedAt)}
              disabled={!canEdit || share.isPending}
              onCheckedChange={(checked) =>
                share.mutateAsync({ id: post.id, url: group.url, shared: checked === true }).catch(fail)
              }
            />
            <Label htmlFor={`share-${post.id}-${group.url}`} className="min-w-0 flex-1">
              <span className="block truncate">{group.name}</span>
              {group.sharedAt ? (
                <span className="block text-xs font-normal text-muted-foreground">
                  Shared {formatDateTime(group.sharedAt)}
                </span>
              ) : null}
            </Label>
            <Button variant="ghost" size="sm" asChild>
              <a href={group.url} target="_blank" rel="noreferrer">
                Open group
                <ExternalLinkIcon aria-hidden="true" />
              </a>
            </Button>
          </li>
        ))}
      </ul>
    </Section>
  );
}

export function ExecutionSheet({
  post,
  timezone,
  canEdit,
  onClose,
}: {
  post: SocialPost | null;
  timezone: string;
  canEdit: boolean;
  onClose: () => void;
}) {
  return (
    <Sheet open={post !== null} onOpenChange={(open) => (open ? undefined : onClose())}>
      <SheetContent className="w-full gap-0 overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-xl">
        {post ? (
          <>
            <SheetHeader>
              <SheetTitle className="pr-8">{post.content?.title || 'Post'}</SheetTitle>
              <SheetDescription className="flex flex-wrap items-center gap-2">
                <PostStateBadge state={post.state} />
                {post.scheduledFor
                  ? `Scheduled for ${formatInZone(post.scheduledFor, timezone)}`
                  : 'Started by hand'}
              </SheetDescription>
            </SheetHeader>
            <div className="space-y-6 px-4 pb-6">
              {post.error ? (
                <div
                  role="alert"
                  className="flex gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm"
                >
                  <TriangleAlertIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-destructive" />
                  <p>{post.error.message}</p>
                </div>
              ) : null}

              {post.state === 'awaiting_approval' && canEdit ? <Approval key={post.id} post={post} /> : null}
              {post.state === 'needs_verification' && canEdit ? (
                <Verification key={post.id} post={post} />
              ) : null}

              {post.postUrl ? (
                <Section title="Published post">
                  <div className="flex flex-wrap items-center gap-2">
                    <Button variant="outline" size="sm" asChild>
                      <a href={post.postUrl} target="_blank" rel="noreferrer">
                        Open on Facebook
                        <ExternalLinkIcon aria-hidden="true" />
                      </a>
                    </Button>
                    <span className="min-w-0 font-mono text-xs break-all text-muted-foreground">
                      {post.postUrl}
                    </span>
                  </div>
                </Section>
              ) : null}

              {post.state === 'published' && post.groups.length > 0 ? (
                <GroupChecklist post={post} canEdit={canEdit} />
              ) : null}

              {post.content && post.state !== 'awaiting_approval' ? (
                <Section title="Text">
                  <p className="rounded-lg border bg-muted/30 p-3 text-sm whitespace-pre-wrap">
                    {post.content.message}
                  </p>
                </Section>
              ) : null}
              {post.design?.imageUrl ? (
                <Section title="Image">
                  <a
                    href={post.design.imageUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="font-mono text-xs break-all underline underline-offset-4"
                  >
                    {post.design.imageUrl}
                  </a>
                </Section>
              ) : null}

              <Section title="Details">
                <dl className="grid grid-cols-2 gap-4">
                  <Fact label="Scheduled for">{formatInZone(post.scheduledFor, timezone)}</Fact>
                  <Fact label="Started">{formatInZone(post.startedAt, timezone)}</Fact>
                  <Fact label="Published">{formatInZone(post.publishedAt, timezone)}</Fact>
                  <Fact label="Approval">
                    {!post.approval.required
                      ? 'Not needed'
                      : post.approval.decision === 'approved'
                        ? 'Approved'
                        : post.approval.decision === 'rejected'
                          ? 'Rejected'
                          : 'Waiting'}
                  </Fact>
                  <Fact label="Execution ID">
                    <span className="font-mono text-xs">{post.id}</span>
                  </Fact>
                  <Fact label="Run">
                    <Link to={`/runs/${post.runId}`} className="underline underline-offset-4">
                      Logs and attempts
                    </Link>
                  </Fact>
                </dl>
                <div className="space-y-0.5">
                  <p className="text-xs text-muted-foreground">Content source used</p>
                  <p className="text-sm whitespace-pre-wrap">{post.contentSource}</p>
                </div>
              </Section>

              <Section title="What happened">
                <ol className="space-y-2 border-l pl-4">
                  {post.history.map((entry, index) => (
                    <li key={`${entry.at}-${index}`} className="text-sm">
                      <span className="block">{entry.message}</span>
                      <time dateTime={entry.at} className="text-xs text-muted-foreground">
                        {formatInZone(entry.at, timezone)}
                      </time>
                    </li>
                  ))}
                </ol>
              </Section>
            </div>
          </>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}
