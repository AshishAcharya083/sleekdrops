import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  EVENTS,
  SERVER_EVENTS,
  createEventQueue,
  pagePath,
  redactEmails,
  stripUrlQueries,
  type EventClient,
  type EventName,
  type EventProperties,
  type ServerEventName,
  type ServerEventProperties,
} from './analytics-events.ts';
import { readSource } from './source-test.ts';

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

// Taxonomy parity: every EVENTS entry has a section under `## Events` in
// docs/analytics-events.md naming its properties, every SERVER_EVENTS entry
// one under `## Server-side events`, and every documented event is in its map.

/** The `### ` event headings in the doc's `## <heading>` section, each with the properties its table lists. */
function documentedEvents(doc: string, heading = 'Events'): Map<string, string[]> {
  const section = new RegExp(`^## ${heading}\\n([\\s\\S]*?)(?=^## |(?![\\s\\S]))`, 'm').exec(doc);
  assert.ok(section, `no \`## ${heading}\` section in docs/analytics-events.md`);
  const events = new Map<string, string[]>();
  for (const block of section[1].split(/^### /m).slice(1)) {
    const [heading, ...body] = block.split('\n');
    const properties = body.flatMap((line) => /^\| `([a-z_]+)` \|/.exec(line)?.[1] ?? []);
    events.set(heading.replace(/`/g, '').trim(), properties);
  }
  return events;
}

/** Where EVENTS and the doc disagree: a missing section, an undocumented event, or different properties. */
function taxonomyDrift(
  events: Readonly<Record<string, string>>,
  properties: Readonly<Record<string, readonly string[]>>,
  doc: string,
  heading = 'Events',
): string[] {
  const documented = documentedEvents(doc, heading);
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
  [EVENTS.promoCopy]: ['slug', 'placement'],
  [EVENTS.offerClick]: ['slug', 'placement', 'edition'],
  [EVENTS.advertiseEmailClick]: ['edition', 'source'],
  [EVENTS.advertiseCopy]: ['edition', 'source'],
  [EVENTS.advertiseLinkClick]: ['edition', 'source'],
  [EVENTS.calculatorUsed]: ['calculator', 'bet_type', 'selections', 'each_way'],
  [EVENTS.dutchingUsed]: ['calculator', 'selections'],
  [EVENTS.postLinkCopied]: ['slug', 'post_type', 'edition', 'method'],
} satisfies { [Name in EventName]: readonly (keyof EventProperties[Name])[] };

test('every event in EVENTS is documented with its properties, and every documented event is in EVENTS', () => {
  assert.deepEqual(taxonomyDrift(EVENTS, EVENT_PROPERTIES, readSource('../../docs/analytics-events.md')), []);
});

/** The properties each server-side event is sent with, app_source included, as the sink stamps it. */
const SERVER_EVENT_PROPERTIES = {
  [SERVER_EVENTS.goLinkFollowed]: ['slug', 'app_source'],
} satisfies { [Name in ServerEventName]: readonly (keyof ServerEventProperties[Name] | 'app_source')[] };

test('every server-side event is documented apart from the browser events, and none is in EVENTS', () => {
  const doc = readSource('../../docs/analytics-events.md');
  assert.deepEqual(taxonomyDrift(SERVER_EVENTS, SERVER_EVENT_PROPERTIES, doc, 'Server-side events'), []);
  const browserEvents: readonly string[] = Object.values(EVENTS);
  assert.deepEqual(Object.values(SERVER_EVENTS).filter((name) => browserEvents.includes(name)), []);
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
    'promo_copy is in EVENTS but has no section in the doc',
    'offer_click is in EVENTS but has no section in the doc',
    'advertise_email_click is in EVENTS but has no section in the doc',
    'advertise_copy is in EVENTS but has no section in the doc',
    'advertise_link_click is in EVENTS but has no section in the doc',
    'calculator_used is in EVENTS but has no section in the doc',
    'dutching_used is in EVENTS but has no section in the doc',
    'post_link_copied is in EVENTS but has no section in the doc',
    'newsletter_signed_up is documented but not in EVENTS',
    'edition_chosen documents properties [edition, screen], not [edition]',
  ]);
});

// [repo.mirrored-code]: apps/sleekdrops/src/lib/visit.test.ts (normalizePath) and
// apps/sleekdrops/src/lib/pii.test.ts (stripUrlQueries / redactEmails) pin the
// SleekDrops copies to these same examples, so a change to either side fails
// until both agree. Apps never import each other, even in tests.
const PAGE_PATH_EXAMPLES: readonly [string, string][] = [
  ['https://site.test/au/cookies?utm_source=mail&email=reader%40example.com#analytics', '/au/cookies'],
  ['https://site.test/au/', '/au'],
  ['https://site.test/au///', '/au'],
  ['https://site.test/', '/'],
  ['https://site.test', '/'],
  ['https://site.test/?q=1', '/'],
  ['https://site.test//global///', '//global'],
  ['https://site.test/a%20b/', '/a%20b'],
];

const REDACTION_EXAMPLES: readonly [string, string][] = [
  ['GET https://site.test/au?token=abc#top failed', 'GET https://site.test/au failed'],
  ['at https://site.test/_astro/odds.js?v=3:1:20', 'at https://site.test/_astro/odds.js'],
  ['"https://site.test/a?b=c" and http://other.test/x#y', '"https://site.test/a" and http://other.test/x'],
  ['mail reader@example.com or a.b+c@mail.example.co.uk', 'mail [redacted] or [redacted]'],
  ['no url or email here', 'no url or email here'],
];

test('a page view names the path alone, as the SleekDrops copy does', () => {
  for (const [href, path] of PAGE_PATH_EXAMPLES) assert.equal(pagePath(href), path, href);
  assert.equal(pagePath('not a url'), undefined);
});

test('free text loses URL query strings, fragments and emails, as the SleekDrops copy does', () => {
  for (const [text, redacted] of REDACTION_EXAMPLES) assert.equal(redactEmails(stripUrlQueries(text)), redacted, text);
});

test('the doc describes app_source', () => {
  assert.match(readSource('../../docs/analytics-events.md'), /^## `app_source`/m);
});
