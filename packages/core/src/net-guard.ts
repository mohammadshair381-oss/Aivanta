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

/** The eight 16-bit groups of an IPv6 literal (a dotted IPv4 tail counts as two), or null. */
function ipv6Groups(ip: string): number[] | null {
  let text = ip.toLowerCase().replace(/%.*$/, '');
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(text)?.[1];
  if (dotted) {
    if (isIP(dotted) !== 4) return null;
    const [a = 0, b = 0, c = 0, d = 0] = dotted.split('.').map(Number);
    text = `${text.slice(0, -dotted.length)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head = '', tail] = text.split('::');
  const parse = (part: string) => (part ? part.split(':').map((g) => Number.parseInt(g, 16)) : []);
  const left = parse(head);
  const right = tail === undefined ? [] : parse(tail);
  const groups =
    tail === undefined ? left : [...left, ...Array(8 - left.length - right.length).fill(0), ...right];
  return groups.length === 8 && groups.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff)
    ? groups
    : null;
}

const ipv4Of = (high: number, low: number) => `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`;

/**
 * The IPv4 address an IPv6 address carries, for the forms that reach an IPv4 host: IPv4-mapped
 * (::ffff:a.b.c.d, also in hex), IPv4-compatible (::a.b.c.d), NAT64 (64:ff9b::/96 and
 * 64:ff9b:1::/48) and 6to4 (2002::/16).
 */
function embeddedIPv4(ip: string): string | null {
  const g = ipv6Groups(ip);
  if (!g) return null;
  const [g0, g1, g2, g3, g4, g5, g6 = 0, g7 = 0] = g;
  const zeros = (...xs: Array<number | undefined>) => xs.every((x) => x === 0);
  if (zeros(g0, g1, g2, g3, g4) && g5 === 0xffff) return ipv4Of(g6, g7);
  if (zeros(g0, g1, g2, g3, g4, g5) && (g6 !== 0 || g7 > 1)) return ipv4Of(g6, g7);
  if (g0 === 0x64 && g1 === 0xff9b && (zeros(g2, g3, g4, g5) || g2 === 1)) return ipv4Of(g6, g7);
  if (g0 === 0x2002) return ipv4Of(g1 ?? 0, g2 ?? 0);
  return null;
}

/**
 * Classify an IP literal. IPv6 forms that carry an IPv4 address are judged by that address, and
 * Teredo (2001::/32), which hides it, is always blocked.
 */
export function classifyAddress(address: string): AddressClass {
  const ip = embeddedIPv4(address) ?? address;
  const family = isIP(ip);
  if (family === 0) return 'blocked';
  const type = family === 4 ? 'ipv4' : 'ipv6';
  if (type === 'ipv6' && ipv6Groups(ip)?.slice(0, 2).join(':') === `${0x2001}:0`) return 'blocked';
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
