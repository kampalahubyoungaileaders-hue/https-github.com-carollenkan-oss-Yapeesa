import assert from 'node:assert/strict';
import test from 'node:test';
import {
  compareCashJournals,
  type CashJournalMovement,
} from './sacco-cash-journal.js';

const line = {
  id: '1',
  office: '12',
  account: '7',
  batch: 'journal',
  amount: '600.000000',
  direction: '2',
  savings: null,
  loan: null,
  client: null,
  share: null,
  manual: false,
  correction: false,
};
const cash = (journal: object[], transfers: object[], teller = '8') => ({
  columnHeaders: ['vault', 'teller', 'journal_rows', 'transfer_rows'].map(
    (columnName) => ({ columnName }),
  ),
  data: [
    { row: ['7', teller, JSON.stringify(journal), JSON.stringify(transfers)] },
  ],
});
const movements: CashJournalMovement[] = [
  {
    reference: 'savings:50',
    posting_office: '12',
    direction: 'in',
    amount: '600',
  },
  {
    reference: 'loan:60',
    posting_office: '13',
    direction: 'out',
    amount: '2.25',
  },
];
test('cross-checks exact journal direction, asset movement and office against proved drawer transactions', () => {
  const rows = [
    { ...line, savings: '50' },
    {
      ...line,
      id: '2',
      office: '13',
      loan: '60',
      direction: '1',
      amount: '2.25',
    },
  ];
  assert.deepEqual(
    compareCashJournals(cash(rows, []), movements).exceptions,
    [],
  );
  const before = compareCashJournals(cash(rows.slice(0, 1), []), movements);
  const after = compareCashJournals(
    cash([{ ...rows[0], amount: '699' }, rows[1]!], []),
    movements,
  );
  assert.deepEqual(before.exceptions, [
    { reference: 'loan:60', reason: 'amount_mismatch' },
  ]);
  assert.deepEqual(after.exceptions, [
    { reference: 'savings:50', reason: 'amount_mismatch' },
  ]);
  assert.notEqual(before.evidence_hash, after.evidence_hash);
  const differentBranch = compareCashJournals(
    cash([{ ...line, office: '99', savings: '50' }], []),
    movements.slice(0, 1),
  );
  assert.deepEqual(differentBranch.exceptions, [
    { reference: 'savings:50', reason: 'amount_mismatch' },
    { reference: '99/savings:50', reason: 'custody_missing' },
  ]);
});

test('vault/drawer journal pairs corroborate counts by office, amount and direction without reusing a pair', () => {
  const rows = [
    { ...line, account: '8' },
    { ...line, id: '2', direction: '1' },
  ];
  const transfer = { id: '10', office: '12', direction: '101', amount: '600' };
  const result = compareCashJournals(
    cash(rows, [transfer, { ...transfer, id: '11' }]),
    [],
  );
  assert.deepEqual(result.exceptions, [
    { reference: 'cashier:11', reason: 'transfer_missing' },
  ]);
  assert.equal(result.unmatched_transfers, 0);
  assert.equal(compareCashJournals(cash(rows, []), []).unmatched_transfers, 1);
  const ambiguous = compareCashJournals(cash(rows, [transfer], '7'), []);
  assert.equal(ambiguous.mapping_ready, false);
  assert.equal(ambiguous.exceptions.length, 3);
});

test('manual, reversed, share and client-fee journals require investigation', () => {
  const result = compareCashJournals(
    cash(
      [
        { ...line, manual: true },
        { ...line, id: '2', correction: true, savings: '50' },
        { ...line, id: '3', share: '9' },
        { ...line, id: '4', client: '11' },
      ],
      [],
    ),
    [],
  );
  assert.deepEqual(result.exceptions, [
    { reference: 'journal:1', reason: 'manual' },
    { reference: 'journal:2', reason: 'correction' },
    { reference: 'journal:3', reason: 'share_or_fee' },
    { reference: 'journal:4', reason: 'share_or_fee' },
  ]);
  assert.throws(
    () => compareCashJournals(cash(Array(501).fill(line), []), []),
    {
      code: 'SACCO_CASH_JOURNAL_LIMIT',
    },
  );
  assert.throws(() => compareCashJournals(cash([line, line], []), []), {
    code: 'INVALID_FINERACT_RESPONSE',
  });
});
