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

test('the doc describes app_source', () => {
  assert.match(doc, /^## `app_source`$/m);
});

test('every Meta sign-in outcome is documented on its event', () => {
  const section = /\n### Meta Sign-In Completed\n([\s\S]*?)(?=\n### )/.exec(doc);
  assert.ok(section, 'no "### Meta Sign-In Completed" section in docs/analytics-events.md');
  for (const outcome of mapValues('META_SIGN_IN_OUTCOMES')) assert.match(section[1], new RegExp(`\`${outcome}\``));
});

test('every operator sign-in outcome is documented on its event', () => {
  const section = /\n### Operator Sign-In Completed\n([\s\S]*?)(?=\n### )/.exec(doc);
  assert.ok(section, 'no "### Operator Sign-In Completed" section in docs/analytics-events.md');
  for (const outcome of mapValues('OPERATOR_SIGN_IN_OUTCOMES')) assert.match(section[1], new RegExp(`\`${outcome}\``));
});

test('every Live Link Opened target is documented on its event', () => {
  const section = /\n### Live Link Opened\n([\s\S]*?)(?=\n### )/.exec(doc);
  assert.ok(section, 'no "### Live Link Opened" section in docs/analytics-events.md');
  for (const target of mapValues('LIVE_LINK_TARGETS')) assert.match(section[1], new RegExp(`\`${target}\``));
});

test('every Claude pool token action is documented on its event', () => {
  const section = /\n### Claude Pool Token Actioned\n([\s\S]*?)(?=\n### )/.exec(doc);
  assert.ok(section, 'no "### Claude Pool Token Actioned" section in docs/analytics-events.md');
  for (const action of mapValues('CLAUDE_POOL_TOKEN_ACTIONS')) assert.match(section[1], new RegExp(`\`${action}\``));
});

test('every rebuild status is documented on the event that reports it', () => {
  const section = /\n### Deal Taken Down\n([\s\S]*?)(?=\n### )/.exec(doc);
  assert.ok(section, 'no "### Deal Taken Down" section in docs/analytics-events.md');
  for (const status of mapValues('REBUILD_STATUSES')) assert.match(section[1], new RegExp(`\`${status}\``));
});
