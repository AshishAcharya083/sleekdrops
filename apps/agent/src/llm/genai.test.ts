// Which Gemini API call each image model goes through, and what comes back.
// The client is a stand-in that records its calls, and the shared credential
// row is answered by a stub, so nothing here reaches Google or a database.
import '../db/noDatabase.js';
import { beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';

const { pool } = await import('../db/pool.js');
const { clearSettingsCaches } = await import('../lib/settingsCache.js');
const { generateImage } = await import('./genai.js');
const { IMAGE_MODELS, NANO_BANANA } = await import('./index.js');
const { withModelStub } = await import('./modelStub.js');

import type { GenaiClient, GenaiDeps } from './genai.js';
import type { ImageModel } from './index.js';
import type { StubbedCall } from './modelStub.js';

const PNG = Buffer.from('png-bytes');

mock.method(pool, 'query', async () => ({ rows: [{ value: { gemini_api_key: 'AIza-test-only' } }] }));
beforeEach(() => clearSettingsCaches());

/** A client that answers both image calls with `PNG`, recording what it was asked. */
function recordingClient(over: Partial<GenaiClient['models']> = {}): { deps: GenaiDeps; calls: Array<[string, unknown]> } {
  const calls: Array<[string, unknown]> = [];
  const models: GenaiClient['models'] = {
    generateContent: async (params) => {
      calls.push(['generateContent', params]);
      return { candidates: [{ content: { parts: [{ inlineData: { data: PNG.toString('base64'), mimeType: 'image/png' } }] } }] };
    },
    generateImages: async (params) => {
      calls.push(['generateImages', params]);
      return { generatedImages: [{ image: { imageBytes: PNG.toString('base64'), mimeType: 'image/jpeg' } }] };
    },
    ...over,
  };
  return { deps: { createClient: () => ({ models }) }, calls };
}

for (const model of ['gemini-2.5-flash-image', 'gemini-3-pro-image-preview'] as const) {
  test(`${model} generates through generateContent at 16:9`, async () => {
    const { deps, calls } = recordingClient();
    const image = await generateImage('a calm product shot', model, deps);

    assert.deepEqual(calls, [
      [
        'generateContent',
        {
          model,
          contents: 'a calm product shot',
          config: { responseModalities: ['IMAGE'], imageConfig: { aspectRatio: '16:9' } },
        },
      ],
    ]);
    assert.deepEqual(image, { data: PNG, mimeType: 'image/png' });
  });
}

test('Imagen 4 generates one 16:9 image through generateImages', async () => {
  const { deps, calls } = recordingClient();
  const image = await generateImage('a calm product shot', 'imagen-4.0-generate-001', deps);

  assert.deepEqual(calls, [
    [
      'generateImages',
      {
        model: 'imagen-4.0-generate-001',
        prompt: 'a calm product shot',
        config: { numberOfImages: 1, aspectRatio: '16:9' },
      },
    ],
  ]);
  assert.deepEqual(image, { data: PNG, mimeType: 'image/jpeg' });
});

test('an Imagen reply with no image is a failure that says why it was filtered', async () => {
  const { deps } = recordingClient({
    generateImages: async () => ({ generatedImages: [{ raiFilteredReason: 'blocked by safety filters' }] }),
  });

  await assert.rejects(
    generateImage('a calm product shot', 'imagen-4.0-generate-001', deps),
    { message: 'image model returned no image data (filtered: blocked by safety filters)' },
  );
});

test('a Gemini image reply with no image part is a failure', async () => {
  const { deps } = recordingClient({ generateContent: async () => ({ candidates: [] }) });

  await assert.rejects(generateImage('a calm product shot', NANO_BANANA, deps), {
    message: 'image model returned no image data',
  });
});

test('the test model stub answers every image model and records which one was asked', async () => {
  const calls: StubbedCall[] = [];
  const stub = async (call: StubbedCall) => {
    calls.push(call);
    return PNG.toString('base64');
  };
  for (const model of IMAGE_MODELS) {
    const image = await withModelStub(stub, () => generateImage('a prompt', model));
    assert.deepEqual(image, { data: PNG, mimeType: 'image/png' });
  }
  assert.deepEqual(
    calls.map((call) => [call.kind, call.model]),
    IMAGE_MODELS.map((model: ImageModel) => ['image', model]),
  );
});
