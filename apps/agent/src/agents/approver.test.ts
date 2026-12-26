// The closing check's answer, before anything is decided from it. Both of the
// approver's prompts are pinned in prompts.snapshot.test.ts, and what an answer
// comes to is covered in pipeline/approval.test.ts.
import '../lib/testOffline.js';
import '../db/noDatabase.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { UsageTracker } from '../llm/index.js';
import { withModelStub } from '../llm/modelStub.js';
import { peakoddsSeed } from '../platform/peakodds/index.js';
import { type ClosingInput, ISSUE_VERDICTS, isIssueVerdict, runClosingCheck } from './approver.js';
import { promptContextFromSeed } from './context.js';

const page: ClosingInput['page'] = { title: 'Title', dek: 'Dek', body: 'Body.', tags: [], heroAlt: null, beside: {}, sources: [] };
const input: ClosingInput = {
  page,
  evidence: null,
  points: ['The date is wrong.', 'The price is wrong.'],
  changes: [{ field: 'body', before: 'It costs $9.', after: '' }],
};

test('only a known verdict on an issue is accepted', () => {
  for (const verdict of ISSUE_VERDICTS) assert.equal(isIssueVerdict(verdict), true, verdict);
  for (const value of ['fixed', 'Open', '', null, undefined]) assert.equal(isIssueVerdict(value), false, String(value));
});

test('a closing check that leaves out a line, or answers one it was not given, is asked again', async () => {
  const cleared = (...numbers: number[]) => ({ checks: numbers.map((number) => ({ number, ok: true, why: '' })) });
  for (const slip of [cleared(1, 3), cleared(1, 2, 4), cleared(1, 2, 3, 4), cleared()]) {
    const prompts: string[] = [];
    const answers = [slip, cleared(3, 1, 2)];
    const reply = await withModelStub(
      async ({ prompt }) => JSON.stringify(answers[prompts.push(prompt) - 1]),
      () => runClosingCheck(promptContextFromSeed(peakoddsSeed, 'au'), input, 'approver-model', new UsageTracker()),
    );
    assert.deepEqual(reply, cleared(3, 1, 2));
    assert.match(prompts[1], /answer every line from 1 to 3, and no other/);
  }
});
