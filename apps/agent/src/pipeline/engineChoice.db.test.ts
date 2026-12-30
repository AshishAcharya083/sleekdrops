// The engine a stage is given, as the runner and the social copy pick it from
// a platform's saved settings. engines.test.ts proves the credential rules on
// plain objects; these prove the pick reads them: a Codex or Claude pick
// without a credential of the kind its platform chose refuses to start, with
// the message the card then carries, and an override routes to the engine its
// model id names. A database of this file's own, because the credentials are
// shared by every site and other suites read them.
import '../lib/testOffline.js';
import { after, afterEach, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { reachable, scratchDatabase, skip } from '../db/scratchDatabase.js';

const scratch = scratchDatabase('agent_engine_choice');
if (reachable) {
  await scratch.create();
  // Everything imported below connects through this.
  process.env.DATABASE_URL = scratch.url;
}

const { pool, q, setSetting } = await import('../db/pool.js');
const { migrate } = await import('../db/migrate.js');
const { seedPlatforms } = await import('../platform/profiles.js');
const { clearSettingsCaches } = await import('../lib/settingsCache.js');
const { config } = await import('../config.js');
const { saveLlmSettings } = await import('../llm/index.js');
const { deleteInsertedArticles, insertArticle } = await import('../db/testFixtures.js');
const { modelFor, runStage } = await import('./runner.js');
const { socialCopyModel } = await import('../distribution/render/copy.js');

import type { LlmSettings } from '../llm/index.js';
import type { ArticleRow } from './types.js';

const SITE = 'sleekdrops';
const LOGIN = JSON.stringify({ tokens: { refresh_token: 'rt-engine-choice' } });

before(async () => {
  if (!reachable) return;
  await migrate();
  await seedPlatforms();
});

beforeEach(async () => {
  if (!reachable) return;
  await q("DELETE FROM shared_settings WHERE key = 'llm_credentials'");
  await setSetting(SITE, 'models', {});
  clearSettingsCaches();
});

afterEach(async () => {
  if (reachable) await deleteInsertedArticles();
});

after(async () => {
  await pool.end();
  if (reachable) await scratch.drop();
});

/** Save `llm` the way the settings route does, and drop what the runner had cached. */
async function configure(llm: LlmSettings): Promise<void> {
  await saveLlmSettings(SITE, llm);
  clearSettingsCaches();
}

test('a Codex pick without an OpenAI key refuses to start when the site signs Codex in with one', { skip }, async () => {
  await configure({ prose_engine: 'codex', codex_auth_mode: 'api_key', codex_auth: LOGIN });
  await assert.rejects(
    modelFor('writer', SITE),
    /^Error: writer is set to run on gpt-6\.2-sol\. Codex engine not configured — Settings says to sign in with an OpenAI API key/,
  );
});

test('a Codex pick with the chosen kind of credential runs on the Codex default', { skip }, async () => {
  await configure({ prose_engine: 'codex', codex_auth_mode: 'subscription', codex_auth: LOGIN });
  assert.equal(await modelFor('writer', SITE), config.codex.modelDefault);
  assert.equal(await modelFor('editor', SITE), config.codex.modelDefault);
});

test('a Claude pick without an Anthropic key refuses to start when the site signs Claude in with one', { skip }, async () => {
  await configure({ prose_engine: 'claude', claude_auth: 'api_key', claude_token: 'sk-ant-oat-not-an-api-key' });
  await assert.rejects(
    modelFor('writer', SITE),
    /^Error: writer is set to run on claude-opus-5\. Claude engine not configured — Settings says to sign in with an Anthropic API key/,
  );
});

test('an article keeps the hero it has, and only one without needs the image agent to sign in', { skip }, async () => {
  await configure({ prose_engine: 'claude', claude_auth: 'api_key' });
  const outcomeOf = async (fields: Partial<ArticleRow>) => {
    const queued = await insertArticle({ platform_id: SITE, stage: 'image', status: 'queued', ...fields });
    await runStage(queued);
    const [ran] = await q<ArticleRow>('SELECT * FROM articles WHERE id = $1', [queued.id]);
    const [session] = await q<{ summary: string }>('SELECT summary FROM agent_sessions WHERE article_id = $1', [queued.id]);
    return [ran.stage, ran.status, ran.error?.split('.')[0] ?? session.summary];
  };
  const HERO = 'https://images.example/hero.jpg';

  assert.deepEqual(await outcomeOf({ hero_image_url: HERO }), [
    'publish',
    'waiting_approval',
    'operator-supplied hero image — image search skipped',
  ]);
  assert.deepEqual(await outcomeOf({ frontmatter: { heroImage: HERO } }), [
    'publish',
    'waiting_approval',
    'hero image already set — keeping it',
  ]);
  assert.deepEqual(await outcomeOf({}), ['image', 'failed', 'image_agent is set to run on claude-opus-5']);
  assert.deepEqual(await outcomeOf({ stage: 'edit', hero_image_url: HERO }), ['edit', 'failed', 'editor is set to run on claude-opus-5']);
});

test("PunterGang's image stage draws its art on the image agent's model, so it needs the sign-in too", { skip }, async () => {
  await saveLlmSettings('peakodds', { prose_engine: 'claude', claude_auth: 'api_key' });
  clearSettingsCaches();
  const queued = await insertArticle({ platform_id: 'peakodds', category: 'AFL', stage: 'image', status: 'queued' });

  await runStage(queued);

  const [ran] = await q<ArticleRow>('SELECT * FROM articles WHERE id = $1', [queued.id]);
  assert.deepEqual([ran.stage, ran.status, ran.error?.split('.')[0]], ['image', 'failed', 'image_agent is set to run on claude-opus-5']);
});

test('an override is held to the engine its model id names, not the toggle', { skip }, async () => {
  await configure({ prose_engine: 'claude', claude_token: 'sk-ant-oat-set' });
  await setSetting(SITE, 'models', { writer: 'gpt-5.5', outliner: 'gemini-2.5-pro' });
  await assert.rejects(modelFor('writer', SITE), /^Error: writer is set to run on gpt-5\.5\. Codex engine not configured/);
  assert.equal(await modelFor('outliner', SITE), 'gemini-2.5-pro', 'a Gemini pick still fails at its first call, not here');
  assert.equal(await modelFor('editor', SITE), config.claude.modelDefault);
  assert.equal(await modelFor('image_agent', SITE), config.claude.modelDefault, 'the image agent looks at photos on the same engine');
});

test('the social copy runs on the engine the toggle names, and its own override wins', { skip }, async () => {
  await configure({ prose_engine: 'codex' });
  assert.equal(await socialCopyModel(SITE), config.codex.modelDefault);
  await setSetting(SITE, 'models', { social: 'claude-sonnet-5' });
  assert.equal(await socialCopyModel(SITE), 'claude-sonnet-5');
});
