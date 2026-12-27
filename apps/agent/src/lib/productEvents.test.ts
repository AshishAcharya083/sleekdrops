// The agent's product events: what trackAgentEvent puts on the wire, that it
// does nothing without a host or key, that no failure reaches its caller, and
// that every event in AGENT_EVENTS is documented with its properties.
import './testOffline.js';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  AGENT_EVENTS,
  EVENTS_INGEST_TIMEOUT_MS,
  isTopicApprovedBy,
  isTopicApprovedFrom,
  isTopicPickedBy,
  TOPIC_APPROVED_BY,
  TOPIC_APPROVED_FROM,
  TOPIC_PICKED_BY,
  trackAgentEvent,
  type AgentEvent,
  type AgentEventName,
  type AgentEventProperties,
  type ProductEventDeps,
} from './productEvents.js';
import { recordingLogger } from './recordingLogger.js';
import { startIngestFake } from './telemetryIngestFake.js';
import { readRepoFile } from './workflowSource.js';

const ingest = await startIngestFake();
const refusingIngest = await startIngestFake({ status: 503 });
after(() => Promise.all([ingest.close(), refusingIngest.close()]));

const SERVER_KEY = 'dti_test-server-key';
const COMMIT = '0123456789abcdef0123456789abcdef01234567';
const SENT_AT = new Date('2026-12-18T06:00:00.000Z');

const SENT_BACK: AgentEvent = {
  name: AGENT_EVENTS.assemblySentBack,
  distinctId: 'article-1',
  properties: {
    article_id: 'article-1',
    platform_id: 'peakodds',
    round: 1,
    max_rounds: 2,
    problem_count: 2,
    failed_rules: ['contract', 'picks table'],
  },
};

function deps(host: string, overrides: Partial<ProductEventDeps> = {}): ProductEventDeps {
  return {
    settings: { analyticsHost: host, serverKey: SERVER_KEY, releaseVersion: 'v0.37.0', commitSha: COMMIT },
    now: () => SENT_AT,
    mintEventId: () => '00000000-0000-4000-8000-000000000001',
    log: recordingLogger().log,
    ...overrides,
  };
}

test('an event is posted to the events ingest with the server key, the release and app_source', async () => {
  const before = ingest.received.length;
  await trackAgentEvent(SENT_BACK, deps(ingest.url));

  const [request] = ingest.received.slice(before);
  assert.equal(request.path, '/v1/ingest/events');
  assert.equal(request.headers['x-devteam-key'], SERVER_KEY);
  assert.equal(request.headers['content-type'], 'application/json');
  assert.deepEqual(JSON.parse(request.body), {
    sent_at: '2026-12-18T06:00:00.000Z',
    events: [
      {
        event_id: '00000000-0000-4000-8000-000000000001',
        name: 'assembly_sent_back',
        distinct_id: 'article-1',
        timestamp: '2026-12-18T06:00:00.000Z',
        context: { app_version: 'v0.37.0', commit_sha: COMMIT },
        properties: { ...SENT_BACK.properties, app_source: 'agent' },
      },
    ],
  });
});

test('with no release version the event reports the short commit, as the spans do', async () => {
  const before = ingest.received.length;
  const settings = { analyticsHost: ingest.url, serverKey: SERVER_KEY, releaseVersion: '', commitSha: COMMIT };
  await trackAgentEvent(SENT_BACK, deps(ingest.url, { settings }));

  const [request] = ingest.received.slice(before);
  assert.deepEqual(JSON.parse(request.body).events[0].context, { app_version: '0123456', commit_sha: COMMIT });
});

test('an event that happened before it was sent keeps the moment it happened', async () => {
  const before = ingest.received.length;
  await trackAgentEvent({ ...SENT_BACK, occurredAt: new Date('2026-12-18T05:58:30.000Z') }, deps(ingest.url));

  const { sent_at, events } = JSON.parse(ingest.received.slice(before)[0].body);
  assert.deepEqual([sent_at, events[0].timestamp], ['2026-12-18T06:00:00.000Z', '2026-12-18T05:58:30.000Z']);
});

test('with an empty host or server key nothing is sent and nothing is logged', async () => {
  const logger = recordingLogger();
  const fetchCalls: unknown[] = [];
  const fetchSpy: typeof fetch = async (...args) => {
    fetchCalls.push(args);
    return new Response('{}');
  };
  const empty = [
    { analyticsHost: '', serverKey: SERVER_KEY, releaseVersion: '', commitSha: '' },
    { analyticsHost: ingest.url, serverKey: '', releaseVersion: '', commitSha: '' },
  ];
  for (const settings of empty) {
    await trackAgentEvent(SENT_BACK, { settings, fetch: fetchSpy, log: logger.log });
  }
  assert.deepEqual(fetchCalls, []);
  assert.deepEqual(logger.lines, []);
});

test('a refused event is one warn line with the status and is dropped, never thrown', async () => {
  const logger = recordingLogger();
  await trackAgentEvent(SENT_BACK, deps(refusingIngest.url, { log: logger.log }));

  assert.equal(refusingIngest.received.length, 1, 'sent once, not retried');
  assert.deepEqual(logger.lines, [
    {
      level: 'warn',
      message: 'analytics event dropped',
      fields: {
        operation: 'track_event',
        event: 'assembly_sent_back',
        article_id: 'article-1',
        platform_id: 'peakodds',
        duration_ms: 0,
        outcome: 'refused',
        status_code: 503,
        response_body: '{}',
      },
    },
  ]);
});

test('a request is bounded by the events timeout, and a timeout is a warn line, never thrown', async () => {
  const logger = recordingLogger();
  const signals: Array<AbortSignal | null | undefined> = [];
  const timingOut: typeof fetch = async (_url, init) => {
    signals.push(init?.signal);
    throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
  };
  await trackAgentEvent(SENT_BACK, deps(ingest.url, { fetch: timingOut, log: logger.log }));

  assert.ok(signals[0] instanceof AbortSignal, 'the request carries an abort signal');
  assert.equal(logger.lines.length, 1);
  assert.equal(logger.lines[0].level, 'warn');
  assert.equal(logger.lines[0].fields.outcome, 'timeout');
  assert.equal(logger.lines[0].fields.timeout_ms, EVENTS_INGEST_TIMEOUT_MS);
});

test('an unreachable host is a warn line naming the error, never thrown', async () => {
  const logger = recordingLogger();
  const failing: typeof fetch = async () => {
    throw new TypeError('fetch failed');
  };
  await trackAgentEvent(SENT_BACK, deps(ingest.url, { fetch: failing, log: logger.log }));

  assert.equal(logger.lines.length, 1);
  assert.equal(logger.lines[0].fields.outcome, 'failed');
  assert.equal(logger.lines[0].fields.error, 'fetch failed');
});

// Taxonomy parity: every AGENT_EVENTS entry has a section under `## Events` in
// apps/agent/docs/analytics-events.md listing its properties, and every
// documented event is in the map.

const DOC_PATH = 'apps/agent/docs/analytics-events.md';

/** The `### ` event headings in the doc's `## Events` section, each with the properties its table lists. */
function documentedEvents(doc: string): Map<string, string[]> {
  const section = /^## Events\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(doc);
  assert.ok(section, `no \`## Events\` section in ${DOC_PATH}`);
  const events = new Map<string, string[]>();
  for (const block of section[1].split(/^### /m).slice(1)) {
    const [heading, ...body] = block.split('\n');
    const properties = body.flatMap((line) => /^\| `([a-z_]+)` \|/.exec(line)?.[1] ?? []);
    events.set(heading.replace(/`/g, '').trim(), properties);
  }
  return events;
}

/** The properties each event is sent with, app_source included; the type holds each name to AgentEventProperties. */
const EVENT_PROPERTIES = {
  [AGENT_EVENTS.assemblySentBack]: [
    'article_id',
    'platform_id',
    'round',
    'max_rounds',
    'problem_count',
    'failed_rules',
    'app_source',
  ],
  [AGENT_EVENTS.articleAssembledAfterSendBack]: ['article_id', 'platform_id', 'send_back_rounds', 'app_source'],
  [AGENT_EVENTS.articleApprovalDecided]: [
    'article_id',
    'platform_id',
    'decision',
    'review_passed',
    'edits',
    'graphic_edits',
    'edits_refused',
    'graphic_edits_refused',
    'reasons',
    'daily_auto',
    'app_source',
  ],
  [AGENT_EVENTS.dailyAutoTopicEnabled]: [
    'platform_id',
    'articles_per_day',
    'scout_interval_hours',
    'worker_enabled',
    'app_source',
  ],
  [AGENT_EVENTS.dailyArticleScheduled]: [
    'platform_id',
    'article_id',
    'edition_id',
    'post_type',
    'picked_by',
    'app_source',
  ],
  [AGENT_EVENTS.dailyArticlePublished]: ['platform_id', 'article_id', 'edition_id', 'post_type', 'app_source'],
  [AGENT_EVENTS.scoutRunCompleted]: [
    'scout_run_id',
    'platform_id',
    'edition_id',
    'topics_found',
    'duration_ms',
    'searches_web_access',
    'searches_searxng',
    'recent_period_searches',
    'recent_period_fallbacks',
    'app_source',
  ],
  [AGENT_EVENTS.topicApproved]: [
    'topic_id',
    'article_id',
    'platform_id',
    'edition_id',
    'post_type',
    'scout_run_id',
    'approved_by',
    'from',
    'app_source',
  ],
  [AGENT_EVENTS.articleImageStageStarted]: ['article_id', 'platform_id', 'app_source'],
  [AGENT_EVENTS.heroImageFound]: ['article_id', 'platform_id', 'searches', 'photos_considered', 'duration_ms', 'app_source'],
  [AGENT_EVENTS.researchStarted]: ['article_id', 'platform_id', 'edition_id', 'post_type', 'app_source'],
  [AGENT_EVENTS.researchEvidenceAccepted]: [
    'article_id',
    'platform_id',
    'edition_id',
    'post_type',
    'facts',
    'products',
    'second_sweep',
    'duration_ms',
    'app_source',
  ],
  [AGENT_EVENTS.puntergangArticleWritten]: ['article_id', 'platform_id', 'edition_id', 'post_type', 'words', 'app_source'],
  [AGENT_EVENTS.puntergangArticlePublished]: [
    'article_id',
    'platform_id',
    'edition_id',
    'post_type',
    'daily_auto',
    'app_source',
  ],
  [AGENT_EVENTS.researchFactsFound]: [
    'article_id',
    'platform_id',
    'edition_id',
    'post_type',
    'stage',
    'engine',
    'recorded',
    'refused',
    'refused_unread_source',
    'refused_limit_reached',
    'app_source',
  ],
  [AGENT_EVENTS.dealRebuildDispatched]: ['platform_id', 'reason', 'app_source'],
  [AGENT_EVENTS.dealPublished]: ['platform_id', 'deal_id', 'retailer_id', 'category_slug', 'has_was_price', 'app_source'],
  [AGENT_EVENTS.dealRefused]: ['platform_id', 'retailer_id', 'check', 'failed_checks', 'app_source'],
  [AGENT_EVENTS.dealTakenDown]: ['platform_id', 'deal_id', 'reason', 'app_source'],
} satisfies { [Name in AgentEventName]: readonly (keyof AgentEventProperties[Name] | 'app_source')[] };

/** Where AGENT_EVENTS and the doc disagree: a missing section, an undocumented event, or different properties. */
function taxonomyDrift(doc: string): string[] {
  const documented = documentedEvents(doc);
  const names: string[] = Object.values(AGENT_EVENTS);
  const sorted = (list: readonly string[] = []) => [...list].sort().join(', ');
  return [
    ...names.filter((name) => !documented.has(name)).map((name) => `${name} is in AGENT_EVENTS but has no section in the doc`),
    ...[...documented.keys()].filter((name) => !names.includes(name)).map((name) => `${name} is documented but not in AGENT_EVENTS`),
    ...names
      .filter((name) => documented.has(name))
      .filter((name) => sorted(documented.get(name)) !== sorted(EVENT_PROPERTIES[name as AgentEventName]))
      .map((name) => `${name} documents properties [${sorted(documented.get(name))}], not [${sorted(EVENT_PROPERTIES[name as AgentEventName])}]`),
  ];
}

test('only the picker or the waiting order picks a topic', () => {
  for (const by of TOPIC_PICKED_BY) assert.equal(isTopicPickedBy(by), true, by);
  for (const value of ['operator', 'Agent', '', null, undefined]) assert.equal(isTopicPickedBy(value), false, String(value));
});

test('a topic is approved only by a person or the autopilot, from a suggestion or a draft', () => {
  for (const by of TOPIC_APPROVED_BY) assert.equal(isTopicApprovedBy(by), true, by);
  for (const value of ['agent', 'Person', '', null, undefined]) assert.equal(isTopicApprovedBy(value), false, String(value));
  for (const from of TOPIC_APPROVED_FROM) assert.equal(isTopicApprovedFrom(from), true, from);
  for (const value of ['approved', 'Draft', '', null, undefined]) assert.equal(isTopicApprovedFrom(value), false, String(value));
});

test('every event in AGENT_EVENTS is documented with its properties, and every documented event is in AGENT_EVENTS', () => {
  assert.deepEqual(taxonomyDrift(readRepoFile(DOC_PATH)), []);
});

test('an undocumented event, a stale doc section or a property mismatch is caught', () => {
  const doc = [
    '# Agent analytics events',
    '## Events',
    '### `assembly_sent_back`',
    '| Property | Value |',
    '| --- | --- |',
    '| `article_id` | the id |',
    '### `article_published`',
    '## Elsewhere',
    '### `article_assembled_after_send_back`',
  ].join('\n');
  // Only the drift about the events this sample doc covers; the map's other events are missing from it too.
  const covered = ['assembly_sent_back', 'article_published', 'article_assembled_after_send_back'];
  const drift = taxonomyDrift(doc).filter((line) => covered.includes(line.split(' ')[0]));
  assert.deepEqual(drift, [
    'article_assembled_after_send_back is in AGENT_EVENTS but has no section in the doc',
    'article_published is documented but not in AGENT_EVENTS',
    'assembly_sent_back documents properties [article_id], not [app_source, article_id, failed_rules, max_rounds, platform_id, problem_count, round]',
  ]);
});
