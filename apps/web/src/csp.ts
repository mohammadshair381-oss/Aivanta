// Content Security Policy for the production web build (P11-08). The SPA loads only its own
// scripts, talks only to the API origin, and can never be framed. Inline style attributes are
// allowed because Radix, Recharts and React Flow position elements with them; inline and
// third-party scripts are not.
export function contentSecurityPolicy(apiUrl: string): string {
  const api = new URL(apiUrl).origin;
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: blob: ${api}`,
    "font-src 'self' data:",
    `connect-src 'self' ${api}`,
    "worker-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-src 'none'",
  ].join('; ');
}

/**
 * The same policy for a web server's Content-Security-Policy header, which can also forbid
 * framing (`frame-ancestors` is ignored in a <meta> tag).
 */
export const contentSecurityPolicyHeader = (apiUrl: string) =>
  `${contentSecurityPolicy(apiUrl)}; frame-ancestors 'none'`;
