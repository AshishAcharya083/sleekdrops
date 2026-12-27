import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BETTING_TERM_LIMITS, bettingTermProblems, bettingTermsIn } from './bettingTerms.js';

const DEK = 'What the series score means for the Boxing Day Test markets, where the evidence points, and the one bet worth a look before the first ball.';

test('a title and description that each carry a natural betting term pass', () => {
  assert.deepEqual(bettingTermProblems({ seoTitle: 'Boxing Day Test betting: what the series score means', dek: DEK }), []);
});

test('a news title with no betting term is sent back for its title alone', () => {
  const problems = bettingTermProblems({ seoTitle: 'Trans-Tasman Trophy: the series score', dek: DEK });
  assert.deepEqual(
    problems.map(({ field, message }) => [field, message]),
    [['SEO title', 'the SEO title carries no betting term']],
  );
});

test('an empty description carries no betting term', () => {
  const problems = bettingTermProblems({ seoTitle: 'Swans v Lions tips', dek: '' });
  assert.deepEqual(problems.map(({ field }) => field), ['meta description']);
});

test('a term repeated in a field is stuffing, whatever its case', () => {
  const [problem] = bettingTermProblems({ seoTitle: 'Bet on the Ashes? The bet to take', dek: DEK });
  assert.equal(problem.message, 'the SEO title repeats "bet"');
});

test('more distinct terms than a field allows is stuffing', () => {
  const seoTitle = 'Ashes betting odds tips';
  assert.ok(bettingTermsIn(seoTitle).length > BETTING_TERM_LIMITS['SEO title']);
  const [problem] = bettingTermProblems({ seoTitle, dek: DEK });
  assert.equal(problem.message, 'the SEO title stuffs 3 betting terms (betting, odds, tips)');
});

test('a term is only a whole word: a name or another word that holds one does not count', () => {
  assert.deepEqual(bettingTermsIn('Alphabet bet365 Oddsmakers'), []);
  assert.deepEqual(bettingTermsIn('The ODDS, the Markets.'), ['odds', 'markets']);
});
