// Imported first by an agent unit test whose subject reaches db/pool.ts. The
// pool binds its target once at module load, so this points DATABASE_URL at an
// address that refuses at once before any import builds it: a unit test then
// never reaches the live Postgres CI runs the db tests against, and a query it
// forgets to stub fails fast instead of reading another suite's rows.
export const UNREACHABLE_DATABASE_URL = 'postgres://unused:unused@127.0.0.1:1/unreachable';

process.env.DATABASE_URL = UNREACHABLE_DATABASE_URL;
