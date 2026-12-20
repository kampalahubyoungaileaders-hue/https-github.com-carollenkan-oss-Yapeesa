import assert from 'node:assert/strict';
import test from 'node:test';
import type { LenderCollections } from '@yapesa/api-client';
import { lenderAgeing } from '../src/lender-ageing.ts';

const date = (days: number) =>
  new Date(Date.UTC(2026, 11, 20 - days)).toISOString().slice(0, 10);
const row = (age: number, principal = '1.000001') => ({
  loan: String(age + 2),
  account: 'A',
  member: '1',
  due: date(age),
  principal,
  interest: '0',
  fees: '0',
  penalties: '0',
  total: principal,
  overdue: age > 0,
});

test('buckets whole calendar days at each boundary and retains six decimal places', () => {
  const data: LenderCollections = {
    currency: 'UGX',
    office: '1',
    as_of: date(0),
    total: '9.000009',
    rows: [-1, 0, 1, 30, 31, 60, 61, 90, 91].map((age) => row(age)),
  };
  const bands = lenderAgeing(data);
  assert.deepEqual(
    bands.map((x) => x.instalments),
    [2, 2, 2, 2, 1],
  );
  assert.deepEqual(
    bands.map((x) => x.total),
    ['2.000002', '2.000002', '2.000002', '2.000002', '1.000001'],
  );
});

test('rejects contradictory amounts, invalid dates and missing reporting dates', () => {
  const data: LenderCollections = {
    currency: 'UGX',
    office: '1',
    as_of: date(0),
    total: '9007199254740993.5',
    rows: [row(31, '9007199254740993.5')],
  };
  assert.equal(lenderAgeing(data)[2]?.total, data.total);
  assert.throws(
    () => lenderAgeing({ ...data, total: '9007199254740993.49' }),
    /do not reconcile/,
  );
  assert.throws(
    () => lenderAgeing({ ...data, rows: [{ ...data.rows[0]!, fees: '1' }] }),
    /does not reconcile/,
  );
  assert.throws(
    () =>
      lenderAgeing({
        ...data,
        rows: [{ ...data.rows[0]!, due: '2026-11-31' }],
      }),
    /Invalid lender collection date/,
  );
  assert.throws(
    () => lenderAgeing({ ...data, as_of: null }),
    /Missing lender collection date/,
  );
  assert(
    lenderAgeing({ ...data, as_of: null, rows: [], total: '0' }).every(
      ({ instalments }) => instalments === 0,
    ),
  );
});
