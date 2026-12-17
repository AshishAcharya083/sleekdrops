/**
 * Taxonomy parity: every event in the EVENTS map, every failure action in the
 * ACTIONS map and every surface in the SURFACES map of analytics.ts is
 * documented in docs/analytics-events.md, and the doc names nothing the maps
 * do not. analytics.ts reads Vite's
 * import.meta.env, which the bare node runner lacks, so both are read as text.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { readSource } from './source-test.ts';

const analytics = readSource('analytics.ts');
const doc = readSource('../docs/analytics-events.md');

/** The values of `export const <name> = { ... } as const;`, every entry accounted for. */
function mapValues(name: string): string[] {
  const map = new RegExp(`export const ${name} = \\{([\\s\\S]*?)\\} as const;`).exec(analytics);
  assert.ok(map, `no ${name} map in analytics.ts`);
  const entries = map[1].split('\n').map((line) => line.trim()).filter((line) => line !== '');
  const values = entries.map((line) => /^\w+: '([^']+)',$/.exec(line)?.[1]);
  assert.ok(values.every((value) => value !== undefined), `unreadable entry in the ${name} map`);
  return values as string[];
}

/** The text of the doc's `## <heading>` section. */
function docSection(heading: string): string {
  const section = new RegExp(`\\n## ${heading}\\n([\\s\\S]*?)(?=\\n## |$)`).exec(doc);
  assert.ok(section, `no "## ${heading}" section in docs/analytics-events.md`);
  return section[1];
}

const sorted = (values: string[]): string[] => [...values].sort();

test('every event is documented, and every documented event has a constant', () => {
  const documented = [...docSection('Events').matchAll(/^### (.+)$/gm)]
    .map((match) => match[1].replace(/`/g, '').trim())
    .filter((name) => name !== '$error (SDK)');
  assert.deepEqual(sorted(documented), sorted(mapValues('EVENTS')));
});

test('every failure action is documented, and every documented action has a constant', () => {
  const documented = [...docSection('Error actions').matchAll(/^- `([a-z_]+)`/gm)].map((match) => match[1]);
  assert.deepEqual(sorted(documented), sorted(mapValues('ACTIONS')));
});

test('every surface is documented, and every documented surface has a constant', () => {
  const documented = [...docSection('Surfaces').matchAll(/^- `([a-z-]+)`/gm)].map((match) => match[1]);
  assert.deepEqual(sorted(documented), sorted(mapValues('SURFACES')));
});

test('[repo.analytics-app-source] the client stamps APP_SOURCE on every event, and nothing writes the value inline', () => {
  assert.match(analytics, /export const APP_SOURCE = 'admin';/, 'analytics.ts exports APP_SOURCE');
  const created = analytics.indexOf('client = createAnalytics(');
  const stamped = analytics.indexOf('client.setGlobalProperties({ app_source: APP_SOURCE });');
  assert.ok(created !== -1 && stamped > created, 'the client sets APP_SOURCE as a global property as soon as it is created');
  assert.equal(
    analytics.slice(created, stamped).match(/\bclient\??\.(track|log|captureError|page|identify)\(/g),
    null,
    'nothing is sent between creating the client and labelling it',
  );
  assert.match(doc, /^## `app_source`$/m, 'the doc describes app_source');
  assert.doesNotMatch(analytics, /app_source['"]?\s*:\s*['"`]/, 'no app_source value is written inline');
});
