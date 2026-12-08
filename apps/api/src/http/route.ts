// Declarative route registry. One table drives routing, authorization, CSRF, validation,
// response shaping (unknown fields are stripped), the OpenAPI document and the authz-matrix test.
import type { Role } from '@aivanta/shared';
import type { Request, RequestHandler, Response, Router } from 'express';
import { ZodError, type z } from 'zod';
import { ForbiddenError, TwoFactorRequiredError, UnauthorizedError, ValidationError } from '../errors';
import type { AuthContext } from './auth-context';
import type { CsrfGuard } from './csrf';

export type Access = 'public' | 'authenticated' | { roles: readonly Role[] };
export type HttpMethod = 'get' | 'post' | 'patch' | 'put' | 'delete';
export type RateLimitName = 'auth' | 'providerCalls';

export interface HandlerArgs<TBody, TQuery, TParams> {
  body: TBody;
  query: TQuery;
  params: TParams;
  auth: AuthContext | null;
  req: Request;
  res: Response;
}

export interface HandlerResult {
  status?: number;
  body?: unknown;
}

export interface RouteDefinition<
  TBody extends z.ZodType = z.ZodType,
  TQuery extends z.ZodType = z.ZodType,
  TParams extends z.ZodType = z.ZodType,
> {
  method: HttpMethod;
  /** Express-style path, e.g. /api/users/:id */
  path: string;
  summary: string;
  tag: string;
  access: Access;
  body?: TBody;
  query?: TQuery;
  params?: TParams;
  response: { status: 200 | 201 | 204; schema?: z.ZodType; description?: string };
  rateLimit?: RateLimitName;
  /**
   * Callers in an unfinished sign-in state this route still serves (P11-07): `mfa_pending` (second
   * factor not entered yet) and `setup_pending` (2FA required but not set up).
   */
  allow?: ReadonlyArray<'mfa_pending' | 'setup_pending'>;
  /** Not available to API tokens (account security: sessions, tokens, 2FA). */
  sessionOnly?: boolean;
  handler: (
    args: HandlerArgs<z.output<TBody>, z.output<TQuery>, z.output<TParams>>,
  ) => Promise<HandlerResult | void>;
}

// Each route keeps its own precise types; the registry stores them type-erased.
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- heterogeneous registry of typed routes
export type AnyRoute = RouteDefinition<any, any, any>;

export function defineRoute<TBody extends z.ZodType, TQuery extends z.ZodType, TParams extends z.ZodType>(
  route: RouteDefinition<TBody, TQuery, TParams>,
): AnyRoute {
  return route;
}

const STATE_CHANGING = new Set<HttpMethod>(['post', 'patch', 'put', 'delete']);

export function isStateChanging(method: HttpMethod): boolean {
  return STATE_CHANGING.has(method);
}

/** Require an authenticated caller (routes with access !== 'public' always have one). */
export function mustAuth(auth: AuthContext | null): AuthContext {
  if (!auth) throw new UnauthorizedError();
  return auth;
}

function parse<T extends z.ZodType>(schema: T | undefined, value: unknown, location: string): unknown {
  if (!schema) return {};
  try {
    return schema.parse(value);
  } catch (err) {
    if (err instanceof ZodError) {
      throw new ValidationError(
        err.issues.map((issue) => ({ path: [location, ...issue.path].join('.'), message: issue.message })),
      );
    }
    throw err;
  }
}

export interface MountDependencies {
  csrf: CsrfGuard;
  rateLimiters: Record<RateLimitName, RequestHandler>;
}

export function mountRoutes(router: Router, routes: readonly AnyRoute[], deps: MountDependencies): void {
  for (const route of routes) {
    const handlers: RequestHandler[] = [];
    if (route.rateLimit) handlers.push(deps.rateLimiters[route.rateLimit]);

    handlers.push(async (req, res) => {
      // 1. Authorization
      if (route.access !== 'public') {
        if (!req.auth) throw new UnauthorizedError();
        const auth = req.auth;
        if (auth.mfaPending && !route.allow?.includes('mfa_pending')) {
          throw new UnauthorizedError('Enter the code from your authenticator app to finish signing in');
        }
        if (auth.twoFactorSetupRequired && !route.allow?.includes('setup_pending')) {
          throw new TwoFactorRequiredError();
        }
        if (auth.via === 'token') {
          if (route.sessionOnly)
            throw new ForbiddenError('API tokens cannot be used for this; sign in instead');
          if (isStateChanging(route.method) && !auth.scopes?.includes('write')) {
            throw new ForbiddenError('This API token is read-only');
          }
        }
        if (typeof route.access === 'object' && !route.access.roles.includes(auth.role)) {
          throw new ForbiddenError();
        }
      }
      // 2. CSRF (origin check always; synchronizer token for cookie-authenticated callers, except on
      // public routes: sign-in must work while the browser still holds an old session cookie)
      if (isStateChanging(route.method)) deps.csrf(req, { sessionToken: route.access !== 'public' });
      // 3. Validation
      const params = parse(route.params, req.params, 'params');
      const query = parse(route.query, req.query, 'query');
      const body = parse(route.body, req.body ?? {}, 'body');
      // 4. Handler + response shaping
      const result = (await route.handler({ body, query, params, auth: req.auth, req, res })) ?? {};
      // Streaming routes (server-sent events) write the response themselves.
      if (res.headersSent) return;
      const status = result.status ?? route.response.status;
      if (status === 204 || !route.response.schema) {
        res.status(status).end();
        return;
      }
      // Parsing the response strips any field not in the contract (e.g. internal ids or hashes).
      res.status(status).json(route.response.schema.parse(result.body));
    });

    router[route.method](route.path, ...handlers);
  }
}
