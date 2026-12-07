import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { EVENTS, createEventQueue, type EventClient, type EventName, type EventProperties } from './analytics-events.ts';

const DOC_PATH = fileURLToPath(new URL('../../docs/analytics-events.md', import.meta.url));

function recorder(): EventClient & { sent: [string, Record<string, unknown>][] } {
  const client = {
    sent: [] as [string, Record<string, unknown>][],
    track: (name: string, properties: Record<string, unknown>) => void client.sent.push([name, properties]),
  };
  return client;
}

test('an event tracked before the reader accepts analytics is dropped, not held for later', () => {
  const events = createEventQueue();
  const client = recorder();
  events.track(EVENTS.editionChosen, { edition: 'au' });
  events.hold();
  events.deliverTo(client);
  assert.deepEqual(client.sent, []);
});

test('held events are sent in the order they were tracked once the client runs', () => {
  const events = createEventQueue();
  const client = recorder();
  events.hold();
  events.track(EVENTS.analyticsEnabled, { source: 'banner' });
  events.track(EVENTS.editionChosen, { edition: 'global' });
  events.deliverTo(client);
  assert.deepEqual(client.sent, [
    ['analytics_enabled', { source: 'banner' }],
    ['edition_chosen', { edition: 'global' }],
  ]);
});

test('dropping discards held events, and a client handed over afterwards is not used', () => {
  const events = createEventQueue();
  const client = recorder();
  events.hold();
  events.track(EVENTS.editionChosen, { edition: 'au' });
  events.drop();
  events.deliverTo(client);
  events.track(EVENTS.editionChosen, { edition: 'global' });
  assert.deepEqual(client.sent, []);
});

// Taxonomy parity: every EVENTS entry has a section in docs/analytics-events.md
// naming its properties, and every documented event is in EVENTS.

/** The `### ` event headings in the doc's `## Events` section, each with the properties its table lists. */
function documentedEvents(doc: string): Map<string, string[]> {
  const section = /^## Events\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(doc);
  assert.ok(section, 'no `## Events` section in docs/analytics-events.md');
  const events = new Map<string, string[]>();
  for (const block of section[1].split(/^### /m).slice(1)) {
    const [heading, ...body] = block.split('\n');
    const properties = body.flatMap((line) => /^\| `([a-z_]+)` \|/.exec(line)?.[1] ?? []);
    events.set(heading.replace(/`/g, '').trim(), properties);
  }
  return events;
}

/** Where EVENTS and the doc disagree: a missing section, an undocumented event, or different properties. */
function taxonomyDrift(events: Readonly<Record<string, string>>, properties: Readonly<Record<string, readonly string[]>>, doc: string): string[] {
  const documented = documentedEvents(doc);
  const names = Object.values(events);
  return [
    ...names.filter((name) => !documented.has(name)).map((name) => `${name} is in EVENTS but has no section in the doc`),
    ...[...documented.keys()].filter((name) => !names.includes(name)).map((name) => `${name} is documented but not in EVENTS`),
    ...names
      .filter((name) => documented.has(name))
      .filter((name) => [...(documented.get(name) ?? [])].sort().join() !== [...(properties[name] ?? [])].sort().join())
      .map((name) => `${name} documents properties [${documented.get(name)?.join(', ')}], not [${properties[name]?.join(', ')}]`),
  ];
}

/** The properties each event is sent with; the type holds each name to EventProperties. */
const EVENT_PROPERTIES = {
  [EVENTS.editionChosen]: ['edition'],
  [EVENTS.analyticsEnabled]: ['source'],
} satisfies { [Name in EventName]: readonly (keyof EventProperties[Name])[] };

test('every event in EVENTS is documented with its properties, and every documented event is in EVENTS', () => {
  assert.deepEqual(taxonomyDrift(EVENTS, EVENT_PROPERTIES, readFileSync(DOC_PATH, 'utf8')), []);
});

test('an undocumented event, a stale doc section or a property mismatch is caught', () => {
  const doc = [
    '# Events',
    '## Events',
    '### `edition_chosen`',
    '| Property | Value |',
    '| --- | --- |',
    '| `edition` | the id |',
    '| `screen` | the page |',
    '### `newsletter_signed_up`',
    '## Elsewhere',
    '### `analytics_enabled`',
  ].join('\n');
  assert.deepEqual(taxonomyDrift(EVENTS, EVENT_PROPERTIES, doc), [
    'analytics_enabled is in EVENTS but has no section in the doc',
    'newsletter_signed_up is documented but not in EVENTS',
    'edition_chosen documents properties [edition, screen], not [edition]',
  ]);
});
