import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keywordGaps } from './keywordCoverage.js';

const PLAN = {
  primaryKeyword: 'rodriguez vs garcia prediction',
  secondaryKeywords: ['ufc dallas odds', 'rodriguez vs garcia tips'],
};

const COVERED = `Our Rodriguez v Garcia prediction leans Garcia: the fight is closer than the prices say.

| Market | Selection |
| --- | --- |
| Winner | Garcia |

## Rodriguez vs Garcia predictions: where the fight is won

The UFC Dallas odds have Garcia drifting, and these tips for Rodriguez vs Garcia follow the wrestling.`;

test('a draft carrying its planned keywords in plural, reordered or abbreviated form has no gaps', () => {
  assert.deepEqual(keywordGaps(PLAN, { seoTitle: 'Rodriguez vs Garcia Predictions: UFC Dallas, 16 Jan', body: COVERED }), []);
});

test('a primary keyword missing from the title, the opening and every H2 is three high-severity gaps', () => {
  const gaps = keywordGaps(PLAN, {
    seoTitle: 'UFC Dallas: who wins on Saturday',
    body: '## The undercard\n\nGarcia has the reach.\n\nRodriguez vs Garcia prediction: Garcia, and UFC Dallas odds agree. Rodriguez vs Garcia tips follow.',
  });
  assert.deepEqual(
    gaps.map((gap) => [gap.kind, gap.placement, gap.severity, gap.keyword]),
    [
      ['primary', 'SEO title', 'high', 'rodriguez vs garcia prediction'],
      ['primary', 'first paragraph', 'high', 'rodriguez vs garcia prediction'],
      ['primary', 'H2 headings', 'high', 'rodriguez vs garcia prediction'],
    ],
  );
  assert.ok(gaps.every((gap) => gap.reason.length > 0 && gap.belongsIn.length > 0));
});

test('the first paragraph is the first block of prose, not a table or a heading before it', () => {
  const body = `| Market | Selection |\n| --- | --- |\n| Winner | Rodriguez vs Garcia prediction |\n\n## Rodriguez vs Garcia prediction\n\nGarcia by decision. UFC Dallas odds, tips: rodriguez vs garcia tips.`;
  const gaps = keywordGaps(PLAN, { seoTitle: 'Rodriguez vs Garcia prediction', body });
  assert.deepEqual(gaps.map((gap) => gap.placement), ['first paragraph']);
});

test('the Key takeaways list a guide opens with is not its first paragraph', () => {
  const takeaways = '## Key takeaways\n\n- Garcia has the reach.\n- The fight is at UFC Dallas.\n\n- Odds are indicative.';
  const opening = 'Our Rodriguez vs Garcia prediction is Garcia by decision.';
  const heading = '## Rodriguez vs Garcia prediction: the case for Garcia\n\nGarcia has the reach.';
  const placements = (body: string) =>
    keywordGaps({ ...PLAN, secondaryKeywords: [] }, { seoTitle: 'Rodriguez vs Garcia prediction', body }).map(
      (gap) => gap.placement,
    );

  assert.deepEqual(placements(`${takeaways}\n\n${opening}\n\n${heading}`), []);
  assert.deepEqual(placements(`${takeaways}\n\nGarcia by decision.\n\n${opening}\n\n${heading}`), ['first paragraph']);
});

test('a graphic block a guide opens with is not its first paragraph', () => {
  const takeaways = '```graphic\n{"type": "key-takeaways", "title": "Key takeaways", "data": {"points": ["Garcia has the reach."]}}\n```';
  const heading = '## Rodriguez vs Garcia prediction: the case for Garcia\n\nGarcia has the reach.';
  const placements = (body: string) =>
    keywordGaps({ ...PLAN, secondaryKeywords: [] }, { seoTitle: 'Rodriguez vs Garcia prediction', body }).map(
      (gap) => gap.placement,
    );

  assert.deepEqual(placements(`${takeaways}\n\nOur Rodriguez vs Garcia prediction is Garcia by decision.\n\n${heading}`), []);
  assert.deepEqual(placements(`${takeaways}\n\nGarcia by decision.\n\n${heading}`), ['first paragraph']);
});

test('a secondary keyword absent from the body is a medium-severity gap, filed once', () => {
  const gaps = keywordGaps(
    { ...PLAN, secondaryKeywords: ['ufc dallas odds', 'UFC Dallas odds', 'garcia reach advantage', ''] },
    { seoTitle: 'Rodriguez vs Garcia prediction', body: COVERED },
  );
  assert.deepEqual(
    gaps.map((gap) => [gap.kind, gap.placement, gap.severity, gap.keyword]),
    [['secondary', 'body', 'medium', 'garcia reach advantage']],
  );
});

test('a keyword whose words are only scattered across the draft is a gap, not a match', () => {
  const body = `Our Rodriguez v Garcia prediction leans Garcia.

## Rodriguez vs Garcia predictions: where the fight is won

Garcia wins the wrestling exchanges, which is why these tips favour him over a Rodriguez who fades late in fights in Dallas.

## UFC Dallas odds

The odds have Garcia drifting.`;
  const gaps = keywordGaps(PLAN, { seoTitle: 'Rodriguez vs Garcia prediction', body });
  assert.deepEqual(
    gaps.map((gap) => [gap.kind, gap.keyword]),
    [['secondary', 'rodriguez vs garcia tips']],
  );
});

test('with no keyword plan, or an empty primary keyword, there is nothing to check', () => {
  assert.deepEqual(keywordGaps(null, { seoTitle: '', body: '' }), []);
  assert.deepEqual(keywordGaps({ primaryKeyword: '  ', secondaryKeywords: [] }, { seoTitle: '', body: '' }), []);
});
