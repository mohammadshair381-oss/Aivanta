// Outbound URL guard (SSRF defence). Every URL that comes from user configuration is checked here
// before TriggerX connects to it: only http(s), no embedded credentials, and the host must resolve
// to public addresses unless the caller explicitly allows private networks (e.g. a local Ollama).
// Link-local, multicast and other reserved ranges — including cloud metadata (169.254.169.254) —
// are always blocked.
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

export type AddressClass = 'public' | 'private' | 'blocked';

function blockList(entries: Array<[string, number, 'ipv4' | 'ipv6']>): BlockList {
  const list = new BlockList();
  for (const [address, prefix, family] of entries) list.addSubnet(address, prefix, family);
  return list;
}

const ALWAYS_BLOCKED = blockList([
  ['0.0.0.0', 8, 'ipv4'],
  ['169.254.0.0', 16, 'ipv4'],
  ['192.0.0.0', 24, 'ipv4'],
  ['192.0.2.0', 24, 'ipv4'],
  ['198.51.100.0', 24, 'ipv4'],
  ['203.0.113.0', 24, 'ipv4'],
  ['224.0.0.0', 4, 'ipv4'],
  ['240.0.0.0', 4, 'ipv4'],
  ['::', 128, 'ipv6'],
  ['fe80::', 10, 'ipv6'],
  ['ff00::', 8, 'ipv6'],
  ['2001:db8::', 32, 'ipv6'],
]);

const PRIVATE = blockList([
  ['10.0.0.0', 8, 'ipv4'],
  ['100.64.0.0', 10, 'ipv4'],
  ['127.0.0.0', 8, 'ipv4'],
  ['172.16.0.0', 12, 'ipv4'],
  ['192.168.0.0', 16, 'ipv4'],
  ['198.18.0.0', 15, 'ipv4'],
  ['::1', 128, 'ipv6'],
  ['fc00::', 7, 'ipv6'],
]);

/** Classify an IP literal. IPv4-mapped IPv6 addresses are judged by their IPv4 part. */
export function classifyAddress(address: string): AddressClass {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1];
  const ip = mapped ?? address;
  const family = isIP(ip);
  if (family === 0) return 'blocked';
  const type = family === 4 ? 'ipv4' : 'ipv6';
  if (ALWAYS_BLOCKED.check(ip, type)) return 'blocked';
  if (PRIVATE.check(ip, type)) return 'private';
  return 'public';
}

export type ResolveHost = (hostname: string) => Promise<string[]>;

export const resolveHost: ResolveHost = async (hostname) =>
  (await lookup(hostname, { all: true, verbatim: true })).map((entry) => entry.address);

export class UnsafeUrlError extends Error {
  readonly reason:
    'invalid_url' | 'protocol' | 'credentials' | 'unresolvable' | 'private_address' | 'blocked_address';

  constructor(reason: UnsafeUrlError['reason'], message: string) {
    super(message);
    this.name = 'UnsafeUrlError';
    this.reason = reason;
  }
}

export interface UrlPolicy {
  /** Allow loopback and private-network addresses (never link-local or reserved ranges). */
  allowPrivate: boolean;
  resolve?: ResolveHost;
}

/** Validate a user-supplied URL and the addresses its host resolves to. Returns the parsed URL. */
export async function assertSafeUrl(raw: string, policy: UrlPolicy): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UnsafeUrlError('invalid_url', 'Enter a valid URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new UnsafeUrlError('protocol', 'Only http:// and https:// URLs are allowed');
  }
  if (url.username || url.password) {
    throw new UnsafeUrlError('credentials', 'URLs must not contain a username or password');
  }
  const hostname = url.hostname.replace(/^\[(.*)\]$/, '$1');
  let addresses: string[];
  try {
    addresses = isIP(hostname) ? [hostname] : await (policy.resolve ?? resolveHost)(hostname);
  } catch {
    throw new UnsafeUrlError('unresolvable', `Could not resolve host "${hostname}"`);
  }
  if (addresses.length === 0)
    throw new UnsafeUrlError('unresolvable', `Could not resolve host "${hostname}"`);
  for (const address of addresses) {
    const kind = classifyAddress(address);
    if (kind === 'blocked') {
      throw new UnsafeUrlError(
        'blocked_address',
        `"${hostname}" resolves to a reserved address that is never allowed`,
      );
    }
    if (kind === 'private' && !policy.allowPrivate) {
      throw new UnsafeUrlError(
        'private_address',
        `"${hostname}" resolves to a private or loopback address; an admin must enable private network providers first`,
      );
    }
  }
  return url;
}
