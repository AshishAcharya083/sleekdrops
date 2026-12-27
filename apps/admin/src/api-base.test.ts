/**
 * Where the panel sends its API calls. There is one admin portal - the panel
 * the agent serves - so the panel always calls the origin that served it, or
 * the VITE_API_BASE a local Vite build was given, and nothing in the page can
 * point it at another agent. The rules are unit-tested here; the wiring is
 * guarded through the sources, since a .tsx cannot be imported by node's type
 * stripping.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { apiBase, forgetRetiredApiBase, RETIRED_API_BASE_KEY } from './api-base.ts';
import { readSource } from './source-test.ts';

test('a build with no VITE_API_BASE calls the origin that served it', () => {
  assert.equal(apiBase(undefined), '');
  assert.equal(apiBase(''), '');
  assert.equal(apiBase('   '), '');
});

test('a local build given VITE_API_BASE calls it, without a trailing slash', () => {
  assert.equal(apiBase('http://localhost:8787'), 'http://localhost:8787');
  assert.equal(apiBase(' http://localhost:8787// '), 'http://localhost:8787');
});

test('boot drops the API base an older panel saved', () => {
  const removed: string[] = [];
  forgetRetiredApiBase({ removeItem: (key) => removed.push(key) });
  assert.deepEqual(removed, ['sleekdrops_api_base']);
  assert.equal(RETIRED_API_BASE_KEY, 'sleekdrops_api_base');
});

test('storage that refuses still lets the panel boot', () => {
  assert.doesNotThrow(() =>
    forgetRetiredApiBase({
      removeItem: () => {
        throw new Error('SecurityError: storage is disabled');
      },
    }),
  );
});

const app = readSource('./App.tsx');
const api = readSource('./api.ts');
const main = readSource('./main.tsx');

test('the header shows the signed-in account and has no token or API base field', () => {
  assert.match(app, /<span className="account-email">\{email\}<\/span>/);
  assert.doesNotMatch(app, /<input/, 'the header holds no connection setting');
  assert.doesNotMatch(app, /API base/i);
  assert.doesNotMatch(app, /api_base/);
});

test('every request goes to the base api-base.ts gives, which nothing stored can change', () => {
  assert.match(api, /const API_BASE = apiBase\(import\.meta\.env\.VITE_API_BASE\);/);
  assert.match(api, /fetch\(`\$\{API_BASE\}\$\{path\}`/);
  assert.doesNotMatch(api, /sleekdrops_api_base|RETIRED_API_BASE_KEY|setApiBase|getApiBase/);
});

test('main.tsx drops the retired API base before the panel renders', () => {
  const forget = main.indexOf('forgetRetiredApiBase(localStorage);');
  assert.ok(forget >= 0, 'main.tsx no longer drops the retired API base');
  assert.ok(forget < main.indexOf('createRoot('), 'it has to go before the first render');
});
