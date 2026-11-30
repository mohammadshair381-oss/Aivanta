import { describe, expect, it } from 'vitest';
import { contentSecurityPolicy, contentSecurityPolicyHeader } from './csp';

describe('content security policy (P11-08)', () => {
  it('allows only this origin and the API, and no inline or remote scripts', () => {
    const policy = contentSecurityPolicy('https://api.example.com/base');
    expect(policy).toContain("script-src 'self'");
    expect(policy).not.toMatch(/script-src[^;]*(unsafe-inline|unsafe-eval|\*)/);
    expect(policy).toContain("connect-src 'self' https://api.example.com");
    expect(policy).toContain("object-src 'none'");
    expect(contentSecurityPolicyHeader('http://localhost:4000')).toMatch(/frame-ancestors 'none'$/);
  });
});
