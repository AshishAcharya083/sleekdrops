import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CALLOUT_TONES,
  GRAPHIC_FENCE,
  GRAPHIC_TYPES,
  ILLUSTRATIVE_LABEL,
  IMPLIED_CHANCE_LABEL,
  isGraphicType,
  isIllustrative,
  PROGRESSION_AXIS,
  PROGRESSION_KINDS,
  SURFACE_ZONES,
  SURFACES,
  TIMELINE_STYLES,
} from './graphic-spec.ts';

// The same literals as apps/agent/src/content/graphics.test.ts, which pins the
// agent's catalogue: a change on either side fails until the other matches.

test('the graphic fence and labels match the agent catalogue', () => {
  assert.equal(GRAPHIC_FENCE, 'graphic');
  assert.equal(ILLUSTRATIVE_LABEL, 'Illustrative figures');
  assert.equal(IMPLIED_CHANCE_LABEL, 'Chance implied by the odds');
  assert.deepEqual(TIMELINE_STYLES, ['steps', 'timeline']);
  assert.deepEqual(CALLOUT_TONES, ['note', 'risk']);
});

test('PunterGang draws the general graphics and its own three, as the agent catalogue offers it', () => {
  const general = ['key-takeaways', 'stat-tiles', 'bar-chart', 'comparison', 'timeline', 'worked-example', 'callout'];
  assert.deepEqual(GRAPHIC_TYPES, [...general, 'implied-chance', 'progression', 'surface-placement']);
  assert.equal(isGraphicType('progression'), true);
  assert.equal(isGraphicType('score-bars'), false);
});

test('the progression kinds, their axes and the surface zones match the agent catalogue', () => {
  assert.deepEqual(PROGRESSION_KINDS, ['worm', 'manhattan', 'scoring-worm', 'xg-race']);
  assert.deepEqual(PROGRESSION_AXIS, { worm: 'over', manhattan: 'over', 'scoring-worm': 'minute', 'xg-race': 'minute' });
  assert.deepEqual(SURFACES, ['wagon-wheel', 'pitch-map', 'shot-map', 'shot-chart', 'serve-placement']);
  assert.deepEqual(SURFACE_ZONES, {
    'wagon-wheel': ['fine-leg', 'square-leg', 'mid-wicket', 'long-on', 'long-off', 'cover', 'point', 'third-man'],
    'pitch-map': ['short', 'short-of-length', 'good-length', 'full', 'yorker'],
    'shot-map': ['six-yard-box', 'penalty-area', 'outside-box'],
    'shot-chart': ['restricted-area', 'paint', 'mid-range', 'corner-three', 'above-break-three'],
    'serve-placement': ['deuce-wide', 'deuce-body', 'deuce-t', 'ad-wide', 'ad-body', 'ad-t'],
  });
});

test('a worked example, or any graphic with an assumption, is illustrative', () => {
  assert.equal(isIllustrative({ type: 'worked-example', assumptions: [] }), true);
  assert.equal(isIllustrative({ type: 'bar-chart', assumptions: ['A 70-minute player is assumed.'] }), true);
  assert.equal(isIllustrative({ type: 'bar-chart', assumptions: [] }), false);
});
