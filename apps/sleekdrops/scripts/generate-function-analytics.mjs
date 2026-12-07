// Writes functions/_data/analytics-config.mjs - the ingest key, host and
// release the site's Pages Functions send their telemetry with.
//
// The values are the build's own PUBLIC_ analytics values, read through
// src/lib/script-env.mjs (the build environment, then .env) and resolved
// through the site's develop-only gate in src/lib/function-analytics-config.ts,
// where the decisions are unit-tested; this script is the wiring. A production
// build, or one with no ingest key, still writes the file - with an empty key
// and host - so the Functions always load and simply send nothing. So does a
// local build whose analytics values sit only in .env.local or a mode file:
// Astro reads those for the browser bundle, but the build scripts do not.
//
// Gitignored and regenerated on every build, like functions/_data/
// affiliate-links.mjs. A file there without this script's marker line was put
// there by hand and stops the build rather than being overwritten.
//
// Requires Node's type stripping (--experimental-strip-types) because the gate
// is the TypeScript module the browser bundle reads.
//
// Run before the dev server and the build (see package.json -> scripts).

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { FUNCTION_ANALYTICS_CONFIG_FILE, functionAnalyticsModule } from '../src/lib/function-analytics-config.ts';
import { scriptEnv } from '../src/lib/script-env.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

try {
  const target = resolve(ROOT, FUNCTION_ANALYTICS_CONFIG_FILE);
  const existing = existsSync(target) ? readFileSync(target, 'utf8') : undefined;
  const { source, sending } = functionAnalyticsModule(scriptEnv(), existing);

  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, source, 'utf8');
  console.log(
    `[generate-function-analytics] wrote ${FUNCTION_ANALYTICS_CONFIG_FILE} (telemetry ${sending ? 'on' : 'off'})`,
  );
} catch (error) {
  console.error(`\n[generate-function-analytics] ${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
}
