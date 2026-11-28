import { describe, expect, it } from 'vitest';
import { createProvider } from '../factory';
import { takeUnhandledRequests } from './network-guard';

describe('network guard', () => {
  it('blocks and records any request without a mock handler', async () => {
    // No handler is registered, so this must never leave the machine.
    const result = await createProvider({ type: 'openai', apiKey: 'sk-test-guard' })
      .generate({ model: 'gpt-test', messages: [{ role: 'user', content: 'hi' }], timeoutMs: 5_000 })
      .then(
        () => 'sent',
        () => 'blocked',
      );
    expect(result).toBe('blocked');
    expect(takeUnhandledRequests()).toEqual(['POST https://api.openai.com/v1/chat/completions']);
  });
});
