// Imported first by an agent unit test whose subject reaches db/pool.ts, so the
// pool is built against an address that refuses at once rather than the live
// Postgres CI points DATABASE_URL at. Port 1 is privileged and never bound.
process.env.DATABASE_URL = 'postgres://unused:unused@127.0.0.1:1/unreachable';
