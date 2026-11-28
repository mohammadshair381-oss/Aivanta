const CREDENTIALS_IN_URI = /([a-z][a-z0-9+.-]*:\/\/)([^@/\s?#]+)@/gi;

/**
 * Remove credentials from a connection string or URL:
 * `mongodb+srv://user:pass@cluster0.x.mongodb.net/db` → `mongodb+srv://***:***@cluster0.x.mongodb.net/db`
 */
export function redactConnectionString(uri: string): string {
  return uri.replace(CREDENTIALS_IN_URI, (_match, scheme: string) => `${scheme}***:***@`);
}

/**
 * Redact credentials embedded in any URI inside free text, plus any explicitly known secret values.
 * Used for error messages and log lines that may contain connection details.
 */
export function redactText(text: string, knownSecrets: readonly string[] = []): string {
  let output = redactConnectionString(text);
  for (const secret of knownSecrets) {
    if (secret.length >= 4) output = output.split(secret).join('***');
  }
  return output;
}

/** Return only the host part of a MongoDB URI (for logging which cluster we connect to). */
export function describeMongoHost(uri: string): string {
  const withoutScheme = uri.replace(/^mongodb(\+srv)?:\/\//, '');
  const afterCredentials = withoutScheme.includes('@')
    ? withoutScheme.slice(withoutScheme.lastIndexOf('@') + 1)
    : withoutScheme;
  return afterCredentials.split(/[/?]/)[0] ?? 'unknown';
}
