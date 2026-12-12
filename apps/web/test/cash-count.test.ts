import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { cashCount } from '../src/cash-count.js';
import { formatSnapshotAmount } from '../src/import-reconciliation.js';
test('cash count preserves large balances, signs, fractions and zero without rounding', () => {
  assert.deepEqual(
    cashCount('9007199254740993.200000', '9007199254740993.19', 2),
    {
      expected: '9007199254740993.20',
      counted: '9007199254740993.19',
      variance: '-0.01',
      outcome: 'shortage',
    },
  );
  assert.equal(cashCount('-1', '0', 0).variance, '1');
  assert.equal(cashCount('0', '0', 6).outcome, 'balanced');
  for (const [expected, counted, digits] of [
    ['1', '-1', 2],
    ['1.001', '1', 2],
    ['1', '1.001', 2],
    ['1e2', '100', 2],
    ['1', '', 2],
    ['1', '1', 7],
    ['1', '1', NaN],
  ] as const)
    assert.throws(() => cashCount(expected, counted, digits));
});
test('variance always equals physical count minus book balance in exact minor units', () => {
  fc.assert(
    fc.property(
      fc.bigInt({ min: -(10n ** 25n), max: 10n ** 25n }),
      fc.bigInt({ min: 0n, max: 10n ** 25n }),
      fc.integer({ min: 0, max: 6 }),
      (book, actual, digits) => {
        const result = cashCount(
          formatSnapshotAmount(book, digits),
          formatSnapshotAmount(actual, digits),
          digits,
        );
        assert.equal(
          result.variance,
          formatSnapshotAmount(actual - book, digits),
        );
        assert.equal(
          result.outcome,
          actual === book ? 'balanced' : actual < book ? 'shortage' : 'surplus',
        );
      },
    ),
  );
});
