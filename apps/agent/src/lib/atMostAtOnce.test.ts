import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { atMostAtOnce } from './atMostAtOnce.js';

test('no more than the limit runs at once, in the order asked, and every result comes back', async () => {
  const turn = atMostAtOnce(3);
  const started: number[] = [];
  let running = 0;
  let most = 0;

  const results = await Promise.all(
    [1, 2, 3, 4, 5, 6, 7, 8].map((n) =>
      turn(async () => {
        started.push(n);
        running += 1;
        most = Math.max(most, running);
        await nextTurn();
        running -= 1;
        return n * 10;
      }),
    ),
  );

  assert.deepEqual(results, [10, 20, 30, 40, 50, 60, 70, 80]);
  assert.deepEqual(started, [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(most, 3);
});

test('work that goes first waits only for what is already running', async () => {
  const turn = atMostAtOnce(1);
  const order: string[] = [];
  const add = (name: string) => async () => {
    order.push(name);
    await nextTurn();
  };

  await Promise.all([turn(add('running')), turn(add('queued')), turn(add('queued too')), turn(add('urgent'), true)]);

  assert.deepEqual(order, ['running', 'urgent', 'queued', 'queued too']);
});

test('work that fails gives its place to the next', async () => {
  const turn = atMostAtOnce(1);

  const settled = await Promise.allSettled([
    turn(async () => {
      throw new Error('first');
    }),
    turn(async () => 'second'),
  ]);

  assert.deepEqual(
    settled.map((outcome) => (outcome.status === 'fulfilled' ? outcome.value : outcome.reason.message)),
    ['first', 'second'],
  );
  assert.equal(await turn(async () => 'third'), 'third');
});
