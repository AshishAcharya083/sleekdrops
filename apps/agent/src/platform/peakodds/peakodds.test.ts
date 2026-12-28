import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  LICENSED_BOOKMAKER_DOMAINS,
  OFFSHORE_BOOKMAKER_DOMAINS,
  PEAKODDS_PLATFORM_ID,
  peakoddsSeed,
} from './index.js';
import { BOOKMAKER_DOMAINS_BY_NAME, bookmakerDomainsForName, PEAKODDS_BOOKMAKER_RULES } from './phrases.js';
import {
  PEAKODDS_POST_TYPES,
  PEAKODDS_SHAPES,
  PICKS_TABLE_COLUMNS,
  PUNTERGANG_GUIDE_SHAPES,
  PUNTERGANG_MYTH_BUSTER_SHAPE,
} from './formats.js';
import { PUNTERGANG_VOICES } from './voice.js';
import {
  AU_FOOTER,
  BETSTOP,
  GAMBLER_800,
  GAMBLING_HELP_ONLINE,
  GAMCARE,
  GLOBAL_FOOTER,
  NCPG_HELPLINE,
  NZ_GAMBLING_HELPLINE,
} from './footers.js';
import { promptContextFromSeed } from '../../agents/context.js';
import { getPostTypes, shapeById } from '../../content/catalogue.js';
import { complianceReport } from '../../content/compliance.js';
import { bylineFor, voiceFor, voicesFor } from '../../content/contract.js';
import { KEY_TAKEAWAYS, opensWithTakeaways } from '../../content/readability.js';
import { shapesForPostType } from '../../content/shapes.js';
import type { AgentId } from '../types.js';

const { platform, editions } = peakoddsSeed;
const RACING = /\b(?:horse|greyhound|harness|thoroughbred|trots?|pacing|race ?meeting|racing|melbourne cup|caulfield|cox plate)\b/i;

test('PeakOdds is a betting-monetised platform that blocks racing', () => {
  assert.equal(platform.id, PEAKODDS_PLATFORM_ID);
  assert.equal(platform.monetisation, 'betting');
  assert.deepEqual(platform.blockedTopics, ['racing']);
  assert.deepEqual(platform.postTypes, ['article', 'guide', 'preview']);
  assert.ok(platform.categories.length >= 5);
  assert.ok(!platform.categories.some((c) => RACING.test(c)), 'a racing category');
});

test('two editions: Australia in Sydney time, and a neutral Global one with no currency', () => {
  assert.deepEqual(
    editions.map(({ id, timeZone, currency, locale }) => ({ id, timeZone, currency, locale })),
    [
      { id: 'au', timeZone: 'Australia/Sydney', currency: 'AUD', locale: 'en-AU' },
      { id: 'global', timeZone: 'UTC', currency: null, locale: 'en-GB' },
    ],
  );
  assert.equal(editions[0].complianceFooter, AU_FOOTER);
  assert.equal(editions[1].complianceFooter, GLOBAL_FOOTER);
  for (const edition of editions) {
    assert.ok(edition.scoutQueries.length > 0, `${edition.id} has no scout queries`);
    assert.doesNotThrow(() => new Intl.DateTimeFormat(edition.locale, { timeZone: edition.timeZone }));
  }
});

test('the editions match the PeakOdds site: Australia in Sydney time, and Global in UTC', () => {
  // The same literals as apps/peakodds/src/data/editions.test.ts.
  assert.deepEqual(
    editions.map(({ id, name, timeZone, locale }) => ({ id, name, timeZone, locale })),
    [
      { id: 'au', name: 'Australia', timeZone: 'Australia/Sydney', locale: 'en-AU' },
      { id: 'global', name: 'Global', timeZone: 'UTC', locale: 'en-GB' },
    ],
  );
});

test('the platform id matches the id the PeakOdds site build filters its posts by', () => {
  // The same literal as apps/peakodds/src/lib/content-source.test.ts.
  assert.equal(PEAKODDS_PLATFORM_ID, 'peakodds');
});

test('the picks table columns match the header the PeakOdds site recognises', () => {
  // The same literal as the header in apps/peakodds/src/lib/picks.test.ts.
  assert.deepEqual(PICKS_TABLE_COLUMNS, ['Market', 'Selection', 'Indicative odds (decimal)', 'As at']);
});

test('the categories match the sports the PeakOdds site gives a page', () => {
  // The same literals as apps/peakodds/src/data/site.test.ts.
  assert.deepEqual(platform.categories, [
    'AFL',
    'NRL',
    'Cricket',
    'Football',
    'Rugby Union',
    'Basketball',
    'Tennis',
    'Golf',
    'NFL',
    'Combat Sports',
  ]);
});

test('no scout query, platform or edition, goes looking for racing', () => {
  for (const query of [...platform.scoutQueries, ...editions.flatMap((e) => e.scoutQueries)]) {
    assert.ok(!RACING.test(query), `racing scout query: ${query}`);
  }
});

test('the excluded formats are nowhere in the scout queries', () => {
  const EXCLUDED = /\b(?:bookmaker reviews?|best betting sites?|promo codes?|calculators?|futures|market movers?|same game multi|sgm)\b/i;
  for (const query of [...platform.scoutQueries, ...editions.flatMap((e) => e.scoutQueries)]) {
    assert.ok(!EXCLUDED.test(query), `excluded format in scout query: ${query}`);
  }
});

test('blocked link domains are bare hostnames covering the major bookmakers', () => {
  for (const domain of platform.blockedLinkDomains) {
    assert.match(domain, /^(?:[a-z0-9-]+\.)+[a-z]{2,}$/, `${domain} is not a bare hostname`);
    assert.ok(!domain.startsWith('www.'), `${domain} carries www.`);
  }
  assert.equal(new Set(platform.blockedLinkDomains).size, platform.blockedLinkDomains.length, 'duplicate domain');
  for (const bookmaker of ['sportsbet.com.au', 'tab.com.au', 'ladbrokes.com.au', 'bet365.com', 'draftkings.com', 'stake.com']) {
    assert.ok(platform.blockedLinkDomains.includes(bookmaker), `${bookmaker} is not blocked`);
  }
});

test('the editorial rules cover every rule on the card', () => {
  const rules = platform.editorialRules;
  for (const [rule, pattern] of [
    ['18+', /18\+/],
    ['a bookmaker only as the text of an editor-attached /go/ link', /A bookmaker appears only as the link text of a \/go\/ link editors attached/],
    ['no bookmaker recommended, ranked or linked directly', /never recommended, ranked or described as the\s+place to bet, never linked directly/],
    ['no inducements', /No inducements/],
    ['no offshore or unlicensed operators', /offshore or unlicensed/],
    ['never framed as income', /never framed as income/],
    ['no certainty language', /No certainty language/],
    ['nothing aimed at minors', /under 18/],
    ['decimal odds with a timestamp', /decimal odds .* with the time they were seen/s],
    ['explicit time zone', /explicit time\s+zone/],
    ['subject to change', /subject to change/],
    ['prices only from odds-comparison or news sources', /odds-comparison or news sources/],
    ['bookmaker-only prices omitted', /only a bookmaker's page shows is left out/],
  ] as const) {
    assert.match(rules, pattern, rule);
  }
});

test('the domains split into licensed and offshore operators, and every one is blocked', () => {
  assert.deepEqual(platform.blockedLinkDomains, [...LICENSED_BOOKMAKER_DOMAINS, ...OFFSHORE_BOOKMAKER_DOMAINS]);
  const offshore = new Set<string>(OFFSHORE_BOOKMAKER_DOMAINS);
  assert.ok(!LICENSED_BOOKMAKER_DOMAINS.some((domain) => offshore.has(domain)), 'a domain in both groups');
  for (const domain of ['stake.com', '1xbet.com', 'bovada.lv', 'pinnacle.com']) assert.ok(offshore.has(domain), domain);
  for (const domain of ['bet365.com.au', 'tab.com.au', 'sportsbet.com.au', 'draftkings.com']) {
    assert.ok(!offshore.has(domain), domain);
  }
});

test('every bookmaker brand the rule catches maps to its own blocked domains', () => {
  for (const [name, domains] of Object.entries(BOOKMAKER_DOMAINS_BY_NAME)) {
    assert.ok(domains.length > 0, `${name} has no domain`);
    for (const domain of domains) assert.ok(platform.blockedLinkDomains.includes(domain), `${domain} is not blocked`);
    assert.ok(
      PEAKODDS_BOOKMAKER_RULES.some((rule) => new RegExp(rule.pattern.source, rule.pattern.flags).test(`at ${name} today`)),
      `${name} is not caught by the bookmaker rule`,
    );
  }
});

test('a brand is looked up the way the rule matches it', () => {
  assert.deepEqual(bookmakerDomainsForName('bet365'), ['bet365.com.au', 'bet365.com']);
  assert.deepEqual(bookmakerDomainsForName('BET365'), ['bet365.com.au', 'bet365.com']);
  assert.deepEqual(bookmakerDomainsForName('TAB'), ['tab.com.au', 'tab.co.nz']);
  for (const spelling of ['Paddy Power', 'Paddy-Power', 'PaddyPower']) {
    assert.deepEqual(bookmakerDomainsForName(spelling), ['paddypower.com'], spelling);
  }
  assert.deepEqual(bookmakerDomainsForName('Sportsbet'), ['sportsbet.com.au']);
  assert.deepEqual(bookmakerDomainsForName('Oddschecker'), []);
});

test('the brand text owns up to affiliate links without promising offers', () => {
  const brand = platform.brandText.replace(/\s+/g, ' ');
  assert.match(brand, /independent editorial/);
  assert.match(brand, /Some links to betting apps are affiliate links PunterGang may earn from/);
  assert.match(brand, /no pick, price or opinion is chosen because of them/);
  assert.doesNotMatch(brand, /no bookmaker money|no affiliate/i);
  assert.doesNotMatch(brand, /sign-up|offers?|promotions?|bonus/i);
});

test('the review, edit and assembly goals keep an editor-attached bookmaker link and nothing else', () => {
  for (const id of ['seo_review', 'edit', 'assemble'] as const) {
    assert.match(platform.agentGoals[id] ?? '', /\/go\/ link editors attached to that bookmaker/, id);
  }
  assert.match(platform.agentGoals.assemble ?? '', /offshore operator/);
});

test('every agent goal is keyed by a real agent id', () => {
  const AGENTS: AgentId[] = ['scout', 'research', 'keyword', 'angle', 'outline', 'write', 'seo_review', 'edit', 'assemble', 'image'];
  for (const [id, goal] of Object.entries(platform.agentGoals)) {
    assert.ok(AGENTS.includes(id as AgentId), `unknown agent id ${id}`);
    assert.ok(goal && goal.trim().length > 20, `${id} goal is empty`);
  }
  assert.deepEqual(Object.keys(platform.agentGoals).sort(), [...AGENTS].sort());
});

test('the publish target names environment variables, and rebuilds by its own repository dispatch', () => {
  assert.deepEqual(platform.publishTarget, {
    githubRepoEnv: 'PEAKODDS_GITHUB_REPO',
    siteUrlEnv: 'PEAKODDS_SITE_URL',
    rebuildHookEnv: null,
    dispatchEventType: 'peakodds-content-updated',
  });
});

// ------------------------------------------------------------------ formats

test('preview is the post type PeakOdds adds', () => {
  assert.deepEqual(
    PEAKODDS_POST_TYPES.map((t) => t.id),
    ['preview'],
  );
  assert.match(PEAKODDS_POST_TYPES[0].description, /^tips for an upcoming fixture/);
});

test('every selected shape is one of PunterGang\'s own, and none is a SleekDrops shopping shape', () => {
  assert.deepEqual(
    platform.articleShapes,
    [...PEAKODDS_SHAPES, ...PUNTERGANG_GUIDE_SHAPES, PUNTERGANG_MYTH_BUSTER_SHAPE].map((s) => s.id),
  );
  for (const id of platform.articleShapes) assert.ok(shapeById(id), `${id} is in no catalogue`);
  for (const id of ['question-led', 'segmented-buyers', 'verdict-first']) {
    assert.ok(!platform.articleShapes.includes(id), `${id} is offered to PunterGang`);
  }
});

const BUYER_WORDING = /\b(?:buy(?:s|er|ers|ing)?|product|products|shopp(?:er|ers|ing)|purchase|contenders?|retail(?:er)?|where to buy|amazon)\b/i;

test('guides and explainers take PunterGang shapes, every guide shape opening with Key takeaways, and carry no buyer wording', () => {
  const ctx = promptContextFromSeed(peakoddsSeed, 'au');
  for (const postType of ['article', 'guide']) {
    const offered = shapesForPostType(ctx.platform, postType);
    assert.deepEqual(
      offered.map((s) => s.id),
      [...PUNTERGANG_GUIDE_SHAPES, PUNTERGANG_MYTH_BUSTER_SHAPE].filter((s) => s.postTypes.includes(postType)).map((s) => s.id),
      postType,
    );
    for (const shape of offered) {
      if (shape.id !== PUNTERGANG_MYTH_BUSTER_SHAPE.id) {
        assert.equal(shape.sections[0].kind, KEY_TAKEAWAYS.kind, `${shape.id} does not open with the takeaways`);
        assert.equal(shape.sections[0].label, KEY_TAKEAWAYS.heading);
        assert.match(shape.openingStyle, /"Key takeaways" box, the key-takeaways graphic/);
      }
      assert.match(shape.openingStyle, /site appends/, `${shape.id} would ask the model for the footer`);
      const wording = [shape.description, shape.name, shape.openingStyle, ...shape.sections.flatMap((s) => [s.label, s.purpose])];
      assert.doesNotMatch(wording.join('\n'), BUYER_WORDING, `${shape.id} speaks to a buyer`);
    }
  }
  for (const type of getPostTypes(ctx.platform)) {
    assert.doesNotMatch(type.description, BUYER_WORDING, `the ${type.id} post type speaks to a buyer`);
  }
});

test('the myth-busting explainer answers first, works the maths, closes on a bet-or-pass call, and carries no picks table or footer', () => {
  const shape = shapeById('myth-buster');
  assert.ok(shape, 'myth-buster is in the catalogue');
  assert.deepEqual(shape.postTypes, ['article', 'guide']);
  assert.deepEqual(
    shape.sections.map((s) => [s.kind, s.label, s.required]),
    [
      ['short-answer', 'The short answer', true],
      ['worked-example', 'The worked example', true],
      ['what-it-means', 'What this means for you', true],
      ['faq', 'Questions punters ask', true],
      ['bet-call', 'Bet or pass', true],
    ],
  );
  assert.deepEqual(shape.sections.filter((s) => s.carriesAnswer).map((s) => s.kind), ['short-answer']);
  assert.equal(shape.faq, 'required');
  assert.match(shape.sections[1].purpose, /real example: an indicative decimal price .* with the time it was seen/);
  assert.match(shape.sections[3].purpose, /real question ending in "\?"/);
  assert.match(shape.openingStyle, /Every figure in the piece is either arithmetic worked on the page or comes from a\s+dated source in the dossier/);
  assert.match(shape.openingStyle, /never promise a way to win, profit or beat the bookmaker/);
  assert.match(shape.openingStyle, /site appends/);
  assert.ok(!opensWithTakeaways(shape), 'the short answer comes first, not Key takeaways');
});

test('every PunterGang article and guide shape closes on a hedged bet-or-pass call', () => {
  for (const shape of [...PUNTERGANG_GUIDE_SHAPES, PUNTERGANG_MYTH_BUSTER_SHAPE]) {
    const last = shape.sections.at(-1);
    assert.deepEqual([last?.kind, last?.slot, last?.required], ['bet-call', 'close', true], shape.id);
    assert.match(last?.purpose ?? '', /hedged lean .* or an explicit pass, with the reason/, shape.id);
    assert.match(last?.purpose ?? '', /Never a certainty, a stake size or a multi\./, shape.id);
    assert.match(last?.purpose ?? '', /no betting market at all says so here in one sentence and makes no call/, shape.id);
  }
});

test('PunterGang writes in its own voice, under the editorial team byline', () => {
  const voices = voicesFor(platform);
  assert.deepEqual(voices, PUNTERGANG_VOICES);
  assert.equal(voices.length, 1);
  for (const category of platform.categories) {
    assert.equal(bylineFor(voiceFor(platform, 'value', category), platform.bylineName), 'PunterGang Editorial Team');
  }
  const { specimen } = voices[0].voice;
  assert.doesNotMatch(specimen, /[$£€]|A\$/, 'the specimen quotes a currency amount');
  const ctx = promptContextFromSeed(peakoddsSeed, 'au');
  assert.deepEqual(complianceReport(specimen, ctx), [], 'the specimen breaks the editorial rules it is matched against');
});

test('every preview layout carries summary bullets, the picks table, reasoning and a verdict - and no footer', () => {
  for (const shape of PEAKODDS_SHAPES) {
    assert.deepEqual(shape.postTypes, ['preview'], shape.id);
    assert.match(shape.id, /^[a-z0-9]+(-[a-z0-9]+)*$/);
    assert.ok(shape.description.trim().length > 20, `${shape.id} has no description`);
    const kinds = shape.sections.map((s) => s.kind);
    for (const kind of ['summary', 'picks-table', 'verdict']) assert.ok(kinds.includes(kind), `${shape.id} lacks ${kind}`);
    assert.ok(
      shape.sections.some((s) => s.repeats && s.required),
      `${shape.id} has no per-pick reasoning section`,
    );
    const table = shape.sections.find((s) => s.kind === 'picks-table')!;
    assert.ok(table.purpose.includes(PICKS_TABLE_COLUMNS.join(' | ')), `${shape.id} picks table columns`);
    assert.match(table.purpose, /No bookmaker column, no stake or unit column/);
    assert.equal(shape.sections.at(-1)?.kind, 'verdict', `${shape.id} does not close on the verdict`);
    assert.ok(!kinds.some((k) => /responsible|footer|helpline/.test(k)), `${shape.id} asks the model for the footer`);
    assert.match(shape.openingStyle, /site appends/);
  }
});

// ------------------------------------------------------------------ footers

test('the AU footer carries the national message, Gambling Help Online and BetStop', () => {
  assert.match(AU_FOOTER, /18\+/);
  assert.match(AU_FOOTER, /Chances are you're about to lose\./);
  assert.match(
    AU_FOOTER,
    /For free and confidential support call 1800 858 858 or visit gamblinghelponline\.org\.au\./,
  );
  assert.ok(AU_FOOTER.includes(BETSTOP.url));
  assert.match(AU_FOOTER, /subject to change/);
});

test('the Global footer never assumes betting is legal where the reader is', () => {
  assert.match(GLOBAL_FOOTER, /18\+ \(21\+ where local law requires\)/);
  assert.match(GLOBAL_FOOTER, /Betting is illegal or restricted in some places, check your local law/);
  assert.ok(GLOBAL_FOOTER.includes(GAMCARE.phone));
  assert.ok(GLOBAL_FOOTER.includes(NCPG_HELPLINE.phone));
  assert.ok(GLOBAL_FOOTER.includes('1-800-GAMBLER'));
  assert.ok(GLOBAL_FOOTER.includes(NZ_GAMBLING_HELPLINE.phone));
  assert.match(GLOBAL_FOOTER, /local gambling support service/);
  assert.match(GLOBAL_FOOTER, /subject to change/);
  assert.doesNotMatch(GLOBAL_FOOTER, /[$£€]\s?\d/, 'a currency amount in the Global footer');
});

test('every helpline records the official page it was verified against', () => {
  for (const helpline of [GAMBLING_HELP_ONLINE, BETSTOP, GAMCARE, NCPG_HELPLINE, GAMBLER_800, NZ_GAMBLING_HELPLINE]) {
    assert.match(helpline.source, /^https:\/\//, `${helpline.name} has no source`);
    assert.match(helpline.verified, /^\d{4}-\d{2}-\d{2}$/, `${helpline.name} has no verified date`);
    assert.equal(new URL(helpline.source).hostname, new URL(helpline.url).hostname, `${helpline.name} source is off-site`);
  }
});
