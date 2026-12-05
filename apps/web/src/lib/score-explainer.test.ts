/**
 * The Quick Verdict's score explainer, as the verdict box reads it: honest
 * fallbacks for the reviews that predate the trust fields, and the record
 * printed as it stands when they are there.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { SCORING_SUMMARY, UNVERSIONED_SCORE_NOTE, type ScoreChange } from './methodology.ts';
import {
  HANDS_ON_CRITERIA,
  HANDS_ON_SCORING_SUMMARY,
  RESEARCH_CRITERIA,
  scoreExplainer,
  type ScoreExplainerInput,
} from './score-explainer.ts';
import { PROVENANCE_COPY, SCORE_BAND_IDS } from './trust.ts';

/** A review as the roughly 320 already published carry it: none of the new fields. */
const legacy: ScoreExplainerInput = {
  slug: 'sony-wh-1000xm5-review',
  product: { rating: 4.7 },
  scoreChanges: [],
  author: { name: 'SleekDrops Editorial Team', beat: 'Tech' },
  pubDate: new Date('2025-03-03'),
};

const withProduct = (
  product: Partial<ScoreExplainerInput['product']>,
  extra: Partial<ScoreExplainerInput> = {},
): ScoreExplainerInput => ({ ...legacy, ...extra, product: { ...legacy.product, ...product } });

test('a legacy review falls back to not hands-on and an unversioned method, inventing nothing', () => {
  const view = scoreExplainer(legacy);

  assert.equal(view.score, '4.7');
  assert.equal(view.band.label, 'Excellent');
  assert.equal(view.handsOn, false);
  assert.equal(view.srSummary, 'Research score 4.7 out of 5: Excellent.');
  assert.deepEqual(view.provenance, { id: 'not-hands-on', ...PROVENANCE_COPY['not-hands-on'] });
  assert.deepEqual(view.method, {
    version: undefined,
    statement: 'Scored before we numbered our method.',
    linkText: 'How we score',
    href: '/how-we-rate#bands',
  });
  assert.equal(view.byline.published.iso, '2025-03-03');
  assert.equal(view.byline.updated, undefined);
  assert.equal(view.change, undefined);
  assert.equal(view.subScores, undefined);
  assert.equal(view.explainer.gist, SCORING_SUMMARY);
  assert.deepEqual(view.explainer.paragraphs, [
    RESEARCH_CRITERIA[0],
    `${RESEARCH_CRITERIA[1]} ${UNVERSIONED_SCORE_NOTE}`,
  ]);
});

test('a versioned review names its method, links its changelog entry, and explains the criteria', () => {
  const view = scoreExplainer(withProduct({ methodVersion: '1.0' }));
  assert.deepEqual(view.method, { version: '1.0', label: 'Method v1.0', href: '/how-we-rate#method-v1-0' });
  assert.deepEqual(view.explainer.paragraphs, [...RESEARCH_CRITERIA]);
  assert.equal(view.explainer.methodHref, '/how-we-rate');
  assert.equal(view.explainer.distributionHref, '/how-we-rate#distribution');
});

test('the updated date is shown only when it is a different day from the published one', () => {
  const sameDay = scoreExplainer({ ...legacy, updatedDate: new Date('2025-03-03') });
  assert.equal(sameDay.byline.updated, undefined);

  const sameDayLater = scoreExplainer({ ...legacy, updatedDate: new Date('2025-03-03T23:30:00Z') });
  assert.equal(sameDayLater.byline.updated, undefined);

  const later = scoreExplainer({ ...legacy, updatedDate: new Date('2026-09-28') });
  assert.deepEqual(later.byline.updated, { iso: '2026-09-28', text: 'Sep 28, 2026' });
});

test('a review unit record decides provenance when the product records none', () => {
  const loan = scoreExplainer({ ...legacy, reviewUnit: { acquisition: 'loan' } });
  assert.equal(loan.provenance.id, 'brand-sample');
  assert.equal(loan.handsOn, true);
  assert.equal(loan.srSummary, 'Score 4.7 out of 5: Excellent.');
  // The site-wide scoring summary says nobody here handled the product, so a hands-on review never prints it.
  assert.equal(loan.explainer.gist, HANDS_ON_SCORING_SUMMARY);
  assert.deepEqual(loan.explainer.paragraphs, [HANDS_ON_CRITERIA[0], `${HANDS_ON_CRITERIA[1]} ${UNVERSIONED_SCORE_NOTE}`]);

  const none = scoreExplainer({ ...legacy, reviewUnit: { acquisition: 'none' } });
  assert.equal(none.provenance.id, 'not-hands-on');
});

test('the newest logged score change is "Retested" on a hands-on review and "Re-scored" otherwise', () => {
  const retest: ScoreChange = {
    slug: legacy.slug,
    date: '2026-09-28',
    from: 4.1,
    to: 4.3,
    methodVersion: '1.0',
    reason: 'a firmware update fixed the dropouts.',
  };
  const older: ScoreChange = { ...retest, date: '2026-07-01', from: 3.9, to: 4.1, reason: 'a correction' };

  const retested = scoreExplainer(withProduct({ rating: 4.3, provenance: 'retail' }, { scoreChanges: [retest, older] }));
  assert.deepEqual(retested.change, {
    label: 'Retested',
    date: { iso: '2026-09-28', text: 'Sep 28, 2026' },
    from: '4.1',
    to: '4.3',
    reason: 'A firmware update fixed the dropouts.',
    href: '/how-we-rate#corrections',
  });

  const rescored = scoreExplainer(withProduct({ rating: 4.3 }, { scoreChanges: [{ ...retest, reason: 'Owner reports of hinge cracks' }] }));
  assert.equal(rescored.change?.label, 'Re-scored');
  assert.equal(rescored.change?.reason, 'Owner reports of hinge cracks.');
});

test('a logged score change that does not land on the printed score fails the build', () => {
  const stale: ScoreChange = {
    slug: legacy.slug,
    date: '2026-09-28',
    from: 4.4,
    to: 3.8,
    methodVersion: '1.0',
    reason: 'owner reports of hinge cracks',
  };
  assert.throws(() => scoreExplainer(withProduct({ rating: 4.7 }, { scoreChanges: [stale] })), /moves the score to 3\.8, but the review prints 4\.7/);
});

const headphoneSubScores = [
  { label: 'Noise cancelling', score: 4.6, weight: 0.3 },
  { label: 'Sound', score: 4.4, weight: 0.25 },
  { label: 'Comfort', score: 4.2, weight: 0.2 },
  { label: 'Battery', score: 4.5, weight: 0.15 },
  { label: 'Value', score: 3.8, weight: 0.1 },
];

test('sub-scores render with their weights and a total that says how it meets the headline', () => {
  const view = scoreExplainer(withProduct({ rating: 4.4, subScores: headphoneSubScores }));
  assert.deepEqual(view.subScores?.rows[0], { label: 'Noise cancelling', weight: '30% of score', score: '4.6', percent: 92 });
  assert.equal(view.subScores?.note, 'The weighted total, 4.38, rounds to the 4.4 above.');

  const versioned = scoreExplainer(withProduct({ rating: 4.4, methodVersion: '1.0', subScores: headphoneSubScores }));
  assert.equal(versioned.subScores?.note, 'Weights are set by Method v1.0. The weighted total, 4.38, rounds to the 4.4 above.');

  const offByOne = scoreExplainer(
    withProduct({
      rating: 4.4,
      subScores: [
        { label: 'A', score: 4.3, weight: 0.5 },
        { label: 'B', score: 4.4, weight: 0.5 },
      ],
    }),
  );
  assert.match(offByOne.subScores?.note ?? '', /4\.35, is within 0\.05 of the 4\.4 above/);
});

test('the scale prints the ranges /how-we-rate publishes and marks only this review\'s band', () => {
  const { scale } = scoreExplainer(withProduct({ rating: 4.4 })).explainer;
  assert.equal(scale[0].range, '4.5–5.0');
  assert.equal(scale.at(-1)?.range, 'Below 3.0');
  assert.deepEqual(
    scale.filter((row) => row.current).map((row) => row.id),
    ['strong'],
  );
});

test('the analytics hook carries exactly the slug and a score band id', () => {
  const { hookProps } = scoreExplainer(withProduct({ rating: 3.2 })).explainer;
  assert.deepEqual(Object.keys(hookProps).sort(), ['band', 'slug']);
  assert.equal(hookProps.slug, 'sony-wh-1000xm5-review');
  assert.ok((SCORE_BAND_IDS as readonly string[]).includes(hookProps.band));
  assert.equal(hookProps.band, 'mixed');
});
