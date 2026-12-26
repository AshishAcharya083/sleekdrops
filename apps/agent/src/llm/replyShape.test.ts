import { test } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { shapeOf } from './replyShape.js';

test('a schema is printed as the JSON it asks for', () => {
  const schema = z.object({
    label: z.string(),
    value: z.number(),
    shown: z.boolean(),
    kind: z.enum(['bar', 'line']),
    points: z.array(z.object({ at: z.string() })),
    range: z.tuple([z.number(), z.number()]),
  });
  assert.equal(
    shapeOf(schema),
    '{"label": text, "value": number, "shown": true | false, "kind": "bar" | "line", "points": [{"at": text}, ...], "range": [number, number]}',
  );
});

test('a field says what it holds, whether it may be left out, and which of its values are offered here', () => {
  const schema = z
    .object({
      why: z.string().describe('one sentence'),
      note: z.string().optional(),
      edits: z.array(z.string()).default([]),
      pick: z.number().nullable(),
      kind: z.enum(['bar', 'line', 'pie']),
    })
    .refine(() => true);
  assert.equal(
    shapeOf(schema, { kind: ['bar', 'line'] }),
    '{"why": text (one sentence), "note"?: text, "edits": [text, ...], "pick": number | null, "kind": "bar" | "line"}',
  );
});
