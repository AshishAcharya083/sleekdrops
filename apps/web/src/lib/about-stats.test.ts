import { test } from 'node:test';
import assert from 'node:assert/strict';
import { brandSuppliedCount } from './about-stats.ts';

test('a recorded brand sample and a loaned review unit both count as brand-supplied', () => {
  assert.equal(
    brandSuppliedCount([
      { data: { product: { provenance: 'brand-sample' } } },
      { data: { reviewUnit: { acquisition: 'loan' } } },
      { data: { product: { provenance: 'retail' } } },
      { data: { product: { provenance: 'not-hands-on' } } },
      { data: { reviewUnit: { acquisition: 'retail' } } },
      { data: { reviewUnit: { acquisition: 'none' } } },
      { data: { product: {} } },
      { data: {} },
    ]),
    2,
  );
});

test('a review recording both a brand sample and its loan is one product, counted once', () => {
  assert.equal(
    brandSuppliedCount([{ data: { product: { provenance: 'brand-sample' }, reviewUnit: { acquisition: 'loan' } } }]),
    1,
  );
});

test('with nothing published, nothing is brand-supplied', () => {
  assert.equal(brandSuppliedCount([]), 0);
});
