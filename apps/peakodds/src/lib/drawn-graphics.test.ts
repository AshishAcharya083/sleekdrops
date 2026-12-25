import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DRAWN_GRAPHIC_TYPES, graphicElementId, isDrawnGraphic } from './drawn-graphics.ts';
import { GRAPHIC_TYPES, parseGraphicBlock } from './graphic-spec.ts';

test('PunterGang draws the seven general graphics and the implied-chance bar, all of them site types', () => {
  assert.deepEqual(DRAWN_GRAPHIC_TYPES, [
    'key-takeaways',
    'stat-tiles',
    'bar-chart',
    'comparison',
    'steps',
    'worked-example',
    'callout',
    'implied-chance-bar',
  ]);
  assert.ok(DRAWN_GRAPHIC_TYPES.every((type) => GRAPHIC_TYPES.includes(type)));
});

test('a block that parses but has no component yet is not drawn', () => {
  const frame = { title: 'T', alt: 'A', sources: [{ label: 'S' }], assumptions: [] };
  const callout = parseGraphicBlock(JSON.stringify({ ...frame, type: 'callout', data: { tone: 'note', text: 'Hi' } }));
  const worm = parseGraphicBlock(
    JSON.stringify({ ...frame, type: 'progression-chart', data: { sport: 'Cricket', kind: 'worm', periodLabel: 'Over', series: [{ label: 'A', values: [1] }] } }),
  );
  assert.ok(callout && worm);
  assert.equal(isDrawnGraphic(callout), true);
  assert.equal(isDrawnGraphic(worm), false);
});

test('every graphic element id is new, so two graphics with the same title never share one', () => {
  const first = graphicElementId('title');
  const second = graphicElementId('title');
  assert.notEqual(first, second);
  assert.match(first, /^graphic-\d+-title$/);
});
