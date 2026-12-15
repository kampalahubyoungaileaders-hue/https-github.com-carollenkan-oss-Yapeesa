import test from 'node:test';
import assert from 'node:assert/strict';
import {
  physicalCash,
  cashCountEvidence,
  cashCountAmounts,
  sameCashEvidence,
} from './sacco-cash-count.js';
const identity = {
  organisation: 'org',
  version: 'version',
  endpoint_hash: 'hash',
  teller: '7',
  cashier: '8',
  staff: '9',
  currency: 'UGX',
  digits: 2,
};
const assignment = {
  id: '8',
  tellerId: '7',
  staffId: '9',
  startDate: ['2026', '12', '6'],
  endDate: ['2026', '12', '6'],
};
const raw = {
  tellerId: '7',
  cashierId: '8',
  currency: 'UGX',
  source: 'verified-native-cash-report-v1',
  sumCashAllocation: '100.25',
  sumInwardCash: '10.00',
  sumOutwardCash: '5.00',
  sumCashSettlement: '40.00',
  netCash: '65.25',
  cashierTransactions: { totalFilteredRecords: '4' },
};
test('saved counts use exact minor units, daily native assignments and original staff identity', () => {
  const evidence = cashCountEvidence(identity, assignment, raw);
  assert.equal(evidence.identity.start, '2026-12-06');
  assert.equal(evidence.totals['expected'], '6525');
  assert.deepEqual(
    cashCountAmounts(evidence.totals['expected']!, physicalCash('65.25', 2)),
    { expected: '6525', counted: '6525', variance: '0', balanced: true },
  );
  assert.equal(
    cashCountAmounts('6525', physicalCash('65.24', 2)).balanced,
    false,
  );
  assert.throws(
    () =>
      cashCountEvidence(
        identity,
        { ...assignment, endDate: ['2026', '12', '7'] },
        raw,
      ),
    { code: 'SACCO_DAILY_ASSIGNMENT_REQUIRED' },
  );
  assert.throws(
    () => cashCountEvidence(identity, { ...assignment, staffId: '10' }, raw),
    { code: 'INVALID_FINERACT_RESPONSE' },
  );
  assert.throws(
    () => cashCountEvidence({ ...identity, digits: 0 }, assignment, raw),
    { code: 'SACCO_CASH_COUNT_PRECISION' },
  );
});
test('count validation cannot round away a discrepancy, accept negative cash or overflow signed minor units', () => {
  for (const value of ['65.251', '-1', '1e2', 'NaN', ''])
    assert.throws(() => physicalCash(value, 2));
  assert.equal(physicalCash('9007199254740993.20', 2), '900719925474099320');
  assert.throws(() => physicalCash('92233720368547758.08', 2), {
    code: 'SACCO_CASH_COUNT_LIMIT',
  });
  assert.throws(
    () => cashCountAmounts('-9223372036854775808', '9223372036854775807'),
    { code: 'SACCO_CASH_COUNT_LIMIT' },
  );
});
test('fresh-book comparison is stable under JSON key order and detects changed totals, assignments or connection versions', () => {
  const a = cashCountEvidence(identity, assignment, raw);
  assert(
    sameCashEvidence(a, {
      source: a.source,
      totals: a.totals,
      identity: a.identity,
    }),
  );
  assert(
    !sameCashEvidence(
      a,
      cashCountEvidence({ ...identity, version: 'new' }, assignment, raw),
    ),
  );
  assert(
    !sameCashEvidence(
      a,
      cashCountEvidence(identity, assignment, { ...raw, netCash: '65.24' }),
    ),
  );
});
