// What the Gemini engine is asked: pictures go in as parts of the one message.
import '../lib/testOffline.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { geminiParts } from './gemini.js';

test('each picture goes before the prompt, after its label', () => {
  const jpeg = Buffer.from('a photo');
  assert.deepEqual(geminiParts({ prompt: 'Pick one.', images: [{ label: 'Photo 1', jpeg }] }), [
    { text: 'Photo 1' },
    { inlineData: { mimeType: 'image/jpeg', data: jpeg.toString('base64') } },
    { text: 'Pick one.' },
  ]);
});

test('a prompt with no pictures is one part', () => {
  assert.deepEqual(geminiParts({ prompt: 'Write the intro.' }), [{ text: 'Write the intro.' }]);
});
