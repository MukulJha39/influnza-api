import { test } from 'node:test';
import assert from 'node:assert/strict';
import app from '../app';
import { listOperations, loadSpec, staleFiles } from '../scripts/generateApiDocs';

interface RouterLayer {
  rawPath?: unknown;
  route?: { path: unknown; methods: Record<string, boolean> };
  handle?: { stack?: RouterLayer[] };
}

/** Walks the Express 5 router and returns "METHOD /path" for every route, in OpenAPI path style. */
function expressRoutes(): string[] {
  const found: string[] = [];
  const walk = (stack: RouterLayer[], prefix: string) => {
    for (const layer of stack) {
      if (layer.route && typeof layer.route.path === 'string') {
        const full = `${prefix}${layer.route.path === '/' ? '' : layer.route.path}` || '/';
        for (const [method, enabled] of Object.entries(layer.route.methods)) {
          if (enabled && method !== '_all') found.push(`${method.toUpperCase()} ${full}`);
        }
      } else if (layer.handle?.stack && typeof layer.rawPath === 'string') {
        walk(layer.handle.stack, `${prefix}${layer.rawPath === '/' ? '' : layer.rawPath}`);
      }
    }
  };
  const router = (app as unknown as { router: { stack: RouterLayer[] } }).router;
  walk(router.stack, '');
  return found
    .filter((r) => r.includes(' /api/v1/'))
    .map((r) => r.replace(' /api/v1', ' ').replace(/:(\w+)/g, '{$1}').replace(/\*(\w+)/g, '{$1}'))
    .sort();
}

test('every Express route is documented in openapi.yaml and vice versa', () => {
  const routes = new Set(expressRoutes());
  const documented = new Set(listOperations(loadSpec()).map((o) => o.key));
  const undocumented = [...routes].filter((r) => !documented.has(r));
  const missing = [...documented].filter((d) => !routes.has(d));
  assert.ok(routes.size > 30, `expected to find the API routes, found ${routes.size}`);
  assert.deepEqual(undocumented, [], 'Routes missing from src/openapi.yaml');
  assert.deepEqual(missing, [], 'openapi.yaml documents routes that do not exist');
});

test('docs/api-reference.md and the Postman collection are regenerated', () => {
  assert.deepEqual(staleFiles(), [], 'Run "npm run docs:api" in api/ and commit the result');
});
