import { afterEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { startTicker } from './ticker.js';
import { recordingLogger } from './recordingLogger.js';

afterEach(() => mock.timers.reset());

/** Let a settled tick's continuation (the next wait) run. */
const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

test('a slow tick is never overlapped by the next one', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  let finishTick: () => void = () => {};
  let ticks = 0;
  const stop = startTicker('test', 1_000, () => {
    ticks += 1;
    return new Promise<void>((resolve) => (finishTick = resolve));
  });

  mock.timers.tick(1_000);
  assert.equal(ticks, 1);
  mock.timers.tick(5_000);
  assert.equal(ticks, 1, 'no second tick while the first is still running');

  finishTick();
  await settle();
  mock.timers.tick(1_000);
  assert.equal(ticks, 2, 'the next tick waits a full interval after the last one settled');
  stop();
});

test('a failed tick is one error line with its stack, and the loop goes on', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const { log, lines } = recordingLogger();
  let ticks = 0;
  const stop = startTicker(
    'test',
    1_000,
    async () => {
      ticks += 1;
      if (ticks === 1) throw new Error('database unavailable');
    },
    { log },
  );

  mock.timers.tick(1_000);
  await settle();
  mock.timers.tick(1_000);
  await settle();

  assert.equal(ticks, 2);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].level, 'error');
  assert.equal(lines[0].fields.ticker, 'test');
  assert.equal(lines[0].fields.error, 'database unavailable');
  assert.match(String(lines[0].fields.stack), /\n\s+at /);
  stop();
});

test('a stopped ticker runs no further ticks', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  let ticks = 0;
  const stop = startTicker('test', 1_000, async () => {
    ticks += 1;
  });

  mock.timers.tick(1_000);
  await settle();
  stop();
  mock.timers.tick(10_000);
  assert.equal(ticks, 1);
});
