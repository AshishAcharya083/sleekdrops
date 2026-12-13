// The check every db test makes before it connects: only a Postgres on this
// machine is used, so a sandbox holding a shared database's DATABASE_URL never
// has test databases created on it or test rows written to it. Each connection
// string is read the way pg reads it, which pg's own Client confirms case by
// case. Nothing here connects anywhere.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { withEnv } from '../lib/testEnv.js';
import { databaseHost, isLocalDatabaseHost, poolSkip, remoteDatabaseSkip, SKIP_REASON } from './testProbe.js';

const LOCAL_ONLY =
  "database tests create and drop databases, so they run only against a Postgres on this machine, like CI's service or a sandbox's own";

/** [what it is, connection string, the host pg dials] - with no PGHOST set. */
const LOCAL = [
  ['loopback IPv4', 'postgres://sleekdrops:sleekdrops@127.0.0.1:5544/sleekdrops_agent', '127.0.0.1'],
  ['localhost', 'postgres://sleekdrops:sleekdrops@localhost:55444/sleekdrops_agent', 'localhost'],
  ['localhost in capitals', 'postgresql://u:p@LOCALHOST/x', 'LOCALHOST'],
  ['loopback IPv6', 'postgres://u:p@[::1]:5432/x', '[::1]'],
  ['loopback IPv6 as a host parameter', 'postgres://u:p@db.remote.invalid/x?host=::1', '::1'],
  ['no host', 'postgres:///sleekdrops_agent', 'localhost'],
  ['no connection string', '', 'localhost'],
  ['a socket directory as a host parameter', 'postgres://u:p@/x?host=/var/run/postgresql', '/var/run/postgresql'],
  ['an encoded socket directory', 'postgres://%2Fvar%2Frun%2Fpostgresql/x', '/var/run/postgresql'],
  ['a socket: URL', 'socket:/var/run/postgresql?db=x', '/var/run/postgresql'],
  ['a bare socket path', '/var/run/postgresql x', '/var/run/postgresql'],
] as const;

const REMOTE = [
  [
    'a Supabase pooler',
    'postgresql://postgres.abcdefghijklmnopqrst:not-the-password@aws-0-ap-southeast-2.pooler.supabase.com:5432/postgres?sslmode=no-verify',
    'aws-0-ap-southeast-2.pooler.supabase.com',
  ],
  ['a plain remote host', 'postgres://u:not-the-password@db.remote.invalid:5432/x', 'db.remote.invalid'],
  ['a remote host parameter on a local URL', 'postgres://u:p@localhost/x?host=db.remote.invalid', 'db.remote.invalid'],
  ['a remote host parameter after a local one', 'postgres://u:p@localhost/x?host=localhost&host=db.remote.invalid', 'db.remote.invalid'],
  ['an empty host parameter after a local one', 'postgres://u:p@db.remote.invalid/x?host=localhost&host=', 'db.remote.invalid'],
  ['a name that only starts like localhost', 'postgres://u:p@localhost.remote.invalid/x', 'localhost.remote.invalid'],
] as const;

const MALFORMED = 'postgres://u:not-the-password@db.remote.invalid:port/x';

test('every connection string is read the way pg itself reads it', () => {
  withEnv({ PGHOST: undefined }, () => {
    for (const [what, url, host] of [...LOCAL, ...REMOTE]) {
      assert.equal(databaseHost(url), host, what);
      assert.equal(new pg.Client({ connectionString: url }).host, host, `${what}: pg dials somewhere else`);
    }
    assert.equal(databaseHost(MALFORMED), undefined);
    // pg cannot read it either.
    assert.throws(() => new pg.Client({ connectionString: MALFORMED }));
  });
});

test('loopback names and socket directories are this machine, and nothing else is', () => {
  for (const [what, url] of LOCAL) assert.equal(remoteDatabaseSkip(url, {}), false, what);
  for (const host of ['localhost', 'LocalHost', '127.0.0.1', '::1', '[::1]', '/var/run/postgresql', '/tmp']) {
    assert.ok(isLocalDatabaseHost(host), host);
  }
  for (const host of ['db.remote.invalid', 'localhost.remote.invalid', '10.0.0.5', 'host.docker.internal', '']) {
    assert.ok(!isLocalDatabaseHost(host), host);
  }
});

test('a server off this machine is refused by name, and the reason never carries the URL', () => {
  for (const [what, url, host] of REMOTE) {
    const reason = remoteDatabaseSkip(url, {});
    assert.equal(reason, `not using ${host} - ${LOCAL_ONLY}`, what);
    assert.doesNotMatch(String(reason), /not-the-password/, what);
  }
});

test('PGHOST decides where a connection with no host goes, as it does for pg', () => {
  assert.equal(remoteDatabaseSkip('postgres:///x', { PGHOST: 'db.remote.invalid' }), `not using db.remote.invalid - ${LOCAL_ONLY}`);
  assert.equal(remoteDatabaseSkip('', { PGHOST: 'db.remote.invalid' }), `not using db.remote.invalid - ${LOCAL_ONLY}`);
  assert.equal(remoteDatabaseSkip('', { PGHOST: '/var/run/postgresql' }), false);
  assert.equal(remoteDatabaseSkip('postgres://u:p@localhost/x', { PGHOST: 'db.remote.invalid' }), false, 'a host in the URL wins');
});

test('a malformed URL is refused without being echoed', () => {
  const reason = remoteDatabaseSkip(MALFORMED, {});
  assert.equal(reason, `not using DATABASE_URL, which pg cannot read as a connection URL - ${LOCAL_ONLY}`);
  assert.doesNotMatch(String(reason), /not-the-password|remote\.invalid/);
});

test("the agent's pool is refused before it connects when its server is off this machine", async () => {
  const remote = new pg.Pool({ connectionString: 'postgres://u:p@db.remote.invalid:5432/x', max: 1 });
  remote.query = (() => {
    throw new Error('poolSkip queried a remote server');
  }) as typeof remote.query;
  try {
    assert.equal(await poolSkip(remote), `not using db.remote.invalid - ${LOCAL_ONLY}`);
    assert.equal(remote.totalCount, 0, 'no connection was opened');
  } finally {
    await remote.end();
  }

  // A local server that is not running is the ordinary skip.
  const stopped = new pg.Pool({ connectionString: 'postgres://u:p@127.0.0.1:1/x', max: 1 });
  try {
    assert.equal(await poolSkip(stopped), SKIP_REASON);
  } finally {
    await stopped.end();
  }
});
