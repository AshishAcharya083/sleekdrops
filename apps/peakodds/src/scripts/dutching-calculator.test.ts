import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeDocument, FakeElement, asParentNode } from '../lib/browser-fakes.ts';
import { wireOddsFields } from './calculator-shell.ts';
import { pinSelectionsError } from './dutching-calculator.ts';

/** A dutching row's odds field as OddsField renders it, and the list's too-few-selections note. */
function selectionRow() {
  const document = new FakeDocument();
  const input = Object.assign(new FakeElement(document, { 'data-odds-input': '' }), { value: '' });
  const readout = Object.assign(new FakeElement(document, { 'data-odds-readout': '', hidden: '' }), { id: 'odds-d-1-readout' });
  const refusal = Object.assign(
    new FakeElement(document, { 'data-odds-refusal': '', hidden: '' }, [new FakeElement(document, { 'data-field-error-text': '' })]),
    { id: 'odds-d-1-refusal' },
  );
  const field = new FakeElement(document, { 'data-odds-field': '' }, [input, readout, refusal]);
  const row = new FakeElement(document, { 'data-dutch-row': '' }, [field]);
  const noteText = new FakeElement(document, { 'data-field-error-text': '' });
  const note = Object.assign(new FakeElement(document, { hidden: '' }, [noteText]), { id: 'dutch-selections-error' });
  return { row, input, refusal, note, noteText };
}

const asInput = (element: FakeElement) => element as unknown as HTMLInputElement;
const asElement = (element: FakeElement) => element as unknown as HTMLElement;

test('unreadable odds typed into the row holding the selections note keep their own refusal', () => {
  const { row, input, refusal, note, noteText } = selectionRow();
  wireOddsFields(asParentNode(row));
  pinSelectionsError(asElement(note), null, { input: asInput(input), reason: 'Enter odds for at least 2 selections' });
  assert.equal(noteText.textContent, 'Enter odds for at least 2 selections');
  assert.equal(input.attributes.get('aria-describedby'), 'dutch-selections-error');

  input.value = 'abc';
  input.dispatch('input');
  pinSelectionsError(asElement(note), asInput(input), null);

  assert.equal(note.hidden, true);
  assert.equal(refusal.hidden, false);
  assert.equal(input.attributes.get('aria-invalid'), 'true');
  assert.equal(input.attributes.get('aria-describedby'), 'odds-d-1-refusal');
});

test('readable odds typed into the row holding the selections note point it back at the readout', () => {
  const { row, input, note } = selectionRow();
  wireOddsFields(asParentNode(row));
  pinSelectionsError(asElement(note), null, { input: asInput(input), reason: 'Enter odds for at least 2 selections' });

  input.value = '2.50';
  input.dispatch('input');
  pinSelectionsError(asElement(note), asInput(input), null);

  assert.equal(note.hidden, true);
  assert.equal(input.attributes.get('aria-invalid'), 'false');
  assert.equal(input.attributes.get('aria-describedby'), 'odds-d-1-readout');
});
