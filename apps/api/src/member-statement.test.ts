import test from 'node:test';
import assert from 'node:assert/strict';
import { memberStatement } from './member-statement.js';
import { renderNativeReport } from './sacco-reports.js';
const data = {
  id: '9007199254740993',
  accountNo: 'Fixture savings',
  summary: { accountBalance: '9007199254740993.123456' },
  transactions: [
    {
      id: '9007199254740993',
      date: ['2026', '12', '7'],
      amount: '0.000001',
      type: { value: 'Deposit' },
      runningBalance: '9007199254740993.123456',
    },
    {
      id: '2',
      date: ['2026', '12', '6'],
      amount: '1',
      type: { value: 'Withdrawal' },
      reversed: true,
    },
  ],
};
test('member statements preserve exact current balances and filter dated entries without inventing historical totals', async () => {
  const report = memberStatement('savings', data, '2026-12-07', '2026-12-07');
  assert(report.rows.some((r) => r.includes('9007199254740993.123456')));
  assert(report.rows.some((r) => r.includes('0.000001')));
  assert(!report.rows.some((r) => r[1] === '2'));
  assert(
    report.parameters['Statement basis']!.includes('not a historical cutoff'),
  );
  const pdf = await renderNativeReport(report, 'Synthetic member organisation');
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
});
test('statement ranges, malformed source dates and excessive results fail explicitly', () => {
  assert.throws(() => memberStatement('savings', data, '2026-12-07'));
  assert.throws(() =>
    memberStatement('savings', data, '2026-12-08', '2026-12-07'),
  );
  assert.throws(() =>
    memberStatement('savings', {
      ...data,
      transactions: [{ date: ['2026', '2', '30'] }],
    }),
  );
  assert.throws(() =>
    memberStatement('savings', {
      ...data,
      transactions: Array(1001).fill(data.transactions[0]),
    }),
  );
});

test('share statements identify quantities and unit prices rather than labelling them loan principal or interest', () => {
  const report = memberStatement('shares', {
    id: '1',
    summary: { totalApprovedShares: '10' },
    transactions: [
      {
        id: '2',
        date: ['2026', '12', '7'],
        numberOfShares: '10',
        unitPrice: '1.000001',
        totalCost: '10.00001',
        status: { value: 'Pending approval' },
      },
    ],
  });
  assert.equal(report.columns[5], 'Shares');
  assert.equal(report.columns[6], 'Unit price');
  const row = report.rows.find((r) => r[0] === 'Transactions')!;
  assert.equal(row[5], '10');
  assert.equal(row[6], '1.000001');
  assert(row[3]!.includes('Pending approval'));
});
