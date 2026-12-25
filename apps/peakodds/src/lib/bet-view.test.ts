import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EMPTY_SELECTION, type Bet, type Selection } from './bet-calc.ts';
import { encodeBet } from './bet-state.ts';
import {
  betTypeChips,
  betView,
  bonusExample,
  linkableBet,
  placeTermsOptions,
  restoreBet,
  selectionView,
} from './bet-view.ts';

const selection = (odds: string, more: Partial<Selection> = {}): Selection => ({ ...EMPTY_SELECTION, odds, ...more });

const multi: Bet = {
  edition: 'au',
  type: 'multi',
  stake: '10',
  stakeIs: 'per-line',
  eachWay: false,
  placeTerms: null,
  selections: [selection('2.10'), selection('5/2')],
  bonus: null,
};

test('the AU chips offer a same game multi, Global doubles, trebles and round robins, with fixed counts badged', () => {
  const au = betTypeChips('au');
  const global = betTypeChips('global');
  assert.ok(au.some((chip) => chip.type === 'same-game-multi'));
  assert.ok(!au.some((chip) => chip.type === 'doubles'));
  assert.ok(!global.some((chip) => chip.type === 'same-game-multi'));
  assert.deepEqual(
    global.slice(0, 5).map((chip) => chip.label),
    ['Single', 'Accumulator', 'Doubles', 'Trebles', 'Round Robin'],
  );
  assert.equal(au.find((chip) => chip.type === 'lucky-15')?.legs, 4);
  assert.equal(au.find((chip) => chip.type === 'multi')?.legs, null);
});

test('AU leads its place terms with a place price; Global ends on it', () => {
  assert.equal(placeTermsOptions('au')[0].label, 'Place price');
  assert.equal(placeTermsOptions('global').at(-1)?.label, 'Place price');
  assert.ok(placeTermsOptions('global').some((option) => option.value === '1/4'));
});

// ---- URL restore ----

test('a copied link restores the whole bet on reload', () => {
  const bet: Bet = {
    ...multi,
    eachWay: true,
    placeTerms: { kind: 'fraction', fraction: '1/4' },
    stakeIs: 'total',
    selections: [
      selection('2.10', { winDeduction: 15, placeDeduction: 5 }),
      selection('6.00', { outcome: 'dead-heat', deadHeatRunners: 3, deadHeatFor: 'place' }),
      selection('4.60', { tote: true, placeOdds: '1.80', placeTerms: { kind: 'fraction', fraction: '1/5' } }),
    ],
  };
  assert.deepEqual(restoreBet(encodeBet(bet), 'au', { type: 'multi', eachWay: false }), bet);
});

test('an empty address opens the page preset with its fewest selections, empty', () => {
  const bet = restoreBet(new URLSearchParams(), 'global', { type: 'lucky-15', eachWay: false });
  assert.equal(bet.type, 'lucky-15');
  assert.equal(bet.selections.length, 4);
  assert.equal(bet.stake, '');
  assert.equal(bet.bonus, null);
  assert.ok(bet.selections.every((restored) => restored.odds === ''));
});

test('the each way page opens with each way on, asking for place terms rather than showing a return', () => {
  const bet = restoreBet(new URLSearchParams(), 'au', { type: 'single', eachWay: true });
  assert.equal(bet.eachWay, true);
  assert.equal(bet.placeTerms, null, 'place terms are never preset');
  assert.equal(betView({ ...bet, stake: '10', selections: [{ ...bet.selections[0], odds: '5.00' }] }).placePrompt, true);
});

test('a link naming a bet type the edition does not offer opens on the page preset, keeping its selections', () => {
  const trebles = encodeBet({
    ...multi,
    edition: 'global',
    type: 'trebles',
    selections: [selection('2.00'), selection('3.00'), selection('4.00')],
  });
  const onAu = restoreBet(trebles, 'au', { type: 'multi', eachWay: false });
  assert.equal(onAu.type, 'multi', 'trebles are a Global chip only');
  assert.deepEqual(
    onAu.selections.map((restored) => restored.odds),
    ['2.00', '3.00', '4.00'],
  );
  assert.equal(onAu.edition, 'au', 'a link never moves a bet between editions');
});

test('a restored bet keeps only what its form can show', () => {
  const noEachWay = restoreBet(
    encodeBet({ ...multi, selections: [selection('2.00', { outcome: 'placed' }), selection('3.00', { deadHeatFor: 'place' })] }),
    'au',
    { type: 'multi', eachWay: false },
  );
  assert.equal(noEachWay.selections[0].outcome, 'lost', 'placed pays nothing without each way');
  assert.equal(noEachWay.selections[1].deadHeatFor, 'win');

  const sameGameMulti = restoreBet(
    encodeBet({ ...multi, type: 'same-game-multi', eachWay: true, selections: [selection('7.50', { outcome: 'dead-heat', tote: true })] }),
    'au',
    { type: 'multi', eachWay: false },
  );
  assert.equal(sameGameMulti.eachWay, false);
  assert.deepEqual(sameGameMulti.selections, [selection('7.50')]);
});

test('a deduction or bonus that is not a number yet stays out of the link', () => {
  const linked = linkableBet({
    ...multi,
    type: 'lucky-15',
    selections: [selection('2.00', { winDeduction: Number.NaN }), selection('3.00'), selection('4.00'), selection('5.00')],
    bonus: { oneWinnerOddsMultiplier: Number.NaN, allWinnersPercent: Number.NaN, allWinnersOn: 'returns' },
  });
  assert.equal(linked.selections[0].winDeduction, 0);
  assert.doesNotMatch(encodeBet(linked).toString(), /NaN/);
});

test("a same game multi's link drops the place terms left over from an each way bet", () => {
  const linked = linkableBet({
    ...multi,
    type: 'same-game-multi',
    placeTerms: { kind: 'fraction', fraction: '1/4' },
    selections: [selection('7.50')],
  });
  assert.equal(encodeBet(linked).has('pt'), false);
});

// ---- What the page shows ----

test('a settled bet shows its stake, potential return, profit and every line of working', () => {
  const view = betView(multi);
  assert.deepEqual(view.figures, { stake: '$10.00', return: '$73.50', profit: '$63.50' });
  assert.equal(view.breakdown, '1 bet × $10.00 = $10.00 total stake');
  assert.equal(view.message, null);
  assert.equal(view.railNote, '2-leg multi · 1 bet');
  assert.equal(view.working?.lines, 1);
  assert.equal(view.working?.totalReturn, '$73.50');
});

test('an empty bet says what to enter, with no figure but dashes', () => {
  const view = betView(restoreBet(new URLSearchParams(), 'au', { type: 'trixie', eachWay: false }));
  assert.equal(view.message, 'Enter a stake and odds for 3 selections to see your return');
  assert.deepEqual(view.figures, {
    stake: { text: '-', tone: 'muted' },
    return: { text: '-', tone: 'muted' },
    profit: { text: '-', tone: 'muted' },
  });
  assert.equal(view.stakeHelp, '4 bets · enter a stake');
  assert.equal(view.stakeWaiting, true);
  assert.equal(view.working, null);
  assert.deepEqual(view.notes, []);
});

test('invalid odds stop the return and name the selection to fix; the odds field explains itself', () => {
  const view = betView({ ...multi, selections: [selection('2.10'), selection('5/0')] });
  assert.equal(view.message, 'Fix selection 2 to see your return');
  assert.deepEqual(view.figures.return, { text: '-', tone: 'muted' });
  assert.deepEqual(view.notes, [], "the odds field's own readout says why 5/0 cannot be read");
});

test('an invalid stake is explained beside the stake field', () => {
  const view = betView({ ...multi, stake: 'ten', selections: [selection('2.10'), selection('5/0')] });
  assert.equal(view.message, 'Fix the stake and selection 2 to see your return');
  assert.equal(view.notes.length, 1);
  assert.equal(view.notes[0].field, 'stake');
  assert.equal(view.notes[0].selection, null);
  assert.equal(view.stakeHelp, '1 bet', 'the help line leaves the refusal to the note');
});

test('an unreadable tote dividend or deduction gets its own note, as those fields have no readout', () => {
  const view = betView({
    ...multi,
    selections: [selection('abc', { tote: true }), selection('3.00', { winDeduction: 150 })],
  });
  assert.deepEqual(
    view.notes.map((note) => [note.field, note.selection]),
    [
      ['odds', 0],
      ['win-deduction', 1],
    ],
  );
  assert.equal(view.message, 'Fix selections 1 and 2 to see your return');
});

test('each way without place terms asks for them instead of showing a return', () => {
  const eachWay: Bet = { ...multi, eachWay: true };
  const view = betView(eachWay);
  assert.equal(view.placePrompt, true);
  assert.deepEqual(view.figures.return, { text: 'Choose place terms', tone: 'ask' });
  assert.deepEqual(view.figures.profit, { text: '-', tone: 'muted' });
  assert.equal(view.figures.stake, '$20.00');
  assert.equal(view.breakdown, '1 bet × $10.00 × 2 (each way) = $20.00 total stake');
  assert.equal(view.railNote, '2-leg multi · 1 bet · 2 with each way');

  const chosen = betView({ ...eachWay, placeTerms: { kind: 'fraction', fraction: '1/4' } });
  assert.equal(chosen.placePrompt, false);
  assert.equal(typeof chosen.figures.return, 'string');
});

test('every selection with its own place terms needs no terms for the bet', () => {
  const own = { kind: 'fraction', fraction: '1/5' } as const;
  const view = betView({
    ...multi,
    eachWay: true,
    selections: [selection('2.10', { placeTerms: own }), selection('5/2', { placeTerms: own })],
  });
  assert.equal(view.placePrompt, false);
});

test("a selection's terms row says whether it takes the bet's terms or its own", () => {
  const bet: Bet = { ...multi, eachWay: true, placeTerms: { kind: 'fraction', fraction: '1/4' } };
  const same = selectionView(bet, bet.selections[0], false);
  assert.equal(same.terms, true);
  assert.equal(same.termsValue, '1/4');
  assert.equal(same.termsSource, 'same as bet');
  assert.equal(same.useBetTerms, null);

  const own = selectionView(bet, selection('3.00', { placeTerms: { kind: 'fraction', fraction: '1/5' } }), false);
  assert.equal(own.termsValue, '1/5');
  assert.equal(own.termsSource, 'own terms');
  assert.equal(own.useBetTerms, "Use the bet's 1/4");

  const tote = selectionView(bet, selection('4.60', { tote: true }), true);
  assert.equal(tote.terms, false, 'tote dividends settle the place part');
  assert.equal(tote.placeDividend, true);
  assert.equal(tote.winDeduction, false, 'tote dividends already allow for deductions');
});

test('deductions are win and place fields on AU and one Rule 4 on Global', () => {
  const eachWay: Bet = { ...multi, eachWay: true };
  const au = selectionView(eachWay, eachWay.selections[0], true);
  assert.deepEqual([au.winDeduction, au.placeDeduction, au.rule4], [true, true, false]);
  const global = selectionView({ ...eachWay, edition: 'global' }, eachWay.selections[0], true);
  assert.deepEqual([global.winDeduction, global.placeDeduction, global.rule4], [false, false, true]);
});

test('the working names a dead heat for last place and what it divides', () => {
  const view = betView({
    ...multi,
    eachWay: true,
    placeTerms: { kind: 'fraction', fraction: '1/4' },
    selections: [selection('2.10'), selection('6.00', { outcome: 'dead-heat', deadHeatRunners: 2, deadHeatFor: 'place' })],
  });
  const why = view.working?.rows.flatMap((row) => row.why) ?? [];
  assert.ok(why.includes('Selection 2: dead heat for last place, 2 runners: place part divided by 2'));
});

test('a Lucky 15 caps its selections at 4 and explains why more cannot be added', () => {
  const view = betView(restoreBet(new URLSearchParams(), 'global', { type: 'lucky-15', eachWay: false }));
  assert.equal(view.count, '· 4 for a Lucky 15');
  assert.equal(view.addBlocked, 'A Lucky 15 takes 4 selections');
  assert.equal(view.canRemove, false);
  assert.equal(view.railNote, '4 selections · 15 bets');
});

test("the bonus example prices the first selection's boosted win part in the page's odds format", () => {
  const lucky: Bet = {
    ...multi,
    edition: 'global',
    type: 'lucky-15',
    selections: [selection('4/1'), selection('6/1'), selection('3/1'), selection('7/2')],
    bonus: { oneWinnerOddsMultiplier: 2, allWinnersPercent: 10, allWinnersOn: 'returns' },
  };
  assert.equal(bonusExample(lucky, 'fractional'), 'Win part only · a 4/1 winner is paid at 8/1');
  assert.equal(bonusExample(lucky, 'decimal'), 'Win part only · a 5.00 winner is paid at 9.00');
  const unpriced = { ...lucky, selections: [selection(''), ...lucky.selections.slice(1)] };
  assert.equal(bonusExample(unpriced, 'fractional'), 'Win part only · a 4/1 winner is paid at 8/1');
  const shortPriced = { ...lucky, selections: [selection('13/8'), ...lucky.selections.slice(1)] };
  assert.equal(bonusExample(shortPriced, 'fractional'), 'Win part only · a 13/8 winner is paid at 13/4');
  const elevenEighths = { ...lucky, selections: [selection('11/8'), ...lucky.selections.slice(1)] };
  assert.equal(bonusExample(elevenEighths, 'decimal'), 'Win part only · a 2.38 winner is paid at 3.75');
  const noMultiplier = { ...lucky, bonus: { ...lucky.bonus!, oneWinnerOddsMultiplier: Number.NaN } };
  assert.equal(bonusExample(noMultiplier, 'fractional'), 'Win part only');
});

test('a settled Lucky bonus is a row of the working that says when it pays', () => {
  const view = betView({
    ...multi,
    edition: 'global',
    type: 'lucky-15',
    stake: '1',
    selections: [selection('4/1'), selection('6/1'), selection('3/1'), selection('7/2')],
    bonus: { oneWinnerOddsMultiplier: 2, allWinnersPercent: 10, allWinnersOn: 'returns' },
  });
  const bonus = view.working?.rows.find((row) => row.kind === 'bonus');
  assert.ok(bonus);
  assert.ok(bonus.why.includes('It pays on exactly 1 winner (win part at 2× the odds) or all 4 (+10%)'));
});

test('the bonus terms write the all-winners percentage as every calculator percentage is written', () => {
  const view = betView({
    ...multi,
    edition: 'global',
    type: 'lucky-15',
    stake: '1',
    selections: [selection('4/1'), selection('6/1'), selection('3/1'), selection('7/2')],
    bonus: { oneWinnerOddsMultiplier: 2, allWinnersPercent: 12.345, allWinnersOn: 'returns' },
  });
  const bonus = view.working?.rows.find((row) => row.kind === 'bonus');
  assert.ok(bonus?.why.includes('It pays on exactly 1 winner (win part at 2× the odds) or all 4 (+12.35%)'));
});
