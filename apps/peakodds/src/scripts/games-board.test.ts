import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeDocument, FakeElement, asParentNode } from '../lib/browser-fakes.ts';
import { markExpired } from './expiry.ts';
import { settleGamesBoard } from './games-board.ts';

const document = new FakeDocument();
const SYDNEY = 'Australia/Sydney';

/** A ticket holding a preview's stub, an expiry scope as PostCard renders it. */
function ticket(startsAt: string | null): FakeElement {
  const stub = new FakeElement(document, startsAt ? { 'data-event-starts-at': startsAt } : {});
  return new FakeElement(document, { 'data-games-ticket': '' }, [stub]);
}

function marker(label: string | null): FakeElement {
  const element = new FakeElement(document, { 'data-day-marker': '', ...(label ? {} : { hidden: '' }) });
  element.textContent = label ?? '';
  return element;
}

/** A day column; `day` null is the column for previews without a confirmed start, which has no marker. */
function column(day: string | null, tickets: FakeElement[], builtMarker: string | null = null): FakeElement {
  const heading = new FakeElement(document, {}, day ? [marker(builtMarker)] : []);
  return new FakeElement(document, { 'data-day-column': '', ...(day ? { 'data-day': day } : {}) }, [
    heading,
    new FakeElement(document, {}, tickets),
  ]);
}

interface Games {
  readonly page: FakeElement;
  readonly board: FakeElement;
  readonly empty: FakeElement;
  /** The heading's note, 'n previews · by start time', and the count inside it. */
  readonly note: FakeElement;
  readonly count: FakeElement;
}

function games(columns: FakeElement[]): Games {
  const builtCount = columns.flatMap((day) => day.querySelectorAll('[data-games-ticket]')).length;
  const count = new FakeElement(document, { 'data-games-count': '' });
  count.textContent = `${builtCount} previews`;
  const note = new FakeElement(document, { 'data-games-note': '' }, [count]);
  const board = new FakeElement(document, { 'data-games-board': '', 'data-time-zone': SYDNEY }, columns);
  const empty = new FakeElement(document, { 'data-games-empty': '', hidden: '' });
  const page = new FakeElement(document, {}, [new FakeElement(document, { 'data-games': '' }, [new FakeElement(document, {}, [note]), board, empty])]);
  return { page, board, empty, note, count };
}

function settle(page: FakeElement, now: Date): void {
  markExpired(asParentNode(page), now);
  settleGamesBoard(asParentNode(page), now);
}

// 21:00 on Saturday 19 Dec 2026 in Sydney.
const SATURDAY_NIGHT = new Date('2026-12-19T10:00:00Z');

test('a game that has started hides, and its day keeps showing while another game is still to start', () => {
  const started = ticket('2026-12-19T06:30:00Z');
  const later = ticket('2026-12-19T11:15:00Z');
  const saturday = column('2026-12-19', [started, later], 'Today');
  const { page, board, empty } = games([saturday]);
  settle(page, SATURDAY_NIGHT);
  assert.deepEqual([started.hidden, later.hidden, saturday.hidden], [true, false, false]);
  assert.equal(board.hidden, false);
  assert.equal(empty.hidden, true);
});

test('a day whose games have all started hides with them', () => {
  const saturday = column('2026-12-19', [ticket('2026-12-19T06:30:00Z'), ticket('2026-12-19T08:15:00Z')]);
  const sunday = column('2026-12-20', [ticket('2026-12-20T04:00:00Z')]);
  const { page, board } = games([saturday, sunday]);
  settle(page, SATURDAY_NIGHT);
  assert.deepEqual([saturday.hidden, sunday.hidden], [true, false]);
  assert.equal(board.hidden, false);
});

test('the Today and Tomorrow markers are decided again by the calendar day in the board\'s zone', () => {
  const columns = [
    column('2026-12-20', [ticket('2026-12-20T04:00:00Z')], 'Tomorrow'),
    column('2026-12-21', [ticket('2026-12-21T08:15:00Z')]),
    column('2026-12-22', [ticket('2026-12-22T08:15:00Z')]),
  ];
  const { page } = games(columns);
  // 10:00 on Sunday 20 Dec in Sydney, while it is still Saturday in UTC.
  settle(page, new Date('2026-12-19T23:00:00Z'));
  const markers = columns.map((day) => day.querySelector('[data-day-marker]'));
  assert.deepEqual(
    markers.map((element) => [element?.textContent, element?.hidden]),
    [
      ['Today', false],
      ['Tomorrow', false],
      ['', true],
    ],
  );
});

test('games without a confirmed start never hide', () => {
  const unconfirmed = column(null, [ticket(null)]);
  const { page, board } = games([column('2026-12-19', [ticket('2026-12-19T06:30:00Z')]), unconfirmed]);
  settle(page, SATURDAY_NIGHT);
  assert.equal(unconfirmed.hidden, false);
  assert.equal(board.hidden, false);
});

test('the heading counts only the games still to start', () => {
  const saturday = column('2026-12-19', [ticket('2026-12-19T06:30:00Z'), ticket('2026-12-19T11:15:00Z')]);
  const { page, note, count } = games([saturday, column('2026-12-20', [ticket('2026-12-20T04:00:00Z')]), column(null, [ticket(null)])]);
  settle(page, SATURDAY_NIGHT);
  assert.equal(count.textContent, '3 previews');
  assert.equal(note.hidden, false);
});

test('a board whose games have all started hides, the empty panel shows in its place and the heading drops its count', () => {
  const { page, board, empty, note } = games([column('2026-12-19', [ticket('2026-12-19T06:30:00Z')], 'Today')]);
  settle(page, SATURDAY_NIGHT);
  assert.equal(board.hidden, true);
  assert.equal(empty.hidden, false);
  assert.equal(note.hidden, true);
});

test('with no board built the empty panel is left showing', () => {
  const empty = new FakeElement(document, { 'data-games-empty': '' });
  const page = new FakeElement(document, {}, [new FakeElement(document, { 'data-games': '' }, [empty])]);
  settle(page, SATURDAY_NIGHT);
  assert.equal(empty.hidden, false);
});

test('settling the board again leaves it as the first run did', () => {
  const started = ticket('2026-12-19T06:30:00Z');
  const { page, board, empty } = games([column('2026-12-19', [started]), column('2026-12-20', [ticket('2026-12-20T04:00:00Z')])]);
  settle(page, SATURDAY_NIGHT);
  settle(page, SATURDAY_NIGHT);
  assert.deepEqual([started.hidden, board.hidden, empty.hidden], [true, false, true]);
});
