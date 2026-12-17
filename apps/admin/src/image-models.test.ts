import { test } from 'node:test';
import assert from 'node:assert/strict';

import { IMAGE_MODEL_LABELS, IMAGE_MODELS, isImageModel, shownImageModel } from './image-models.ts';

// The agent refuses any other value: apps/agent/src/llm/engines.test.ts pins its copy to the same list.
test('the picker offers Nano Banana, Nano Banana Pro and Imagen 4, in that order', () => {
  assert.deepEqual(IMAGE_MODELS, ['gemini-2.5-flash-image', 'gemini-3-pro-image-preview', 'imagen-4.0-generate-001']);
  assert.deepEqual(
    IMAGE_MODELS.map((model) => IMAGE_MODEL_LABELS[model]),
    ['Nano Banana (default)', 'Nano Banana Pro', 'Imagen 4'],
  );
});

test('a site with no saved image model shows Nano Banana', () => {
  assert.equal(shownImageModel(undefined), 'gemini-2.5-flash-image');
  assert.equal(shownImageModel('imagen-4.0-generate-001'), 'imagen-4.0-generate-001');
  assert.equal(shownImageModel('imagen-3.0-retired'), 'gemini-2.5-flash-image');
});

test('only an offered model is an image model', () => {
  assert.equal(isImageModel('gemini-3-pro-image-preview'), true);
  assert.equal(isImageModel('dall-e-3'), false);
  assert.equal(isImageModel(''), false);
});
