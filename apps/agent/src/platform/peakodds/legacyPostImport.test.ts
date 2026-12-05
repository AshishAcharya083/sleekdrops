import { test } from 'node:test';
import assert from 'node:assert/strict';
import '../../db/noDatabase.js';
import { recordingLogger } from '../../lib/recordingLogger.js';
import { importLegacyPeakoddsPosts, type LegacyClient } from './legacyPostImport.js';

function refusingClientFactory(): { createClient: (url: string) => LegacyClient; created: string[] } {
  const created: string[] = [];
  return {
    created,
    createClient: (url) => {
      created.push(url);
      throw new Error('no client should be created');
    },
  };
}

const noSharedQueries = async (): Promise<never> => {
  throw new Error('the shared database should not be queried');
};

for (const sourceUrl of ['', '   ']) {
  test(`an unset legacy source (${JSON.stringify(sourceUrl)}) opens no connection and logs only a debug line`, async () => {
    const { createClient, created } = refusingClientFactory();
    const { log, lines } = recordingLogger();

    const result = await importLegacyPeakoddsPosts({ sourceUrl, createClient, query: noSharedQueries, log });

    assert.deepEqual(result, { outcome: 'not_configured' });
    assert.deepEqual(created, []);
    assert.deepEqual(
      lines.map((line) => line.level),
      ['debug'],
    );
  });
}

test('a legacy source that is not a postgres connection string is a configuration error that never quotes it', async () => {
  const { createClient, created } = refusingClientFactory();
  const { log, lines } = recordingLogger();
  const sourceUrl = 'mysql://peakodds:hunter2-secret@db.example/peakodds';

  const result = await importLegacyPeakoddsPosts({ sourceUrl, createClient, query: noSharedQueries, log });

  assert.deepEqual(result, { outcome: 'invalid_url' });
  assert.deepEqual(created, []);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].level, 'error');
  assert.match(lines[0].message, /PEAKODDS_CONTENT_DATABASE_URL/);
  assert.doesNotMatch(JSON.stringify(lines), /hunter2-secret|db\.example/);
});

test('a postgres connection string too malformed to open is a warning that names the variable, never the value', async () => {
  const { log, lines } = recordingLogger();

  const result = await importLegacyPeakoddsPosts({
    sourceUrl: 'postgres://peakodds:hunter2-secret@[db.example/peakodds',
    query: noSharedQueries,
    log,
  });

  assert.deepEqual(result, { outcome: 'unavailable' });
  assert.deepEqual(lines.map((line) => line.level), ['warn']);
  assert.match(lines[0].message, /PEAKODDS_CONTENT_DATABASE_URL/);
  assert.doesNotMatch(JSON.stringify(lines), /hunter2-secret|db\.example/);
});
