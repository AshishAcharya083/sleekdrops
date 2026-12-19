/**
 * The scripts of the two composite actions a production deploy runs before it
 * builds with Hera Analytics, run with bash as GitHub runs them: the switch is
 * on only for the exact value 'true', and a missing value names the GitHub
 * environment it is missing from.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readRepoFile } from './workflowSource.js';

/** The `run: |` script of the one bash step in a composite action, dedented. */
function actionScript(action: string): string {
  const text = readRepoFile(`.github/actions/${action}/action.yml`);
  const lines = text.split('\n');
  const start = lines.findIndex((line) => /^\s+run: \|$/.test(line));
  assert.ok(start !== -1, `${action} has no run: | script`);
  const keyIndent = lines[start].search(/\S/);
  const body: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (line.trim() !== '' && line.search(/\S/) <= keyIndent) break;
    body.push(line);
  }
  const indent = Math.min(...body.filter((line) => line.trim() !== '').map((line) => line.search(/\S/)));
  return body.map((line) => line.slice(indent)).join('\n');
}

/** Runs `script` with bash and `env`, returning its exit code, stdout and what it wrote to GITHUB_OUTPUT. */
function runScript(script: string, env: Record<string, string>): { status: number | null; stdout: string; output: string } {
  const dir = mkdtempSync(join(tmpdir(), 'action-'));
  try {
    const outputFile = join(dir, 'output');
    writeFileSync(outputFile, '');
    const result = spawnSync('bash', ['-e', '-c', script], {
      env: { PATH: process.env.PATH ?? '', GITHUB_OUTPUT: outputFile, ...env },
      encoding: 'utf8',
    });
    return { status: result.status, stdout: result.stdout, output: readFileSync(outputFile, 'utf8') };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('the Hera production switch is on only for the exact value true', () => {
  const script = actionScript('analytics-production-switch');
  const on = runScript(script, { SWITCH: 'true', SITE: 'SleekDrops' });
  assert.equal(on.status, 0);
  assert.equal(on.output, 'enabled=true\n');
  assert.doesNotMatch(on.stdout, /::notice::/);

  for (const value of ['', 'false', 'TRUE', 'True', ' true', 'true ', 'yes', '1', 'on']) {
    const off = runScript(script, { SWITCH: value, SITE: 'PunterGang' });
    assert.equal(off.status, 0, `${JSON.stringify(value)} does not fail the deploy`);
    assert.equal(off.output, 'enabled=false\n', `${JSON.stringify(value)} keeps Hera off`);
    assert.equal(
      off.stdout.trim(),
      "::notice::Hera Analytics is off in production for PunterGang: DEVTEAM_ANALYTICS_PRODUCTION_ENABLED is not 'true', so this build has no Hera client.",
    );
  }
});

test('a missing production value fails the deploy and names the production environment', () => {
  const script = actionScript('require-analytics');
  const base = {
    INGEST_KEY_NAME: 'DEVTEAM_ANALYTICS_INGEST_KEY secret',
    ANALYTICS_HOST_NAME: 'DEVTEAM_ANALYTICS_HOST variable',
    REQUIRE_FLAGS_HOST: 'false',
    GITHUB_ENVIRONMENT_NAME: 'production',
  };
  const missing = runScript(script, { ...base, INGEST_KEY: '', ANALYTICS_HOST: 'https://ingest.example' });
  assert.equal(missing.status, 1);
  assert.equal(
    missing.stdout.trim(),
    '::error::DEVTEAM_ANALYTICS_INGEST_KEY secret is empty in the GitHub production environment - analytics would ship silently off',
  );
  const present = runScript(script, { ...base, INGEST_KEY: 'dtp_test', ANALYTICS_HOST: 'https://ingest.example' });
  assert.equal(present.status, 0);
  assert.equal(present.stdout, '');
});

test('require-analytics still names the develop environment by default', () => {
  const text = readRepoFile('.github/actions/require-analytics/action.yml');
  assert.match(text, /\n  environment:\n(?:    .*\n)*?    default: develop\n/);
});
