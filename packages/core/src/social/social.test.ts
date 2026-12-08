import { describe, expect, it, vi } from 'vitest';
import {
  buildPostPrompt,
  composePostMessage,
  parseGeneratedPost,
  repeatsEarlierPost,
  type PostBrief,
} from './content';
import { type FacebookPageAuth, createFacebookPageClient } from './facebook';

const BRIEF: PostBrief = {
  source: 'Handmade leather wallets, made to order in Lahore.',
  category: 'Products',
  language: 'English',
  tone: 'friendly',
  audience: 'young professionals',
  instructions: 'Always end with a question.',
  hashtagCount: 3,
};

describe('writing a post', () => {
  it('sends the saved content source, the rules and the earlier posts to the model', () => {
    const prompt = buildPostPrompt(BRIEF, {
      occurrence: 'Monday, 7 December 2026 at 09:00 (Asia/Karachi)',
      previous: [
        { title: 'Why leather lasts', caption: 'Good leather ages with you.\nIt gets better.', hashtags: [] },
      ],
    });
    expect(prompt.system).toContain('Handmade leather wallets, made to order in Lahore.');
    expect(prompt.system).toContain('Write in English.');
    expect(prompt.system).toContain('Tone: friendly.');
    expect(prompt.system).toContain('Audience: young professionals.');
    expect(prompt.system).toContain('Add exactly 3 relevant hashtags.');
    expect(prompt.system).toContain('Always end with a question.');
    expect(prompt.system).toContain('1. Why leather lasts — Good leather ages with you. It gets better.');
    expect(prompt.user).toBe('Write the post for Monday, 7 December 2026 at 09:00 (Asia/Karachi).');
  });

  it('asks for no hashtags, notes the first post and insists after a repeat', () => {
    const prompt = buildPostPrompt(
      { ...BRIEF, hashtagCount: 0, tone: '', audience: '', category: '', instructions: '' },
      { occurrence: 'today', previous: [], repeated: true },
    );
    expect(prompt.system).toContain('Do not add hashtags.');
    expect(prompt.system).not.toContain('Tone:');
    expect(prompt.system).toContain('(none yet)');
    expect(prompt.user).toContain('write a clearly different one');
  });

  it('reads the JSON answer, cleans hashtags and builds the published text', () => {
    const post = parseGeneratedPost(
      '```json\n{"title": "Made to order", "caption": "Each wallet is cut by hand.\\nWhich colour would you pick?", "hashtags": ["leather", "#Hand made!", "#leather", "#Lahore", "#extra"]}\n```',
      3,
    );
    expect(post).toEqual({
      title: 'Made to order',
      caption: 'Each wallet is cut by hand.\nWhich colour would you pick?',
      hashtags: ['#leather', '#Handmade', '#Lahore'],
      message:
        'Made to order\n\nEach wallet is cut by hand.\nWhich colour would you pick?\n\n#leather #Handmade #Lahore',
    });
  });

  it('still uses an answer in plain text', () => {
    const post = parseGeneratedPost(
      '**New season, new colours**\nOur tan wallet is back.\n\n#wallets #tan',
      5,
    );
    expect(post.title).toBe('New season, new colours');
    expect(post.caption).toBe('Our tan wallet is back.');
    expect(post.hashtags).toEqual(['#wallets', '#tan']);
    expect(post.message).toBe('New season, new colours\n\nOur tan wallet is back.\n\n#wallets #tan');
    // A one-line answer is all caption (as with the Mock provider's echo).
    expect(parseGeneratedPost('Just one line #solo', 5)).toMatchObject({
      title: '',
      caption: 'Just one line #solo',
      hashtags: ['#solo'],
    });
  });

  it('drops hashtags when none are wanted and rejects an empty answer', () => {
    expect(parseGeneratedPost('{"title":"T","caption":"Body","hashtags":["#a"]}', 0).hashtags).toEqual([]);
    expect(() => parseGeneratedPost('   ', 3)).toThrow(/no post text/);
    expect(() => parseGeneratedPost('{"title":"T","caption":"  "}', 3)).toThrow(/no post text/);
  });

  it('does not say the title twice when the caption starts with it', () => {
    expect(composePostMessage({ title: 'Hello', caption: 'Hello world', hashtags: ['#a'] })).toBe(
      'Hello world\n\n#a',
    );
    expect(composePostMessage({ title: '', caption: 'Body', hashtags: [] })).toBe('Body');
  });

  it('recognises a repeated post whatever its case, spacing or punctuation', () => {
    const earlier = [{ title: 'Made to order', caption: 'Each wallet is cut by hand!', hashtags: [] }];
    expect(
      repeatsEarlierPost({ title: 'Other', caption: 'each  wallet is cut by hand', hashtags: [] }, earlier),
    ).toBe(true);
    expect(
      repeatsEarlierPost(
        { title: 'Made to order', caption: 'Each wallet is cut by hand, and more.', hashtags: [] },
        earlier,
      ),
    ).toBe(true);
    expect(
      repeatsEarlierPost({ title: 'Made to order', caption: 'A different story.', hashtags: [] }, earlier),
    ).toBe(false);
    expect(repeatsEarlierPost({ title: 'New', caption: 'Fresh words.', hashtags: [] }, [])).toBe(false);
  });
});

const AUTH: FacebookPageAuth = {
  pageId: '1234567890',
  accessToken: 'EAAB-secret-page-token-000',
  graphApiVersion: null,
};
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function clientWith(respond: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) =>
    respond(String(url), init ?? {}),
  );
  return { client: createFacebookPageClient({ fetch: fetchMock as typeof fetch }), fetchMock };
}

describe('Facebook Page client', () => {
  it('publishes a text post with the token in a header, never in the URL', async () => {
    const { client, fetchMock } = clientWith(() => json(200, { id: '1234567890_111' }));
    const result = await client.publishPost(AUTH, { message: 'Hello & welcome', imageUrl: null });
    expect(result).toEqual({ kind: 'ok', value: { postId: '1234567890_111' } });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://graph.facebook.com/1234567890/feed');
    expect(url).not.toContain(AUTH.accessToken);
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>).authorization).toBe(`Bearer ${AUTH.accessToken}`);
    expect(init.body).toBe('message=Hello+%26+welcome');
  });

  it('publishes a photo post and uses the feed story ID; a pinned API version goes in the path', async () => {
    const { client, fetchMock } = clientWith(() => json(200, { id: '999', post_id: '1234567890_222' }));
    const result = await client.publishPost(
      { ...AUTH, graphApiVersion: 'v24.0' },
      { message: 'Caption', imageUrl: 'https://cdn.example.com/a.png' },
    );
    expect(result).toEqual({ kind: 'ok', value: { postId: '1234567890_222' } });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://graph.facebook.com/v24.0/1234567890/photos');
    expect(init.body).toBe('url=https%3A%2F%2Fcdn.example.com%2Fa.png&caption=Caption');
  });

  it('reports a refusal as "rejected", marks token problems and rate limits, and hides the token', async () => {
    const expired = clientWith(() =>
      json(400, { error: { message: `Error validating access token ${AUTH.accessToken}`, code: 190 } }),
    );
    expect(await expired.client.publishPost(AUTH, { message: 'x', imageUrl: null })).toEqual({
      kind: 'rejected',
      status: 400,
      code: 190,
      message: 'Error validating access token [token]',
      retryable: false,
      auth: true,
    });
    const limited = clientWith(() => json(400, { error: { message: 'Too many calls', code: 32 } }));
    expect(await limited.client.publishPost(AUTH, { message: 'x', imageUrl: null })).toMatchObject({
      kind: 'rejected',
      retryable: true,
      auth: false,
    });
    const duplicate = clientWith(() =>
      json(400, { error: { message: 'Duplicate status message', code: 506 } }),
    );
    expect(await duplicate.client.publishPost(AUTH, { message: 'x', imageUrl: null })).toMatchObject({
      kind: 'rejected',
      code: 506,
      retryable: false,
    });
  });

  it('reports server errors, transient errors and answers without an ID as "unknown"', async () => {
    for (const respond of [
      () => json(500, { error: { message: 'Something went wrong', code: 1 } }),
      () => json(400, { error: { message: 'Service temporarily unavailable', code: 2, is_transient: true } }),
      () => json(200, { success: true }),
      () => new Response('<html>bad gateway</html>', { status: 502 }),
    ]) {
      const { client } = clientWith(respond);
      expect((await client.publishPost(AUTH, { message: 'x', imageUrl: null })).kind).toBe('unknown');
    }
  });

  it('tells a request that never left from one whose outcome is unknown', async () => {
    const refused = clientWith(() => {
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
    });
    expect((await refused.client.publishPost(AUTH, { message: 'x', imageUrl: null })).kind).toBe('not_sent');
    const reset = clientWith(() => {
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
    });
    expect((await reset.client.publishPost(AUTH, { message: 'x', imageUrl: null })).kind).toBe('unknown');
  });

  it('gives up after the time limit with an unknown outcome', async () => {
    const client = createFacebookPageClient({
      timeoutMs: 20,
      fetch: ((_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(init.signal?.reason));
        })) as unknown as typeof fetch,
    });
    const result = await client.publishPost(AUTH, { message: 'x', imageUrl: null });
    expect(result).toEqual({ kind: 'unknown', message: 'Facebook did not answer within 0 s' });
  });

  it('stops when the caller aborts', async () => {
    const controller = new AbortController();
    const client = createFacebookPageClient({
      fetch: ((_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(init.signal?.reason));
        })) as unknown as typeof fetch,
    });
    const pending = client.publishPost(AUTH, { message: 'x', imageUrl: null }, controller.signal);
    controller.abort(new Error('cancelled'));
    await expect(pending).rejects.toThrow('cancelled');
  });

  it('checks the Page, reads a post back and finds a post by its text', async () => {
    const { client, fetchMock } = clientWith((url) => {
      if (url.includes('/posts?')) {
        return json(200, {
          data: [
            { id: '1234567890_1', message: 'Something else' },
            {
              id: '1234567890_2',
              message: 'Hello   world\n\n#a',
              permalink_url: 'https://www.facebook.com/p/2',
            },
          ],
        });
      }
      if (url.includes('1234567890_2')) {
        return json(200, {
          id: '1234567890_2',
          permalink_url: 'https://www.facebook.com/p/2',
          created_time: '2026-12-07T04:00:05+0000',
        });
      }
      return json(200, { id: '1234567890', name: 'Lahore Leather' });
    });
    expect(await client.checkPage(AUTH)).toEqual({
      kind: 'ok',
      value: { id: '1234567890', name: 'Lahore Leather' },
    });
    expect(await client.getPost(AUTH, '1234567890_2')).toEqual({
      kind: 'ok',
      value: {
        postId: '1234567890_2',
        url: 'https://www.facebook.com/p/2',
        createdAt: '2026-12-07T04:00:05+0000',
      },
    });
    const since = new Date('2026-12-07T04:00:00Z');
    expect(await client.findPost(AUTH, { message: 'Hello world\n\n#a', since })).toEqual({
      kind: 'ok',
      value: { postId: '1234567890_2', url: 'https://www.facebook.com/p/2', createdAt: null },
    });
    expect(await client.findPost(AUTH, { message: 'Not there', since })).toEqual({ kind: 'ok', value: null });
    expect(String(fetchMock.mock.calls[2]?.[0])).toContain(`since=${since.getTime() / 1000}`);
  });
});
