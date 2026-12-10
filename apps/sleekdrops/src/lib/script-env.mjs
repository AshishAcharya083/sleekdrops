// The one environment reader for the site's build scripts.
//
// Values come from the build's own environment, then from the app's .env for
// anything the environment leaves unset. Every value is trimmed and an empty
// one counts as unset, because CI hands unset variables to the build as empty
// strings. Only .env is read: values kept in .env.local or a mode file such as
// .env.production reach Astro's browser bundle but not the build scripts.

import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const DOT_ENV_FILE = resolve(dirname(fileURLToPath(import.meta.url)), '../../.env');

const DOT_ENV_LINE = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/;

/** KEY=VALUE lines; `#` comment lines and anything else are skipped, one pair of surrounding quotes is dropped. */
function parseDotEnv(text) {
  return text.split(/\r?\n/).flatMap((line) => {
    const match = line.match(DOT_ENV_LINE);
    return match ? [[match[1], match[2].replace(/^(["'])(.*)\1$/, '$2')]] : [];
  });
}

function presentValues(entries) {
  return entries.flatMap(([name, value]) => {
    const trimmed = (value ?? '').trim();
    return trimmed === '' ? [] : [[name, trimmed]];
  });
}

export function scriptEnvFrom(processEnv, dotEnv = '') {
  return Object.freeze(
    Object.fromEntries([
      ...presentValues(parseDotEnv(dotEnv)),
      ...presentValues(Object.entries(processEnv)),
    ]),
  );
}

let loaded;

export function scriptEnv() {
  loaded ??= scriptEnvFrom(process.env, existsSync(DOT_ENV_FILE) ? readFileSync(DOT_ENV_FILE, 'utf8') : '');
  return loaded;
}
