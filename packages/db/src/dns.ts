// DNS servers for MongoDB SRV lookups (MONGODB_DNS_SERVERS), for networks where Node.js cannot
// reach the system DNS server although the operating system can (symptom: `querySrv
// ECONNREFUSED _mongodb._tcp.<cluster>` while `nslookup -type=SRV` works).
//
// How a mongodb+srv:// URI is resolved: the MongoDB driver looks up the SRV and TXT records with
// Node's built-in resolver (`dns.promises.resolve`, the same default resolver as `dns.setServers`)
// and offers no way to pass another resolver. Pointing that resolver at the configured servers is
// therefore the only way to change SRV lookups without re-implementing the driver's SRV handling
// (its parent-domain check, TXT option rules, TLS default and SRV polling).
//
// Scope, and why it does not reach unrelated networking:
// - It changes Node's built-in resolver (`dns.resolve*`, `dns.promises.resolve*`) for this process.
//   In Aivanta only the MongoDB driver uses that resolver.
// - It does not change `dns.lookup` (the operating system's resolver), which every socket, HTTP
//   client (fetch/undici, AI providers, S3, webhooks), the SSRF guard and the mail sender use. The
//   connections to the cluster's hosts themselves also resolve through `dns.lookup`.
// - It is applied only when the setting is present and the URI uses mongodb+srv://; otherwise
//   nothing changes.
import dns from 'node:dns';

/** True when `uri` needs SRV and TXT lookups. */
export const isSrvConnectionString = (uri: string): boolean => /^mongodb\+srv:\/\//i.test(uri.trim());

/**
 * Point Node's built-in resolver at `servers` before a mongodb+srv:// connection is made.
 * Returns what happened, so the caller can log it. Never touches DNS when `servers` is empty.
 */
export function applyMongoDnsServers(
  uri: string,
  servers: readonly string[],
): 'unchanged' | 'applied' | 'ignored-not-srv' {
  if (servers.length === 0) return 'unchanged';
  if (!isSrvConnectionString(uri)) return 'ignored-not-srv';
  dns.setServers([...servers]);
  return 'applied';
}
