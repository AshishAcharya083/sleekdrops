// Where the image stage files the hero it found or generated. Every site
// uploads into one shared bucket with upsert on, so the platform folder is what
// keeps two sites' articles with the same slug from replacing each other's hero.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promptContextFromSeed } from './context.js';
import { runImageAgent, type ImageAgentDeps } from './imageAgent.js';
import { peakoddsSeed } from '../platform/peakodds/index.js';
import { sleekdropsSeed } from '../platform/sleekdrops/index.js';
import type { ImageModel } from '../llm/index.js';
import type { ArticleRow } from '../pipeline/types.js';

const PHOTO = { data: Buffer.from('photo'), mimeType: 'image/jpeg' };
const GENERATED = { data: Buffer.from('generated'), mimeType: 'image/png' };
const NANO_BANANA: ImageModel = 'gemini-2.5-flash-image';

const article = {
  id: '22222222-3333-4444-5555-666666666666',
  title: 'Carlton vs Collingwood tips',
  slug: 'carlton-vs-collingwood-tips',
  research: null,
  outline: null,
} as ArticleRow;

const contexts = [
  promptContextFromSeed(sleekdropsSeed, sleekdropsSeed.editions[0].id),
  promptContextFromSeed(peakoddsSeed, peakoddsSeed.editions[0].id),
];

/** Fakes for every outside call, recording the object names uploaded. */
function fakeWorld(webImageIsUsable: boolean): { deps: ImageAgentDeps; uploaded: string[] } {
  const uploaded: string[] = [];
  const deps: ImageAgentDeps = {
    storageConfigured: () => true,
    searchImages: async () => [{ url: 'https://example.com/photo.jpg', description: 'a photo' }],
    downloadImage: async () => PHOTO,
    vetImage: async () => ({
      related: webImageIsUsable,
      watermarkOrOverlay: false,
      usableQuality: true,
      alt: 'A photo',
    }),
    generateImage: async () => GENERATED,
    uploadImage: async (objectName) => {
      uploaded.push(objectName);
      return `https://storage.example/${objectName}`;
    },
  };
  return { deps, uploaded };
}

for (const ctx of contexts) {
  test(`a hero found on the web for ${ctx.platform.id} is stored in its platform folder`, async () => {
    const { deps, uploaded } = fakeWorld(true);
    const result = await runImageAgent(ctx, article, 'vision-model', NANO_BANANA, deps);

    assert.equal(result.source, 'found');
    assert.deepEqual(uploaded, [`heroes/${ctx.platform.id}/carlton-vs-collingwood-tips.jpg`]);
    assert.equal(result.heroImage, `https://storage.example/${uploaded[0]}`);
  });

  test(`a generated hero for ${ctx.platform.id} is stored in its platform folder`, async () => {
    const { deps, uploaded } = fakeWorld(false);
    const result = await runImageAgent(ctx, article, 'vision-model', NANO_BANANA, deps);

    assert.equal(result.source, 'generated');
    assert.deepEqual(uploaded, [`heroes/${ctx.platform.id}/carlton-vs-collingwood-tips.png`]);
  });
}

test("the fallback hero is generated with the platform's image model", async () => {
  const { deps } = fakeWorld(false);
  const models: ImageModel[] = [];
  deps.generateImage = async (_prompt, model) => {
    models.push(model);
    return GENERATED;
  };
  const result = await runImageAgent(contexts[0], article, 'vision-model', 'gemini-3-pro-image-preview', deps);

  assert.deepEqual(models, ['gemini-3-pro-image-preview']);
  assert.equal(result.source, 'generated');
  assert.equal(result.heroAlt, 'Illustrative image: Carlton vs Collingwood tips');
  assert.match(result.summary, /generated one with gemini-3-pro-image-preview → /);
});

test('a hero whose chosen model fails is made by Nano Banana, still labelled as generated', async () => {
  const { deps, uploaded } = fakeWorld(false);
  const models: ImageModel[] = [];
  deps.generateImage = async (_prompt, model) => {
    models.push(model);
    if (model !== NANO_BANANA) throw new Error('Imagen API is only accessible to billed users');
    return GENERATED;
  };
  const result = await runImageAgent(contexts[0], article, 'vision-model', 'imagen-4.0-generate-001', deps);

  assert.deepEqual(models, ['imagen-4.0-generate-001', NANO_BANANA]);
  assert.equal(uploaded.length, 1);
  assert.equal(result.source, 'generated');
  assert.equal(result.heroAlt, 'Illustrative image: Carlton vs Collingwood tips');
  assert.match(
    result.summary,
    /generated one with gemini-2\.5-flash-image \(fallback after imagen-4\.0-generate-001 failed: Imagen API is only accessible to billed users\) → /,
  );
});

test('no hero is set only when both the chosen model and Nano Banana fail', async () => {
  const { deps, uploaded } = fakeWorld(false);
  deps.generateImage = async (_prompt, model) => {
    throw new Error(`${model} is down`);
  };
  const result = await runImageAgent(contexts[0], article, 'vision-model', 'gemini-3-pro-image-preview', deps);

  assert.deepEqual(uploaded, []);
  assert.equal(result.heroImage, null);
  assert.equal(result.source, null);
  assert.match(
    result.summary,
    /generation failed \(gemini-3-pro-image-preview failed \(gemini-3-pro-image-preview is down\), then gemini-2\.5-flash-image failed \(gemini-2\.5-flash-image is down\)\)/,
  );
});

test('a failing Nano Banana pick is not tried twice', async () => {
  const { deps } = fakeWorld(false);
  const models: ImageModel[] = [];
  deps.generateImage = async (_prompt, model) => {
    models.push(model);
    throw new Error('no image data');
  };
  const result = await runImageAgent(contexts[0], article, 'vision-model', NANO_BANANA, deps);

  assert.deepEqual(models, [NANO_BANANA]);
  assert.equal(result.heroImage, null);
});
