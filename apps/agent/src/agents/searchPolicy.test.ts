// Which stages open the web and which may add what they find to the research,
// asserted against the agents themselves.
//
// The rule is editorial. Every stage searches, with the same rules and budget,
// so a stale price or spec can be caught wherever it turns up. A specific
// still reaches a published page only from the research: the outliner, writer
// and editor add a fact they found there through record_fact, from a page they
// read, and every other stage only checks. Nothing in the type system stops a
// new stage forgetting the tool, the rules or the source discipline, or a
// checking stage being handed record_fact, so this does.
import '../lib/testOffline.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const AGENTS_DIR = dirname(fileURLToPath(import.meta.url));

/** The stages that may add a fact they found to the research, and why each one is trusted with it. */
const MAY_RECORD_FACTS: Readonly<Record<string, string>> = {
  'outliner.ts': 'plans which facts the piece rests on, so it may fill a gap the research left',
  'writer.ts': 'writes every specific, so it may add a current one the research lacks',
  'editor.ts': 'fixes a claim review found unsupported, so it may add the source that supports it',
};

/**
 * Agents that ask a model something but are no fact stage, and why they do not
 * search. Each judges material it was handed and writes no fact into a page.
 */
const DOES_NOT_SEARCH: Readonly<Record<string, string>> = {
  'imageAgent.ts': 'chooses a photo among the image search results it was shown',
  'artDirector.ts': 'imagines and checks a picture for the article it was handed, and writes no fact into the page',
  'topicPicker.ts': 'picks among topics the scout already checked, and writes nothing a reader sees',
  'dealScout.ts': 'describes the one product page it was handed, and its price is proven from that page, never from search',
};

const CALLS_A_MODEL = /\bchat(?:Json)?(?:<[^(]*>)?\(/;
const SEARCH_ENABLED = /\bsearch:\s*true\b/;
const OFFERS_RECORD_FACT = /\brecordFacts:/;

interface AgentSource {
  file: string;
  source: string;
}

/** What is wrong with how one agent searches; empty when nothing is. */
function searchProblems({ file, source }: AgentSource): string[] {
  if (file in DOES_NOT_SEARCH) {
    return SEARCH_ENABLED.test(source) ? [`${file} searches now, so take it off the list of agents that do not`] : [];
  }
  if (!CALLS_A_MODEL.test(source)) return [];
  return [
    SEARCH_ENABLED.test(source)
      ? null
      : `${file} asks a model but never passes search: true. Every stage checks what it says against the live web; ` +
        'one that cannot leaves a stale price or spec for nobody to catch.',
    /verificationRules\(/.test(source)
      ? null
      : `${file} searches without verificationRules(), which tells it what to check and caps it at 8 searches and 5 page reads.`,
    /sourceDiscipline\(|SOURCE_DISCIPLINE/.test(source)
      ? null
      : `${file} searches without the source rules, so nothing stops it treating a competing article as a source.`,
  ].filter((problem): problem is string => problem !== null);
}

/** What is wrong with whether one agent may add a fact it found; empty when nothing is. */
function recordFactProblems({ file, source }: AgentSource): string[] {
  const offered = OFFERS_RECORD_FACT.test(source);
  if (!(file in MAY_RECORD_FACTS)) {
    return offered
      ? [
          `[agent.found-facts] ${file} is offered record_fact. Only ${Object.keys(MAY_RECORD_FACTS).join(', ')} may add a ` +
            'found fact to the research; every other stage searches to check, or a fact nobody planned or wrote around reaches the page.',
        ]
      : [];
  }
  return [
    offered ? null : `[agent.found-facts] ${file} is never offered record_fact, but it ${MAY_RECORD_FACTS[file]}.`,
    /foundFactRules\(/.test(source) ? null : `[agent.found-facts] ${file} is offered record_fact without the rules for using it.`,
  ].filter((problem): problem is string => problem !== null);
}

function agentSources(): AgentSource[] {
  return readdirSync(AGENTS_DIR)
    .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
    .map((file) => ({ file, source: readFileSync(join(AGENTS_DIR, file), 'utf8') }));
}

test('every stage that asks a model opens the web, with the rules, the budget and the source discipline', () => {
  const sources = agentSources();
  const searching = sources.filter(({ file, source }) => CALLS_A_MODEL.test(source) && !(file in DOES_NOT_SEARCH));
  assert.ok(searching.length >= 11, `found only ${searching.map(({ file }) => file).join(', ')}`);
  assert.deepEqual(sources.flatMap(searchProblems), []);
  for (const file of Object.keys(DOES_NOT_SEARCH)) {
    assert.ok(sources.some((agent) => agent.file === file), `${file} is exempt from searching but does not exist`);
  }
});

test('only the outliner, writer and editor are offered record_fact, each with the rules for it', () => {
  const sources = agentSources();
  assert.deepEqual(sources.flatMap(recordFactProblems), []);
  for (const file of Object.keys(MAY_RECORD_FACTS)) {
    assert.ok(sources.some((agent) => agent.file === file), `${file} may record facts but does not exist`);
  }
});

test('a stage that does not search, or searches without its rules, is caught however its call is written', () => {
  const offline = 'const brief = await chatJson<ContentBrief>({ system: sourceDiscipline(ctx.platform), prompt });';
  assert.match(searchProblems({ file: 'newStage.ts', source: offline }).join('\n'), /never passes search: true/);
  const rulesless = 'await chat({ search: true, system: siteContext(ctx), prompt });';
  const [noRules, noDiscipline] = searchProblems({ file: 'newStage.ts', source: rulesless });
  assert.match(noRules, /without verificationRules\(\)/);
  assert.match(noDiscipline, /without the source rules/);
  assert.match(searchProblems({ file: 'imageAgent.ts', source: 'await chatJson({ search: true });' })[0], /searches now/);
});

test('record_fact offered to a checking stage, or withheld from a writing one, is caught', () => {
  assert.match(
    recordFactProblems({ file: 'approver.ts', source: 'chatJson({ search: true, recordFacts: found });' })[0],
    /^\[agent\.found-facts\] approver\.ts is offered record_fact/,
  );
  assert.deepEqual(
    recordFactProblems({ file: 'writer.ts', source: 'chat({ search: true });' }),
    [
      '[agent.found-facts] writer.ts is never offered record_fact, but it writes every specific, so it may add a current one the research lacks.',
      '[agent.found-facts] writer.ts is offered record_fact without the rules for using it.',
    ],
  );
});
