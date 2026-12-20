import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cashierCashReport,
  cashierCashResult,
  readCashierCash,
} from './sacco-cash-report.js';
const headers = [
  'teller_id',
  'cashier_id',
  'currency',
  'allocated',
  'inward',
  'outward',
  'settled',
  'net_cash',
  'total_count',
  'transaction_reference',
  'txn_date',
  'txn_type',
  'txn_amount',
  'txn_note',
];
const base = [
  '7',
  '8',
  'UGX',
  '9007199254740993.20',
  '10.00',
  '5.00',
  '40.00',
  '9007199254740958.20',
  '1',
  'cashier:9',
  '2026-12-06',
  'Return',
  '40.00',
  'Physical cash returned',
];
const data = (rows: (string | null)[][]) => ({
  columnHeaders: headers.map((columnName) => ({ columnName })),
  data: rows.map((row) => ({ row })),
});
test('cash reports preserve exact totals and expose the same-day return in both summary and rows', () => {
  const r = cashierCashResult(data([base]), '7', '8', 'UGX', '0');
  assert.equal(r.netCash, '9007199254740958.20');
  assert.equal(r.sumCashSettlement, '40.00');
  assert.equal(r.cashierTransactions.pageItems[0]?.txnAmount, '40.00');
  assert.equal(r.cashierTransactions.totalFilteredRecords, '1');
  for (const [index, value] of [
    [0, '9'],
    [1, '9'],
    [2, 'USD'],
    [3, 'garbage9007199254740993.20'],
    [7, '0'],
    [8, '2'],
    [9, 'unknown:9'],
  ] as const) {
    const row = [...base];
    row[index] = value;
    assert.throws(() => cashierCashResult(data([row]), '7', '8', 'UGX', '0'));
  }
  assert.throws(() =>
    cashierCashResult(
      data([
        [...base.slice(0, 8), '2', ...base.slice(9)],
        [...base.slice(0, 8), '2', ...base.slice(9)],
      ]),
      '7',
      '8',
      'UGX',
      '0',
    ),
  );
});
test('empty pages retain full totals and cannot silently omit transactions', () => {
  const empty = [...base.slice(0, 8), '1', ...Array<null>(5).fill(null)];
  assert.equal(
    cashierCashResult(data([empty]), '7', '8', 'UGX', '50').cashierTransactions
      .pageItems.length,
    0,
  );
  assert.throws(() => cashierCashResult(data([empty]), '7', '8', 'UGX', '0'));
  assert.throws(() =>
    cashierCashResult(data([empty, empty]), '7', '8', 'UGX', '50'),
  );
});
test('report reads require native permission and the exact operator-installed SQL, with no fallback to the broken summary', async () => {
  const paths: string[] = [];
  const read = async (path: string) => {
    paths.push(path);
    if (path.startsWith('reports?'))
      return [{ id: '5', reportName: cashierCashReport.name }];
    if (path === 'reports/5')
      return {
        reportName: cashierCashReport.name,
        reportSql: cashierCashReport.sql,
        reportType: 'Table',
        useReport: true,
      };
    return data([base]);
  };
  const permissions = ['READ_REPORT', `READ_${cashierCashReport.name}`];
  await assert.rejects(() => readCashierCash(read, [], '7', '8', 'UGX', '0'), {
    code: 'PERMISSION_DENIED',
  });
  assert.equal(paths.length, 0);
  const r = await readCashierCash(read, permissions, '7', '8', 'UGX', '0');
  assert.equal(r.sumCashSettlement, '40.00');
  assert(paths.at(-1)?.includes('R_cashierId=8'));
  assert(paths.every((p) => !p.includes('summaryandtransactions')));
  await assert.rejects(
    () =>
      readCashierCash(
        async (p) =>
          p === 'reports/5'
            ? {
                reportName: cashierCashReport.name,
                reportSql: 'select other data',
                reportType: 'Table',
                useReport: true,
              }
            : read(p),
        permissions,
        '7',
        '8',
        'UGX',
        '0',
      ),
    { code: 'SACCO_TELLER_REPORT_REQUIRED' },
  );
  await assert.rejects(
    () => readCashierCash(read, permissions, '7', '8', "UGX'", '0'),
    { code: 'INVALID_SACCO_REFERENCE' },
  );
});
