// TOTP (RFC 6238 test vectors), recovery codes, secret-pattern redaction and the metrics format.
import { describe, expect, it } from 'vitest';
import { MetricsRegistry } from './metrics';
import { redactPatterns, redactText, redactValue } from './redact';
import {
  base32Decode,
  base32Encode,
  generateRecoveryCodes,
  generateTotpSecret,
  hashRecoveryCode,
  otpauthUrl,
  totpCode,
  totpCounter,
  verifyTotp,
} from './totp';

// Fake credential shapes, assembled so the source never contains one (the secret scan stays strict).
const FAKE_AWS_KEY = ['AKIA', 'ABCDEFGHIJKLMNOP'].join('');
const PEM_BEGIN = ['-----BEGIN', 'PRIVATE KEY-----'].join(' ');
const PEM_END = ['-----END', 'PRIVATE KEY-----'].join(' ');

// RFC 6238 appendix B: the SHA-1 seed is the ASCII string "12345678901234567890".
const RFC_SECRET = base32Encode(Buffer.from('12345678901234567890'));

describe('TOTP (P11-07)', () => {
  it('matches the RFC 6238 test vectors', () => {
    const vectors: Array<[number, string]> = [
      [59, '287082'],
      [1111111109, '081804'],
      [1111111111, '050471'],
      [1234567890, '005924'],
      [2000000000, '279037'],
    ];
    for (const [seconds, code] of vectors) {
      expect(totpCode(RFC_SECRET, totpCounter(new Date(seconds * 1000)))).toBe(code);
    }
  });

  it('accepts one step of drift, and reports the counter so a code cannot be reused', () => {
    const secret = generateTotpSecret();
    const at = new Date('2026-11-30T10:00:15Z');
    const now = totpCounter(at);
    expect(verifyTotp(secret, totpCode(secret, now), at)).toBe(now);
    expect(verifyTotp(secret, totpCode(secret, now - 1), at)).toBe(now - 1);
    expect(verifyTotp(secret, totpCode(secret, now + 2), at)).toBeNull();
    expect(verifyTotp(secret, '12345', at)).toBeNull();
    expect(base32Decode(base32Encode(Buffer.from('hello')))).toEqual(Buffer.from('hello'));
  });

  it('builds the authenticator URL and one-time recovery codes', () => {
    expect(otpauthUrl('TriggerX', 'ada@example.com', 'ABC')).toBe(
      'otpauth://totp/TriggerX%3Aada%40example.com?secret=ABC&issuer=TriggerX&algorithm=SHA1&digits=6&period=30',
    );
    const codes = generateRecoveryCodes();
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    expect(codes[0]).toMatch(/^[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}$/);
    expect(hashRecoveryCode(` ${codes[0]?.toUpperCase()} `)).toBe(hashRecoveryCode(codes[0] as string));
  });
});

describe('secret redaction (P11-09)', () => {
  it('removes credentials and well-known secret shapes from free text', () => {
    const text = [
      'connect mongodb+srv://admin:hunter2@cluster0.abc.mongodb.net/db failed',
      'Authorization: Bearer abcdefghijklmnop123',
      'key sk-proj-ABCDEFGHIJKLMNOPQRSTUV and sk-ant-api03-ABCDEFGHIJKLMNOPQRS',
      'gemini AIzaSyA1234567890abcdefghijklmnopqrstu',
      'token tx_pat_0123456789abcdefghij',
      `aws ${FAKE_AWS_KEY}`,
      '{"api_key": "s3cr3t-value", "password":"letmein!"}',
      `${PEM_BEGIN}\nMIIEv\n${PEM_END}`,
    ].join('\n');
    const redacted = redactText(text, ['custom-known-secret']);
    for (const leak of [
      'hunter2',
      'abcdefghijklmnop123',
      'ABCDEFGHIJKLMNOPQRSTUV',
      'AIzaSyA1234567890',
      '0123456789abcdefghij',
      FAKE_AWS_KEY,
      's3cr3t-value',
      'letmein!',
      'MIIEv',
    ]) {
      expect(redacted, leak).not.toContain(leak);
    }
    expect(redacted).toContain('mongodb+srv://***:***@cluster0.abc.mongodb.net/db');
    expect(redactPatterns('nothing secret here, 42 rows')).toBe('nothing secret here, 42 rows');
  });
});

describe('Prometheus metrics (P11-02)', () => {
  it('renders counters, gauges and histograms in the text format', async () => {
    const registry = new MetricsRegistry('t_');
    registry.counter('requests_total', 'Requests.').inc({ method: 'GET', status: '200' });
    registry.gauge('queue_depth', 'Jobs waiting.', (g) => g.set(7));
    const histogram = registry.histogram('duration_seconds', 'Durations.', [0.1, 1]);
    histogram.observe(0.05);
    histogram.observe(0.5);
    const text = await registry.render();
    expect(text).toContain('# TYPE t_requests_total counter');
    expect(text).toContain('t_requests_total{method="GET",status="200"} 1');
    expect(text).toContain('t_queue_depth 7');
    expect(text).toContain('t_duration_seconds_bucket{le="0.1"} 1');
    expect(text).toContain('t_duration_seconds_bucket{le="+Inf"} 2');
    expect(text).toContain('t_duration_seconds_count 2');
    expect(() => registry.counter('bad name', 'x')).toThrow('Invalid metric name');
  });
});

describe('redactValue (P11-09)', () => {
  it('masks sensitive keys and secret shapes at any depth', () => {
    const out = redactValue({
      name: 'ok',
      password: 'hunter22',
      nested: { headers: { Authorization: 'Bearer abcdefghijklmnop' }, note: 'key sk-abcdefghijklmnopqrstu' },
      list: ['mongodb+srv://u:p@cluster0.example.net/db', 3, null],
      empty: { token: '' },
    });
    expect(out).toEqual({
      name: 'ok',
      password: '***',
      nested: { headers: { Authorization: '***' }, note: 'key sk-***' },
      list: ['mongodb+srv://***:***@cluster0.example.net/db', 3, null],
      empty: { token: '' },
    });
  });

  it('hides known secret values and bounds depth', () => {
    expect(redactValue({ a: 'value=topsecret1' }, ['topsecret1'])).toEqual({ a: 'value=***' });
    let deep: Record<string, unknown> = { leaf: 1 };
    for (let i = 0; i < 12; i++) deep = { deep };
    expect(JSON.stringify(redactValue(deep))).toContain('[nested]');
  });
});
