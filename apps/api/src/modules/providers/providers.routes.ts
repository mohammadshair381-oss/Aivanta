import {
  apiRoutes,
  createProviderConnectionSchema,
  pricingTableSchema,
  providerConnectionListSchema,
  providerConnectionSchema,
  providerModelsQuerySchema,
  providerModelsResponseSchema,
  providerTestResultSchema,
  routePattern,
  updatePricingTableSchema,
  updateProviderConnectionSchema,
} from '@triggerx/shared';
import { z } from 'zod';
import { type AnyRoute, defineRoute, mustAuth } from '../../http/route';
import type { PricingService } from './pricing.service';
import type { ProvidersService } from './providers.service';

const EDITORS = { roles: ['admin', 'editor'] } as const;
const ADMIN = { roles: ['admin'] } as const;
const idParams = z.object({ id: z.string().min(1).max(64) });

export function providersRoutes(providers: ProvidersService, pricing: PricingService): AnyRoute[] {
  return [
    defineRoute({
      method: 'get',
      path: apiRoutes.providers,
      summary: 'List AI provider connections (keys are never returned)',
      tag: 'Providers',
      access: 'authenticated',
      response: { status: 200, schema: providerConnectionListSchema },
      handler: async ({ auth }) => {
        const items = await providers.list(mustAuth(auth));
        return { body: { items, total: items.length, page: 1, pageSize: Math.max(items.length, 1) } };
      },
    }),
    defineRoute({
      method: 'post',
      path: apiRoutes.providers,
      summary: 'Create a provider connection (the API key is encrypted at rest)',
      tag: 'Providers',
      access: EDITORS,
      body: createProviderConnectionSchema,
      response: { status: 201, schema: providerConnectionSchema },
      handler: async ({ auth, body, req }) => ({ body: await providers.create(mustAuth(auth), body, req) }),
    }),
    defineRoute({
      method: 'get',
      path: routePattern(apiRoutes.provider),
      summary: 'Get a provider connection',
      tag: 'Providers',
      access: 'authenticated',
      params: idParams,
      response: { status: 200, schema: providerConnectionSchema },
      handler: async ({ auth, params }) => ({ body: await providers.get(mustAuth(auth), params.id) }),
    }),
    defineRoute({
      method: 'patch',
      path: routePattern(apiRoutes.provider),
      summary: 'Update a provider connection; send apiKey only to replace the key',
      tag: 'Providers',
      access: EDITORS,
      params: idParams,
      body: updateProviderConnectionSchema,
      response: { status: 200, schema: providerConnectionSchema },
      handler: async ({ auth, params, body, req }) => ({
        body: await providers.update(mustAuth(auth), params.id, body, req),
      }),
    }),
    defineRoute({
      method: 'delete',
      path: routePattern(apiRoutes.provider),
      summary: 'Delete a provider connection and its stored key',
      tag: 'Providers',
      access: EDITORS,
      params: idParams,
      response: { status: 204 },
      handler: async ({ auth, params, req }) => {
        await providers.remove(mustAuth(auth), params.id, req);
      },
    }),
    defineRoute({
      method: 'post',
      path: routePattern(apiRoutes.providerTest),
      summary: 'Test a connection with a minimal provider call (30 s timeout)',
      tag: 'Providers',
      access: EDITORS,
      params: idParams,
      rateLimit: 'providerCalls',
      response: { status: 200, schema: providerTestResultSchema },
      handler: async ({ auth, params, req }) => ({
        body: await providers.test(mustAuth(auth), params.id, req),
      }),
    }),
    defineRoute({
      method: 'get',
      path: routePattern(apiRoutes.providerModels),
      summary: "List the connection's models (cached for 1 h; ?refresh=true to reload)",
      tag: 'Providers',
      access: EDITORS,
      params: idParams,
      query: providerModelsQuerySchema,
      rateLimit: 'providerCalls',
      response: { status: 200, schema: providerModelsResponseSchema },
      handler: async ({ auth, params, query }) => ({
        body: await providers.models(mustAuth(auth), params.id, { refresh: query.refresh }),
      }),
    }),
    defineRoute({
      method: 'get',
      path: apiRoutes.pricing,
      summary: 'Model pricing table used for cost estimates',
      tag: 'Settings',
      access: 'authenticated',
      response: { status: 200, schema: pricingTableSchema },
      handler: async ({ auth }) => ({ body: await pricing.get(mustAuth(auth)) }),
    }),
    defineRoute({
      method: 'put',
      path: apiRoutes.pricing,
      summary: 'Replace the model pricing table',
      tag: 'Settings',
      access: ADMIN,
      body: updatePricingTableSchema,
      response: { status: 200, schema: pricingTableSchema },
      handler: async ({ auth, body, req }) => ({ body: await pricing.update(mustAuth(auth), body, req) }),
    }),
  ];
}
