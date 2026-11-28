import { describe, expect, it } from 'vitest';
import { assertSafeUrl, classifyAddress, UnsafeUrlError, type ResolveHost } from './net-guard';

const resolver =
  (table: Record<string, string[]>): ResolveHost =>
  async (host) => {
    const found = table[host];
    if (!found) throw new Error('ENOTFOUND');
    return found;
  };

async function reason(url: string, allowPrivate: boolean, resolve?: ResolveHost) {
  try {
    await assertSafeUrl(url, { allowPrivate, resolve });
    return 'ok';
  } catch (error) {
    expect(error).toBeInstanceOf(UnsafeUrlError);
    return (error as UnsafeUrlError).reason;
  }
}

describe('outbound URL guard', () => {
  it('classifies addresses', () => {
    expect(classifyAddress('8.8.8.8')).toBe('public');
    expect(classifyAddress('2606:4700::1111')).toBe('public');
    expect(classifyAddress('127.0.0.1')).toBe('private');
    expect(classifyAddress('10.1.2.3')).toBe('private');
    expect(classifyAddress('172.20.0.1')).toBe('private');
    expect(classifyAddress('192.168.1.10')).toBe('private');
    expect(classifyAddress('::1')).toBe('private');
    expect(classifyAddress('fd00::1')).toBe('private');
    expect(classifyAddress('::ffff:127.0.0.1')).toBe('private');
    expect(classifyAddress('169.254.169.254')).toBe('blocked');
    expect(classifyAddress('0.0.0.0')).toBe('blocked');
    expect(classifyAddress('fe80::1')).toBe('blocked');
    expect(classifyAddress('::ffff:169.254.169.254')).toBe('blocked');
    expect(classifyAddress('not-an-ip')).toBe('blocked');
  });

  it('allows only http(s) without credentials', async () => {
    const dns = resolver({ 'api.example.com': ['93.184.216.34'] });
    expect(await reason('https://api.example.com/v1', false, dns)).toBe('ok');
    expect(await reason('ftp://api.example.com', false, dns)).toBe('protocol');
    expect(await reason('file:///etc/passwd', false, dns)).toBe('protocol');
    expect(await reason('https://user:pw@api.example.com', false, dns)).toBe('credentials');
    expect(await reason('not a url', false, dns)).toBe('invalid_url');
    expect(await reason('https://missing.example.com', false, dns)).toBe('unresolvable');
  });

  it('blocks private and loopback targets unless explicitly allowed', async () => {
    const dns = resolver({
      'ollama.lan': ['192.168.1.20'],
      'sneaky.example.com': ['93.184.216.34', '10.0.0.5'],
    });
    expect(await reason('http://127.0.0.1:11434/v1', false)).toBe('private_address');
    expect(await reason('http://[::1]:11434/v1', false)).toBe('private_address');
    expect(await reason('http://ollama.lan/v1', false, dns)).toBe('private_address');
    // Any private address among the results is enough to block.
    expect(await reason('https://sneaky.example.com', false, dns)).toBe('private_address');
    expect(await reason('http://127.0.0.1:11434/v1', true)).toBe('ok');
    expect(await reason('http://ollama.lan/v1', true, dns)).toBe('ok');
  });

  it('always blocks link-local and metadata addresses, even when private networks are allowed', async () => {
    const dns = resolver({ 'metadata.internal': ['169.254.169.254'] });
    expect(await reason('http://169.254.169.254/latest/meta-data', true)).toBe('blocked_address');
    expect(await reason('http://metadata.internal/', true, dns)).toBe('blocked_address');
    expect(await reason('http://0.0.0.0:11434', true)).toBe('blocked_address');
  });
});
