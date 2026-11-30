// SSRF bypass attempts (P11-08): IP spellings, IPv6 forms that carry an IPv4 address, DNS
// rebinding between the check and the connection, and redirects.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGuardedFetch, unsafeUrlCause } from './guarded-fetch';
import { assertSafeUrl, classifyAddress } from './net-guard';

let server: http.Server;
let port = 0;
const hits: string[] = [];

beforeAll(async () => {
  server = http.createServer((req, res) => {
    hits.push(req.url ?? '');
    if (req.url === '/redirect') {
      res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data' });
      res.end();
      return;
    }
    res.end('ok');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

describe('address spellings and IPv6 forms', () => {
  it('normalises decimal, octal and hex IPv4 hosts before checking them', async () => {
    for (const host of [
      '2852039166',
      '0251.0376.0251.0376',
      '0xa9.0xfe.0xa9.0xfe',
      '0xa9fea9fe',
      '169.254.169.254.',
    ]) {
      await expect(assertSafeUrl(`http://${host}/`, { allowPrivate: true }), host).rejects.toMatchObject({
        reason: 'blocked_address',
      });
    }
    await expect(assertSafeUrl('http://2130706433/', { allowPrivate: false })).rejects.toMatchObject({
      reason: 'private_address',
    });
  });

  it('judges IPv6 forms that carry an IPv4 address by that address', () => {
    expect(classifyAddress('::ffff:169.254.169.254')).toBe('blocked');
    expect(classifyAddress('::ffff:a9fe:a9fe')).toBe('blocked');
    expect(classifyAddress('::169.254.169.254')).toBe('blocked');
    expect(classifyAddress('64:ff9b::a9fe:a9fe')).toBe('blocked');
    expect(classifyAddress('64:ff9b::7f00:1')).toBe('private');
    expect(classifyAddress('2002:a9fe:a9fe::1')).toBe('blocked');
    expect(classifyAddress('2002:0a00:0001::')).toBe('private');
    expect(classifyAddress('2001:0:4136:e378:8000:63bf:3fff:fdd2')).toBe('blocked');
    expect(classifyAddress('::ffff:8.8.8.8')).toBe('public');
    expect(classifyAddress('2606:4700:4700::1111')).toBe('public');
    expect(classifyAddress('[::1]')).toBe('blocked');
    expect(classifyAddress('::1')).toBe('private');
  });

  it('rejects bracketed IPv6 metadata and loopback URLs', async () => {
    await expect(
      assertSafeUrl('http://[::ffff:169.254.169.254]/', { allowPrivate: true }),
    ).rejects.toMatchObject({
      reason: 'blocked_address',
    });
    await expect(assertSafeUrl('http://[::1]:8080/', { allowPrivate: false })).rejects.toMatchObject({
      reason: 'private_address',
    });
  });
});

describe('guarded fetch', () => {
  it('connects to allowed addresses', async () => {
    const fetchSafe = createGuardedFetch({ allowPrivate: () => true, resolve: async () => ['127.0.0.1'] });
    const res = await fetchSafe(`http://fixture.test:${port}/hello`);
    expect(await res.text()).toBe('ok');
  });

  it('refuses a name that resolves somewhere else at connect time (DNS rebinding)', async () => {
    // The pre-check saw a public address; the second answer, used for the socket, is loopback.
    const answers = [['93.184.216.34'], ['127.0.0.1']];
    const resolve = async () => answers.shift() ?? ['127.0.0.1'];
    await assertSafeUrl(`http://rebind.test:${port}/`, { allowPrivate: false, resolve });
    const fetchSafe = createGuardedFetch({ allowPrivate: () => false, resolve });
    const before = hits.length;
    const error = await fetchSafe(`http://rebind.test:${port}/secret`).catch((err: unknown) => err);
    expect(unsafeUrlCause(error)?.reason).toBe('private_address');
    expect(hits.length).toBe(before);
  });

  it('refuses metadata addresses even when private hosts are allowed', async () => {
    const fetchSafe = createGuardedFetch({
      allowPrivate: () => true,
      resolve: async () => ['169.254.169.254'],
    });
    const error = await fetchSafe('http://metadata.test/').catch((err: unknown) => err);
    expect(unsafeUrlCause(error)?.reason).toBe('blocked_address');
  });

  it('does not follow redirects on its own when asked not to', async () => {
    const fetchSafe = createGuardedFetch({ allowPrivate: () => true, resolve: async () => ['127.0.0.1'] });
    const res = await fetchSafe(`http://fixture.test:${port}/redirect`, { redirect: 'manual' });
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('http://169.254.169.254/latest/meta-data');
  });
});
