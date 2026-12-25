// Test support: import first in a test that must never reach a real model,
// search provider, telemetry host or outbound service. config.ts reads the environment once,
// on first import, and its `import 'dotenv/config'` would otherwise load the
// apps/agent/.env a developer's laptop has.
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PACKAGE_ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));

/** Every credential config.ts reads that lets the agent call a paid or live service. */
const PROVIDER_CREDENTIAL_KEYS = [
  'GEMINI_API_KEY',
  'GOOGLE_GENAI_USE_VERTEXAI',
  'GOOGLE_CLOUD_PROJECT',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'ANTHROPIC_API_KEY',
  'CODEX_AUTH_JSON',
  'OPENAI_API_KEY',
  // Not a credential, but the routing tests expect the default Codex model id.
  'CODEX_MODEL',
  // The search services: a test never searches or reads the live web.
  'SEARXNG_URL',
  'WEB_ACCESS_URL',
  'WEB_ACCESS_TOKEN',
  'SUPABASE_SERVICE_ROLE_KEY',
  'GITHUB_TOKEN',
  'FACEBOOK_APP_ID',
  'FACEBOOK_APP_SECRET',
  // Telemetry export: a test must never ship spans or log lines to a real host.
  'DEVTEAM_ANALYTICS_HOST',
  'DEVTEAM_ANALYTICS_INGEST_KEY',
  'DEVTEAM_ANALYTICS_SERVER_KEY',
] as const;

process.env.DOTENV_CONFIG_PATH = join(PACKAGE_ROOT, '.env.does-not-exist');
process.env.DOTENV_CONFIG_QUIET = 'true';
for (const key of PROVIDER_CREDENTIAL_KEYS) {
  delete process.env[key];
}
