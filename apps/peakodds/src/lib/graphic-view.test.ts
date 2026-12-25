import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { GraphicOf } from './graphic-spec.ts';
import { barChartView, comparisonView, formatFigure, impliedChanceView, shareTexts, statTilesView } from './graphic-view.ts';

const frame = { title: 'T', alt: 'A', sources: [{ label: 'S' }] } as const;

test('a figure is written with grouping, at most two places and its unit', () => {
  assert.equal(formatFigure(990), '990');
  assert.equal(formatFigure(1234.567, 'minutes'), '1,234.57 minutes');
  assert.equal(formatFigure(7.1, '%'), '7.1%');
  assert.equal(formatFigure(-0.08), '-0.08');
});

test('a stat tile is an assumption only when one of the graphic’s assumptions states its value', () => {
  const graphic: GraphicOf<'stat-tiles'> = {
    ...frame,
    type: 'stat-tiles',
    assumptions: ['He plays 70 minutes, about 7% of the 990.'],
    data: { tiles: [{ label: 'minutes', value: 990 }, { label: 'share', value: 7, unit: '%' }, { label: 'goals', value: 0.7 }] },
  };
  assert.deepEqual(
    statTilesView(graphic).map((tile) => [tile.value, tile.tone]),
    [
      ['990', 'assumption'],
      ['7%', 'assumption'],
      ['0.7', 'fact'],
    ],
  );
  assert.equal(statTilesView({ ...graphic, assumptions: [] })[0].tone, 'fact');

  const signed: GraphicOf<'stat-tiles'> = {
    ...graphic,
    assumptions: ['A side 3 goals down in a T20-style shootout.'],
    data: { tiles: [{ label: 'goal difference', value: -3 }, { label: 'overs', value: 20 }] },
  };
  assert.deepEqual(
    statTilesView(signed).map((tile) => tile.tone),
    ['assumption', 'fact'],
  );
});

test('bars sit on a fixed scale up to a round number, never stretched so the longest fills the track', () => {
  const view = barChartView({ unit: '%', bars: [{ label: 'Full match', value: 9.1 }, { label: 'Plays 45', value: 4.5 }, { label: 'Unused', value: 0 }] });
  assert.deepEqual(
    view.rows.map((row) => [row.value, row.width]),
    [
      ['9.1%', '91%'],
      ['4.5%', '45%'],
      ['0%', '0%'],
    ],
  );
  assert.deepEqual(view.ticks, ['0%', '5%', '10%']);
  assert.deepEqual(barChartView({ bars: [{ label: 'a', value: 0.3 }, { label: 'b', value: 0.1 }] }).ticks, ['0', '0.25', '0.5']);
  assert.deepEqual(barChartView({ bars: [{ label: 'a', value: 0 }, { label: 'b', value: 0 }] }).ticks, ['0', '0.5', '1']);
  assert.deepEqual(barChartView({ unit: 'goals', bars: [{ label: 'a', value: 21 }] }).ticks, ['0', '12.5', '25 goals']);
});

test('a comparison row gets mirrored bars scaled to its larger value only when both values are plain numbers', () => {
  const rows = comparisonView({
    columns: ['Incumbent', 'Signing'],
    rows: [
      { label: 'xG per 90', values: ['0.35', '0.45'] },
      { label: 'Minutes', values: ['1,230', '0'] },
      { label: 'Share', values: ['54%', '46 %'] },
      { label: 'Foot', values: ['Left', 'Right'] },
      { label: 'Goals', values: ['12', 'about 9'] },
    ],
  });
  assert.deepEqual(
    rows.map((row) => row.widths),
    [['77.8%', '100%'], ['100%', '0%'], ['100%', '85.2%'], null, null],
  );
  assert.deepEqual(rows[3].values, ['Left', 'Right']);
});

test('implied chances come from the odds, and the total adds up the rounded chances', () => {
  const data = {
    seenAt: '2026-12-19T09:00:00+11:00',
    timeZone: 'Australia/Sydney',
    selections: [
      { label: 'Over 1.5', decimalOdds: 2.1 },
      { label: 'Under 1.5', decimalOdds: 1.75 },
    ],
  };
  const view = impliedChanceView(data);
  assert.deepEqual(view.rows, [
    { label: 'Over 1.5', odds: 2.1 },
    { label: 'Under 1.5', odds: 1.75 },
  ]);
  assert.equal(view.total, '105%');
  assert.equal(impliedChanceView({ ...data, selections: [data.selections[0]] }).total, null);
});


test('a share is its own count rounded to a whole percent, so equal counts show equal shares', () => {
  assert.deepEqual(shareTexts([1, 1, 1]), ['33%', '33%', '33%']);
  assert.deepEqual(shareTexts([19, 21]), ['48%', '53%']);
  assert.deepEqual(shareTexts([1, 2]), ['33%', '67%']);
  assert.deepEqual(shareTexts([0, 0]), ['0%', '0%']);
});
