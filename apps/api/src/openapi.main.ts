// `pnpm openapi:export` (P12-06): writes the OpenAPI reference to docs/api/openapi.json from the
// route registry. No database is contacted; the services are built only to collect the routes.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findWorkspaceRoot } from '@triggerx/core';
import { buildOpenApiDocument } from './http/openapi';
import { collectRoutes } from './openapi-routes';
import { API_VERSION } from './version';

const root = findWorkspaceRoot(path.dirname(fileURLToPath(import.meta.url)));
const out = path.join(root, 'docs', 'api', 'openapi.json');
mkdirSync(path.dirname(out), { recursive: true });
writeFileSync(out, `${JSON.stringify(buildOpenApiDocument(await collectRoutes(), API_VERSION), null, 2)}\n`);
console.log(`✔ OpenAPI reference written to ${path.relative(root, out)}`);
