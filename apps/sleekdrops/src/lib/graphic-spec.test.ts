import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CALLOUT_TONES,
  GRAPHIC_FENCE,
  GRAPHIC_TYPES,
  ILLUSTRATIVE_LABEL,
  isGraphicType,
  isIllustrative,
  SCORE_SCALE,
  TIMELINE_STYLES,
} from './graphic-spec.ts';

// The same literals as apps/agent/src/content/graphics.test.ts, which pins the
// agent's catalogue: a change on either side fails until the other matches.

test('the graphic fence, label and score scale match the agent catalogue', () => {
  assert.equal(GRAPHIC_FENCE, 'graphic');
  assert.equal(ILLUSTRATIVE_LABEL, 'Illustrative figures');
  assert.equal(SCORE_SCALE, 10);
  assert.deepEqual(TIMELINE_STYLES, ['steps', 'timeline']);
  assert.deepEqual(CALLOUT_TONES, ['note', 'risk']);
});

test('SleekDrops draws the general graphics and its own six, as the agent catalogue offers it', () => {
  const general = ['key-takeaways', 'stat-tiles', 'bar-chart', 'comparison', 'timeline', 'worked-example', 'callout'];
  assert.deepEqual(GRAPHIC_TYPES, [
    ...general,
    'spec-comparison',
    'score-bars',
    'value-chart',
    'pros-cons',
    'who-its-for',
    'price-snapshot',
  ]);
  assert.equal(isGraphicType('score-bars'), true);
  assert.equal(isGraphicType('progression'), false);
});

test('a worked example, or any graphic with an assumption, is illustrative', () => {
  assert.equal(isIllustrative({ type: 'worked-example', assumptions: [] }), true);
  assert.equal(isIllustrative({ type: 'bar-chart', assumptions: ['A 70-minute player is assumed.'] }), true);
  assert.equal(isIllustrative({ type: 'bar-chart', assumptions: [] }), false);
});
