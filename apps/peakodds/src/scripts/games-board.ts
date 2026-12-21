// Keeps the edition home's games board true after the build. Run after
// markExpired, which marks each started game's ticket stub [data-expired]:
// settleGamesBoard hides that game's [data-games-ticket], hides a
// [data-day-column] left with no games, recounts the games still showing in
// the heading's [data-games-count] (hiding its [data-games-note] at none),
// decides each column's
// [data-day-marker] again (Today or Tomorrow in the board's
// [data-time-zone]), and once every column is gone hides the
// [data-games-board] and shows the [data-games-empty] panel beside it, both
// inside one [data-games]. Safe to run again.
import { plural } from '../lib/format.ts';
import { dayMarker } from '../lib/listing.ts';

export function settleGamesBoard(root: ParentNode, now: Date): void {
  for (const games of root.querySelectorAll<HTMLElement>('[data-games]')) settleGames(games, now);
}

function settleGames(games: HTMLElement, now: Date): void {
  const board = games.querySelector<HTMLElement>('[data-games-board]');
  if (!board) return;
  const timeZone = board.dataset.timeZone;
  if (!timeZone) throw new Error('[data-games-board] names no data-time-zone');

  const columns = [...board.querySelectorAll<HTMLElement>('[data-day-column]')];
  for (const column of columns) settleColumn(column, now, timeZone);
  board.hidden = columns.every((column) => column.hidden);
  settleCount(games, [...board.querySelectorAll<HTMLElement>('[data-games-ticket]')].filter((ticket) => !ticket.hidden).length);

  const empty = games.querySelector<HTMLElement>('[data-games-empty]');
  if (empty) empty.hidden = !board.hidden;
}

function settleColumn(column: HTMLElement, now: Date, timeZone: string): void {
  const tickets = [...column.querySelectorAll<HTMLElement>('[data-games-ticket]')];
  for (const ticket of tickets) ticket.hidden = ticket.querySelector('[data-expired]') !== null;
  column.hidden = tickets.every((ticket) => ticket.hidden);

  const marker = column.querySelector<HTMLElement>('[data-day-marker]');
  const day = column.dataset.day;
  if (!marker || !day) return;
  const label = dayMarker(day, now, { timeZone });
  marker.textContent = label ?? '';
  marker.hidden = label === null;
}

function settleCount(games: HTMLElement, showing: number): void {
  const note = games.querySelector<HTMLElement>('[data-games-note]');
  const count = note?.querySelector<HTMLElement>('[data-games-count]');
  if (!note || !count) return;
  count.textContent = plural(showing, 'preview');
  note.hidden = showing === 0;
}
