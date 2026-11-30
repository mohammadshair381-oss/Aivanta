// The exported OpenAPI reference (P12-06) is current: regenerate it with `pnpm openapi:export`.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { buildOpenApiDocument } from './http/openapi';
import { collectRoutes } from './openapi-routes';
import { API_VERSION } from './version';

const file = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..',
  'docs',
  'api',
  'openapi.json',
);

describe('OpenAPI reference (P12-06)', () => {
  it('docs/api/openapi.json matches the route registry', async () => {
    const routes = await collectRoutes();
    const current = JSON.parse(JSON.stringify(buildOpenApiDocument(routes, API_VERSION))) as unknown;
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(current);
  });

  it('documents both sign-in methods and marks session-only routes', async () => {
    const doc = buildOpenApiDocument(await collectRoutes(), API_VERSION) as unknown as {
      components: { securitySchemes: Record<string, unknown> };
      paths: Record<string, Record<string, { security?: unknown[]; description?: string }>>;
    };
    expect(Object.keys(doc.components.securitySchemes).sort()).toEqual(['apiToken', 'sessionCookie']);
    expect(doc.paths['/api/runs']?.get?.security).toEqual([{ sessionCookie: [] }, { apiToken: [] }]);
    expect(doc.paths['/api/me/tokens']?.get?.security).toEqual([{ sessionCookie: [] }]);
    expect(doc.paths['/api/me/tokens']?.get?.description).toContain('not API tokens');
  });
});
