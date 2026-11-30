const CREDENTIALS_IN_URI = /([a-z][a-z0-9+.-]*:\/\/)([^@/\s?#]+)@/gi;

/**
 * Remove credentials from a connection string or URL:
 * `mongodb+srv://user:pass@cluster0.x.mongodb.net/db` → `mongodb+srv://***:***@cluster0.x.mongodb.net/db`
 */
export function redactConnectionString(uri: string): string {
  return uri.replace(CREDENTIALS_IN_URI, (_match, scheme: string) => `${scheme}***:***@`);
}

/**
 * Well-known secret shapes (P11-09): bearer tokens, provider API keys, TriggerX API tokens and
 * session tokens, private keys and AWS access keys. Applied to everything that is stored or logged
 * as free text (run logs, error messages).
 */
const SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 ***'],
  [/\bsk-(?:ant-|or-|proj-)?[A-Za-z0-9_-]{16,}/g, 'sk-***'],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, 'AIza***'],
  [/\btx_(?:pat|ses)_[A-Za-z0-9_-]{16,}/g, 'tx_***'],
  [/\bAKIA[0-9A-Z]{16}\b/g, 'AKIA***'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '***PRIVATE KEY***'],
  [
    /\b(api[_-]?key|access[_-]?token|client[_-]?secret|password)(["']?\s*[:=]\s*["']?)[^"'\s,&}]{4,}/gi,
    '$1$2***',
  ],
];

export function redactPatterns(text: string): string {
  let output = text;
  for (const [pattern, replacement] of SECRET_PATTERNS) output = output.replace(pattern, replacement);
  return output;
}

/**
 * Redact credentials embedded in any URI inside free text, known secret shapes, and any explicitly
 * known secret values. Used for error messages and log lines.
 */
export function redactText(text: string, knownSecrets: readonly string[] = []): string {
  let output = redactPatterns(redactConnectionString(text));
  for (const secret of knownSecrets) {
    if (secret.length >= 4) output = output.split(secret).join('***');
  }
  return output;
}

/** Keys whose values are always hidden, whatever they look like. */
const SENSITIVE_KEY =
  /^(password|passwd|secret|token|api[_-]?key|authorization|cookie|private[_-]?key|client[_-]?secret|access[_-]?token|refresh[_-]?token)$/i;

/**
 * Deep copy of a JSON-like value with secrets removed: sensitive keys are masked and every string
 * passes through {@link redactText}. Depth and size are bounded.
 */
export function redactValue(value: unknown, knownSecrets: readonly string[] = [], depth = 0): unknown {
  if (typeof value === 'string') return redactText(value, knownSecrets);
  if (value === null || typeof value !== 'object') return value;
  if (depth >= 8) return '[nested]';
  if (Array.isArray(value)) return value.slice(0, 200).map((v) => redactValue(v, knownSecrets, depth + 1));
  if (value instanceof Date) return value;
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
    out[key] =
      SENSITIVE_KEY.test(key) && v !== null && v !== '' ? '***' : redactValue(v, knownSecrets, depth + 1);
  }
  return out;
}

/** Return only the host part of a MongoDB URI (for logging which cluster we connect to). */
export function describeMongoHost(uri: string): string {
  const withoutScheme = uri.replace(/^mongodb(\+srv)?:\/\//, '');
  const afterCredentials = withoutScheme.includes('@')
    ? withoutScheme.slice(withoutScheme.lastIndexOf('@') + 1)
    : withoutScheme;
  return afterCredentials.split(/[/?]/)[0] ?? 'unknown';
}
