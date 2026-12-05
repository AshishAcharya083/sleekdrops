// Where the image stage files the hero it found or generated. Every site
// uploads into one shared bucket with upsert on, so the platform folder is what
// keeps two sites' articles with the same slug from replacing each other's hero.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promptContextFromSeed } from './context.js';
import { runImageAgent, type ImageAgentDeps } from './imageAgent.js';
import { peakoddsSeed } from '../platform/peakodds/index.js';
import { sleekdropsSeed } from '../platform/sleekdrops/index.js';
import type { ArticleRow } from '../pipeline/types.js';

const PHOTO = { data: Buffer.from('photo'), mimeType: 'image/jpeg' };
const GENERATED = { data: Buffer.from('generated'), mimeType: 'image/png' };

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
    const result = await runImageAgent(ctx, article, 'vision-model', deps);

    assert.equal(result.source, 'found');
    assert.deepEqual(uploaded, [`heroes/${ctx.platform.id}/carlton-vs-collingwood-tips.jpg`]);
    assert.equal(result.heroImage, `https://storage.example/${uploaded[0]}`);
  });

  test(`a generated hero for ${ctx.platform.id} is stored in its platform folder`, async () => {
    const { deps, uploaded } = fakeWorld(false);
    const result = await runImageAgent(ctx, article, 'vision-model', deps);

    assert.equal(result.source, 'generated');
    assert.deepEqual(uploaded, [`heroes/${ctx.platform.id}/carlton-vs-collingwood-tips.png`]);
  });
}
