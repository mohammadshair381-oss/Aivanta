import { describe, expect, it } from 'vitest';
import { LIVE_SMOKE_FLAG, planLiveSmoke } from './live-smoke-plan';

describe('live smoke plan (P4-12)', () => {
  it('refuses to run without the explicit flag, even with keys present', () => {
    const plan = planLiveSmoke([], { SMOKE_OPENAI_API_KEY: 'sk-x', SMOKE_OPENAI_MODEL: 'gpt-x' });
    expect(plan.ok).toBe(false);
    if (!plan.ok) expect(plan.reason).toContain(LIVE_SMOKE_FLAG);
  });

  it('refuses to run without user-provided keys', () => {
    const plan = planLiveSmoke([LIVE_SMOKE_FLAG], { OPENAI_API_KEY: 'sk-from-elsewhere' });
    expect(plan.ok).toBe(false);
    if (!plan.ok) expect(plan.reason).toMatch(/No provider configured/);
  });

  it('requires a model for every configured provider', () => {
    const plan = planLiveSmoke([LIVE_SMOKE_FLAG], { SMOKE_ANTHROPIC_API_KEY: 'sk-ant-x' });
    expect(plan).toEqual({ ok: false, reason: expect.stringContaining('SMOKE_ANTHROPIC_MODEL') });
  });

  it('plans only the providers the user configured', () => {
    const plan = planLiveSmoke([LIVE_SMOKE_FLAG], {
      SMOKE_GEMINI_API_KEY: 'AIza-x',
      SMOKE_GEMINI_MODEL: 'gemini-x',
      SMOKE_COMPATIBLE_BASE_URL: 'http://localhost:11434/v1',
      SMOKE_COMPATIBLE_MODEL: 'llama3',
    });
    expect(plan.ok && plan.targets.map((t) => t.type)).toEqual(['gemini', 'openai_compatible']);
  });
});
