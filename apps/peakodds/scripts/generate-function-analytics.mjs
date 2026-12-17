// Writes functions/_data/analytics-config.mjs: the ingest key, host and
// release PunterGang's Pages Functions report with. The decisions live in
// src/lib/function-analytics-config.ts; this script is the wiring.
//
// It always writes the file, with an empty key and host on a production build
// or one without analytics values, so the Functions always load and simply
// send nothing. A file there without the generated marker line was put there
// by hand and stops the build rather than being overwritten.
//
// Env vars (apps/peakodds/.env locally, the deploy workflow in CI):
// PUBLIC_SITE_ENV, PUBLIC_DEVTEAM_ANALYTICS_INGEST_KEY,
// PUBLIC_DEVTEAM_ANALYTICS_HOST, PUBLIC_DEVTEAM_RELEASE_VERSION and
// PUBLIC_DEVTEAM_COMMIT_SHA. Run by the dev and prebuild scripts.

import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FUNCTION_ANALYTICS_CONFIG_FILE, functionAnalyticsModule } from '../src/lib/function-analytics-config.ts';

const APP_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

try {
  const envFile = resolve(APP_ROOT, '.env');
  if (existsSync(envFile)) process.loadEnvFile(envFile);

  const target = resolve(APP_ROOT, FUNCTION_ANALYTICS_CONFIG_FILE);
  const existing = existsSync(target) ? await readFile(target, 'utf8') : undefined;
  const { source, sending } = functionAnalyticsModule(process.env, existing);

  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, source, 'utf8');
  console.log(`[generate-function-analytics] wrote ${FUNCTION_ANALYTICS_CONFIG_FILE} (telemetry ${sending ? 'on' : 'off'})`);
} catch (error) {
  console.error(`\n[generate-function-analytics] ${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
}
