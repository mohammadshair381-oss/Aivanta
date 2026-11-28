import { describe, expect, it } from 'vitest';
import {
  apiRoutes,
  createProviderConnectionSchema,
  listQuerySchema,
  loginRequestSchema,
  registerRequestSchema,
  updateProfileRequestSchema,
} from '../index';

const paths = (result: { success: boolean; error?: { issues: { path: PropertyKey[] }[] } }) =>
  (result.error?.issues ?? []).map((issue) => issue.path.join('.')).sort();

describe('createProviderConnectionSchema', () => {
  it('requires an API key for hosted providers', () => {
    for (const type of ['openai', 'anthropic', 'gemini', 'openrouter'] as const) {
      expect(paths(createProviderConnectionSchema.safeParse({ name: 'x', type }))).toEqual(['apiKey']);
      expect(createProviderConnectionSchema.safeParse({ name: 'x', type, apiKey: 'sk-123' }).success).toBe(
        true,
      );
    }
  });

  it('requires a base URL (but no key) for OpenAI-compatible endpoints', () => {
    expect(
      paths(createProviderConnectionSchema.safeParse({ name: 'Ollama', type: 'openai_compatible' })),
    ).toEqual(['baseUrl']);
    expect(
      createProviderConnectionSchema.safeParse({
        name: 'Ollama',
        type: 'openai_compatible',
        baseUrl: 'http://localhost:11434/v1',
      }).success,
    ).toBe(true);
    expect(
      paths(
        createProviderConnectionSchema.safeParse({
          name: 'Bad',
          type: 'openai_compatible',
          baseUrl: 'ftp://x',
        }),
      ),
    ).toEqual(['baseUrl']);
  });

  it('needs nothing extra for the mock provider and trims the name', () => {
    const parsed = createProviderConnectionSchema.parse({ name: '  Mock  ', type: 'mock' });
    expect(parsed.name).toBe('Mock');
    expect(paths(createProviderConnectionSchema.safeParse({ name: '   ', type: 'mock' }))).toEqual(['name']);
  });
});

describe('auth contracts', () => {
  it('validate login, registration and profile input', () => {
    expect(paths(loginRequestSchema.safeParse({ email: 'nope', password: '' }))).toEqual([
      'email',
      'password',
    ]);
    expect(paths(registerRequestSchema.safeParse({ name: 'A', email: 'a@b.co', password: 'short' }))).toEqual(
      ['password'],
    );
    expect(
      registerRequestSchema.safeParse({ name: 'A', email: 'a@b.co', password: '123456789012' }).success,
    ).toBe(true);
    expect(paths(updateProfileRequestSchema.safeParse({ name: '', timezone: '' }))).toEqual([
      'name',
      'timezone',
    ]);
  });
});

describe('list query and routes', () => {
  it('coerces paging parameters with sane bounds', () => {
    expect(listQuerySchema.parse({})).toEqual({ page: 1, pageSize: 50 });
    expect(listQuerySchema.parse({ page: '3', pageSize: '25' })).toMatchObject({ page: 3, pageSize: 25 });
    expect(listQuerySchema.safeParse({ pageSize: '500' }).success).toBe(false);
  });

  it('encodes ids in resource paths', () => {
    expect(apiRoutes.run('a/b')).toBe('/api/runs/a%2Fb');
  });
});
