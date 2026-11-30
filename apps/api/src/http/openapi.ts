// OpenAPI 3.1 document generated from the route registry (P3-02). Served in development only.
import { OpenAPIRegistry, OpenApiGeneratorV31 } from '@asteasolutions/zod-to-openapi';
import { apiErrorSchema } from '@triggerx/shared';
import type { AnyRoute } from './route';

const toOpenApiPath = (path: string) => path.replace(/:([A-Za-z0-9_]+)/g, '{$1}');

export function buildOpenApiDocument(routes: readonly AnyRoute[], version: string) {
  const registry = new OpenAPIRegistry();
  registry.registerComponent('securitySchemes', 'sessionCookie', {
    type: 'apiKey',
    in: 'cookie',
    name: 'tx_session',
    description:
      'Session cookie set by POST /api/auth/login. State-changing requests also need the X-CSRF-Token header.',
  });
  registry.registerComponent('securitySchemes', 'apiToken', {
    type: 'http',
    scheme: 'bearer',
    description:
      'Personal API token (tx_pat_…) from Settings → API tokens. Acts with the role of the member who created it; GET needs the read scope, every other method the write scope. No CSRF header is needed.',
  });
  const errorResponse = (description: string) => ({
    description,
    content: { 'application/json': { schema: apiErrorSchema } },
  });

  for (const route of routes) {
    const access =
      route.access === 'public'
        ? 'Public'
        : route.access === 'authenticated'
          ? 'Any signed-in member'
          : `Roles: ${route.access.roles.join(', ')}`;
    registry.registerPath({
      method: route.method,
      path: toOpenApiPath(route.path),
      summary: route.summary,
      description: `Access: ${access}.${route.sessionOnly ? ' Signed-in sessions only (not API tokens).' : ''}`,
      tags: [route.tag],
      security:
        route.access === 'public'
          ? []
          : route.sessionOnly
            ? [{ sessionCookie: [] }]
            : [{ sessionCookie: [] }, { apiToken: [] }],
      request: {
        ...(route.params ? { params: route.params } : {}),
        ...(route.query ? { query: route.query } : {}),
        ...(route.body ? { body: { content: { 'application/json': { schema: route.body } } } } : {}),
      },
      responses: {
        [route.response.status]: route.response.schema
          ? {
              description: route.response.description ?? 'Success',
              content: { 'application/json': { schema: route.response.schema } },
            }
          : { description: route.response.description ?? 'Success (no content)' },
        400: errorResponse('Validation failed'),
        ...(route.access === 'public'
          ? {}
          : { 401: errorResponse('Not signed in'), 403: errorResponse('Not allowed or CSRF check failed') }),
        ...(route.rateLimit ? { 429: errorResponse('Too many requests') } : {}),
      },
    });
  }

  return new OpenApiGeneratorV31(registry.definitions).generateDocument({
    openapi: '3.1.0',
    info: {
      title: 'TriggerX API',
      version,
      description: 'REST API of TriggerX. All responses use JSON; errors use the shared error envelope.',
    },
    servers: [{ url: '/' }],
  });
}
