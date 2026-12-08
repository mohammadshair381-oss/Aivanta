// Authorization matrix (P3-09): generated from the route registry, so a new route can never be
// left out. Every route is called as anonymous, viewer, editor and admin; authorization runs
// before validation, so an empty body is enough to observe 401/403 versus "allowed".
import type { TestDatabase } from '@aivanta/db/testing';
import type { Role } from '@aivanta/shared';
import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import {
  type TestClient,
  WEB_ORIGIN,
  addMember,
  bootstrapAdmin,
  buildTestApp,
  openTestDatabase,
} from '../test-helpers';
import type { AnyRoute } from './route';

const ROLES: Role[] = ['viewer', 'editor', 'admin'];
// Routes whose success would end the caller's session; checked last so they don't break the matrix.
const SESSION_ENDING = new Set(['post /api/auth/logout']);

let db: TestDatabase;
let app: Express;
let routes: readonly AnyRoute[];
const clients = {} as Record<Role, TestClient>;

beforeAll(async () => {
  db = await openTestDatabase(inject('mongoUri'), 'api_authz');
  ({ app, routes } = await buildTestApp(db));
  clients.admin = await bootstrapAdmin(app);
  clients.editor = await addMember(app, clients.admin, 'editor');
  clients.viewer = await addMember(app, clients.admin, 'viewer');
});

afterAll(async () => {
  await db.dropAndClose();
});

const expectedFor = (route: AnyRoute, role: Role | null): 'allowed' | 401 | 403 => {
  if (route.access === 'public') return 'allowed';
  if (role === null) return 401;
  if (route.access === 'authenticated') return 'allowed';
  return route.access.roles.includes(role) ? 'allowed' : 403;
};

const concretePath = (path: string) => path.replace(/:[A-Za-z]+/g, '000000000000000000000000');

/** Server-sent event routes never end: read the status, then close the connection. */
const isStream = (route: AnyRoute) => route.path.endsWith('/stream');
const endAfterHeaders = <T extends request.Test>(req: T): T =>
  req.buffer(true).parse((res, done) => {
    done(null, null);
    (res as unknown as { destroy(): void }).destroy();
  }) as T;

function send(route: AnyRoute, client: TestClient | null) {
  const path = concretePath(route.path);
  if (!client) {
    const req = request(app)[route.method](path).set('origin', WEB_ORIGIN);
    if (isStream(route)) return endAfterHeaders(req);
    return route.method === 'get' ? req : req.send({});
  }
  if (isStream(route)) return endAfterHeaders(client.get(path));
  return route.method === 'get' ? client.get(path) : client.write(route.method, path, {});
}

describe('authorization matrix', () => {
  it('covers a non-trivial set of routes', () => {
    expect(routes.length).toBeGreaterThanOrEqual(13);
  });

  const cases = () =>
    [...routes].sort(
      (a, b) =>
        Number(SESSION_ENDING.has(`${a.method} ${a.path}`)) -
        Number(SESSION_ENDING.has(`${b.method} ${b.path}`)),
    );

  it('enforces access for every route × role × anonymous', async () => {
    const failures: string[] = [];
    for (const route of cases()) {
      for (const role of [null, ...ROLES] as const) {
        const res = await send(route, role ? clients[role] : null);
        const expected = expectedFor(route, role);
        const ok =
          expected === 'allowed' ? res.status !== 401 && res.status !== 403 : res.status === expected;
        if (!ok)
          failures.push(
            `${route.method.toUpperCase()} ${route.path} as ${role ?? 'anonymous'}: expected ${expected}, got ${res.status}`,
          );
      }
    }
    expect(failures).toEqual([]);
    // Every route × four identities, one request each: about 7 s alone, over 30 s while the whole
    // repository's tests run in parallel. The matrix grows with every route, so it gets its own budget.
  }, 120_000);
});
