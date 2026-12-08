// Writing a social post with an AI model: the instructions sent to the model, and turning its
// answer into a title, caption and hashtags. Pure functions; the worker makes the provider call.

export interface PostBrief {
  /** What every post is about. */
  source: string;
  category: string;
  language: string;
  tone: string;
  audience: string;
  instructions: string;
  hashtagCount: number;
}

export interface PostText {
  title: string;
  caption: string;
  hashtags: string[];
}

export interface GeneratedPost extends PostText {
  /** The text that is published. */
  message: string;
}

const MAX_TITLE = 200;
const MAX_CAPTION = 5_000;
const EXCERPT = 240;

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

/**
 * The system and user messages for one post. Earlier posts are listed so the model writes
 * something different; `repeated` adds a firmer reminder after an answer that copied one.
 */
export function buildPostPrompt(
  brief: PostBrief,
  options: { occurrence: string; previous: PostText[]; repeated?: boolean },
): { system: string; user: string } {
  const rules = [
    `Write in ${brief.language}.`,
    brief.tone ? `Tone: ${brief.tone}.` : '',
    brief.audience ? `Audience: ${brief.audience}.` : '',
    brief.category ? `Category: ${brief.category}.` : '',
    'Write a short title (at most 100 characters) and a caption, which is the body of the post.',
    brief.hashtagCount > 0
      ? `Add exactly ${brief.hashtagCount} relevant hashtag${brief.hashtagCount === 1 ? '' : 's'}.`
      : 'Do not add hashtags.',
    'The post must be new: use a different angle, opening line and wording from every earlier post listed below.',
    'Use only facts from the content source. Do not invent prices, dates, offers, names or statistics.',
    brief.instructions,
  ].filter(Boolean);
  const earlier = options.previous.length
    ? options.previous
        .map((post, index) => {
          const caption = oneLine(post.caption);
          const excerpt = caption.length > EXCERPT ? `${caption.slice(0, EXCERPT)}…` : caption;
          return `${index + 1}. ${oneLine(post.title)} — ${excerpt}`;
        })
        .join('\n')
    : '(none yet)';
  const system = [
    'You write posts for a Facebook Page. Write one new post from the content source below.',
    '',
    'Rules:',
    ...rules.map((rule) => `- ${rule}`),
    '',
    'Answer with one JSON object and nothing else:',
    '{"title": "…", "caption": "…", "hashtags": ["#…"]}',
    '',
    'Content source:',
    '"""',
    brief.source,
    '"""',
    '',
    'Earlier posts (do not repeat them):',
    earlier,
  ].join('\n');
  const user =
    `Write the post for ${options.occurrence}.` +
    (options.repeated ? ' Your last answer repeated an earlier post; write a clearly different one.' : '');
  return { system, user };
}

/** "#Hash tag!" → "#Hashtag"; null when nothing usable is left. */
function normalizeHashtag(raw: string): string | null {
  const word = raw.replace(/[^\p{L}\p{N}_]/gu, '');
  return word ? `#${word}`.slice(0, 100) : null;
}

function uniqueHashtags(raw: string[], limit: number): string[] {
  if (limit <= 0) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of raw) {
    const tag = normalizeHashtag(item);
    if (!tag || seen.has(tag.toLowerCase())) continue;
    seen.add(tag.toLowerCase());
    result.push(tag);
    if (result.length >= limit) break;
  }
  return result;
}

/** The published text: title, caption and hashtags, without saying the title twice. */
export function composePostMessage(post: PostText): string {
  const title = post.title.trim();
  const caption = post.caption.trim();
  const titleRepeated = title && caption.toLowerCase().startsWith(title.toLowerCase());
  return [titleRepeated ? '' : title, caption, post.hashtags.join(' ')].filter(Boolean).join('\n\n');
}

function jsonObjectIn(text: string): unknown {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

/**
 * Read a model's answer. The JSON object asked for is preferred; an answer in plain text is still
 * used (first line as the title, `#words` as the hashtags) so models that ignore the format work.
 * Throws when the answer has no post text.
 */
export function parseGeneratedPost(answer: string, hashtagCount: number): GeneratedPost {
  const text = answer.trim();
  const parsed = jsonObjectIn(text);
  let title = '';
  let caption: string;
  let tags: string[];
  if (parsed && typeof parsed === 'object' && typeof (parsed as { caption?: unknown }).caption === 'string') {
    const object = parsed as { title?: unknown; caption: string; hashtags?: unknown };
    title = typeof object.title === 'string' ? object.title : '';
    caption = object.caption;
    tags = Array.isArray(object.hashtags)
      ? object.hashtags.filter((tag): tag is string => typeof tag === 'string')
      : typeof object.hashtags === 'string'
        ? object.hashtags.split(/[\s,]+/)
        : [];
  } else {
    tags = text.match(/#[\p{L}\p{N}_]+/gu) ?? [];
    // Lines made only of hashtags belong to the hashtags, not to the caption.
    const lines = text.split(/\r?\n/).filter((line) => !/^\s*(#[\p{L}\p{N}_]+\s*)+$/u.test(line));
    const first = lines.findIndex((line) => line.trim());
    const rest = lines
      .slice(first + 1)
      .join('\n')
      .trim();
    // A first line followed by more text is the title; a one-line answer is all caption.
    if (first >= 0 && rest) {
      title = (lines[first] ?? '').replace(/^[#*\s]+|[*\s]+$/g, '').slice(0, 100);
      caption = rest;
    } else caption = lines.join('\n');
  }
  caption = caption.trim().slice(0, MAX_CAPTION);
  if (!caption) throw new Error('The AI answer had no post text');
  const post: PostText = {
    title: oneLine(title).slice(0, MAX_TITLE),
    caption,
    hashtags: uniqueHashtags(tags, Math.max(0, hashtagCount)),
  };
  return { ...post, message: composePostMessage(post) };
}

/** Text compared without case, punctuation or spacing. */
export const normalizePostText = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/** True when a post says the same as an earlier one (same caption, or same title and opening). */
export function repeatsEarlierPost(post: PostText, previous: PostText[]): boolean {
  const caption = normalizePostText(post.caption);
  const title = normalizePostText(post.title);
  const opening = caption.slice(0, 80);
  return previous.some((earlier) => {
    const earlierCaption = normalizePostText(earlier.caption);
    if (earlierCaption === caption) return true;
    const earlierOpening = earlierCaption.slice(0, 80);
    return (
      Boolean(title) &&
      normalizePostText(earlier.title) === title &&
      (earlierOpening.startsWith(opening) || opening.startsWith(earlierOpening))
    );
  });
}
