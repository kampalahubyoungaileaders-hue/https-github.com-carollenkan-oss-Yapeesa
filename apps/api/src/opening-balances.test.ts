import assert from 'node:assert/strict';
import test from 'node:test';
import {
  planOpeningBalances,
  verifyOpeningJournal,
} from './opening-balances.js';
import type { OpeningJournalRow } from './opening-balances.js';

function fixture() {
  return {
    officeId: '1',
    contraId: '50',
    currencyCode: 'UGX',
    transactionDate: '2026-11-01',
    digits: 2,
    controls: { debitMinor: '901234567890123', creditMinor: '901234567890123' },
    balances: [
      { source: 'capital', debit: '0', credit: '9012345678901.23' },
      { source: 'cash', debit: '9012345678901.23', credit: '0' },
      { source: 'loans', debit: '0', credit: '0' },
    ] satisfies [object, object, object],
    mapping: [
      { source: 'cash', glAccountId: '2', kind: 'ledger' },
      { source: 'capital', glAccountId: '3', kind: 'ledger' },
      { source: 'loans', glAccountId: '4', kind: 'subledger' },
    ] satisfies [object, object, object],
  };
}

test('opening balance plan preserves exact amounts and fingerprints the reviewed inputs', () => {
  const input = fixture();
  const plan = planOpeningBalances(input);
  assert.deepEqual(plan.journal.debits, [
    { glAccountId: '2', amount: '9012345678901.23' },
  ]);
  assert.deepEqual(plan.journal.credits, [
    { glAccountId: '3', amount: '9012345678901.23' },
  ]);
  input.mapping.reverse();
  input.balances.reverse();
  assert.equal(planOpeningBalances(input).fingerprint, plan.fingerprint);
  input.transactionDate = '2026-11-02';
  assert.notEqual(planOpeningBalances(input).fingerprint, plan.fingerprint);
});

test('opening balance plan blocks missing and ambiguous mappings and nonzero subledger controls', () => {
  const input = fixture();
  assert.throws(
    () => planOpeningBalances({ ...input, mapping: input.mapping.slice(1) }),
    /requires one mapping/,
  );
  assert.throws(
    () => planOpeningBalances({ ...input, contraId: '2' }),
    /reserved clearing account/,
  );
  input.mapping[1].glAccountId = '2';
  assert.throws(() => planOpeningBalances(input), /Duplicate/);
  input.mapping[1].glAccountId = '3';
  input.mapping[1].source = 'capital-other';
  assert.throws(() => planOpeningBalances(input), /match the mapping exactly/);
  input.mapping[1].source = 'capital';
  input.balances[2].debit = '0.01';
  assert.throws(() => planOpeningBalances(input), /linked subledger import/);
});

test('opening balance plan blocks rounding, unbalanced accounts and inconsistent reviewed totals', () => {
  const input = fixture();
  assert.throws(
    () => planOpeningBalances({ ...input, transactionDate: '2026-02-31' }),
    /Invalid opening-balance date/,
  );
  assert.throws(
    () => planOpeningBalances({ ...input, digits: 0 }),
    /fractional minor unit/,
  );
  input.balances[0].credit = '9012345678901.24';
  assert.throws(
    () => planOpeningBalances(input),
    /debits and credits must match/,
  );
  input.balances[1].debit = '9012345678901.24';
  assert.throws(
    () => planOpeningBalances(input),
    /reviewed trial-balance totals/,
  );
});

test('journal verification checks the exact postings and clearing pairs', () => {
  const plan = planOpeningBalances(fixture());
  const entry = {
    office: '1',
    currency: 'UGX',
    date: '2026-11-01',
    manual: true,
    reversed: false,
    transaction: 'abc123',
    amount: '9012345678901.230000',
  };
  const rows: [
    OpeningJournalRow,
    OpeningJournalRow,
    OpeningJournalRow,
    OpeningJournalRow,
  ] = [
    { ...entry, id: '10', account: '2', side: 'debit' },
    { ...entry, id: '11', account: '50', side: 'credit' },
    { ...entry, id: '12', account: '3', side: 'credit' },
    { ...entry, id: '13', account: '50', side: 'debit' },
  ];
  assert.equal(
    verifyOpeningJournal(plan, 'abc123', [...rows].reverse()).journalRows,
    4,
  );
  assert.throws(
    () => verifyOpeningJournal(plan, 'abc124', rows),
    /journal metadata/,
  );
  assert.throws(
    () => verifyOpeningJournal(plan, 'abc123', rows.slice(1)),
    /do not match/,
  );
  assert.throws(
    () => verifyOpeningJournal(plan, 'abc123', [...rows, rows[0]]),
    /journal metadata/,
  );
  assert.throws(
    () =>
      verifyOpeningJournal(plan, 'abc123', [
        { ...rows[0], reversed: true },
        ...rows.slice(1),
      ]),
    /journal metadata/,
  );
  assert.throws(
    () =>
      verifyOpeningJournal(plan, 'abc123', [
        { ...rows[0], account: '4' },
        ...rows.slice(1),
      ]),
    /do not match/,
  );
});
