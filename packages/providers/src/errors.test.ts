import { describe, expect, it } from 'vitest';
import {
  categoryForStatus,
  parseRetryAfter,
  parseRetryDelay,
  ProviderError,
  sanitizeProviderMessage,
  toProviderError,
} from './errors';

const headers = (entries: Record<string, string>) => new Headers(entries);

describe('provider error taxonomy', () => {
  it('parses Retry-After seconds, HTTP dates and retry-after-ms', () => {
    expect(parseRetryAfter(headers({ 'retry-after': '3' }))).toBe(3000);
    expect(parseRetryAfter(headers({ 'retry-after-ms': '250' }))).toBe(250);
    const now = Date.parse('2026-01-01T00:00:00Z');
    expect(parseRetryAfter(headers({ 'retry-after': 'Thu, 01 Jan 2026 00:00:05 GMT' }), now)).toBe(5000);
    expect(parseRetryAfter(headers({}))).toBeNull();
    expect(parseRetryAfter(undefined)).toBeNull();
    expect(parseRetryDelay('{"retryDelay": "1.5s"}')).toBe(1500);
    expect(parseRetryDelay('nothing')).toBeNull();
  });

  it('maps statuses using provider hints', () => {
    expect(categoryForStatus(402)).toBe('quota_exceeded');
    expect(categoryForStatus(403, 'billing hard limit')).toBe('quota_exceeded');
    expect(categoryForStatus(408)).toBe('timeout');
    expect(categoryForStatus(422, 'blocked by safety system')).toBe('content_filtered');
    expect(categoryForStatus(418)).toBe('unknown');
  });

  it('marks only transient categories as retryable', () => {
    expect(new ProviderError('rate_limited', 'x').retryable).toBe(true);
    expect(new ProviderError('network', 'x').retryable).toBe(true);
    expect(new ProviderError('auth', 'x').retryable).toBe(false);
    expect(new ProviderError('invalid_request', 'x').retryable).toBe(false);
  });

  it('masks key-like strings and bounds message length', () => {
    const cleaned = sanitizeProviderMessage(
      `bad key sk-proj-abcdef123456 and AIzaSyA1234567890abc ${'x'.repeat(500)}`,
    );
    expect(cleaned).not.toContain('abcdef123456');
    expect(cleaned).not.toContain('SyA1234567890abc');
    expect(cleaned.length).toBeLessThanOrEqual(300);
  });

  it('classifies network and unknown failures', () => {
    const refused = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
    expect((toProviderError(refused) as ProviderError).category).toBe('network');
    expect((toProviderError(new Error('weird')) as ProviderError).category).toBe('unknown');
    const existing = new ProviderError('auth', 'x');
    expect(toProviderError(existing)).toBe(existing);
  });

  it('returns caller aborts unchanged', () => {
    const abort = new DOMException('Aborted', 'AbortError');
    expect(toProviderError(abort, { callerAborted: true })).toBe(abort);
    expect((toProviderError(abort, { timedOut: true }) as ProviderError).category).toBe('timeout');
  });
});
