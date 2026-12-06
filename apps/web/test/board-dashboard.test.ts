import test from 'node:test';
import assert from 'node:assert/strict';
import type { SaccoReportResult } from '@yapesa/api-client';
import {
  boardBalanced,
  boardMetrics,
  boardPeriod,
  boardReportId,
} from '../src/board-dashboard.js';
function result(columns: string[], rows: string[][]): SaccoReportResult {
  return {
    report: { id: '1', name: 'Fixture', description: '', parameters: [] },
    parameters: {},
    generated: '2026-12-06T10:00:00Z',
    columns,
    rows,
  };
}
const balance = () =>
  result(
    ['category', 'amount'],
    [
      ['Assets', '9007199254740993.123456'],
      ['Liabilities', '9007199254740990.123455'],
      ['Capital and reserves', '2.000001'],
      ['Unclosed income less expenses', '1'],
      ['Balance check', '0'],
    ],
  );
const risk = () =>
  result(
    [
      'as_of_date',
      'active_loans',
      'principal_outstanding',
      'principal_at_risk_over_1_day',
      'principal_at_risk_over_30_days',
      'principal_at_risk_over_90_days',
    ],
    [['2026-12-06', '9007199254740993', '3', '3', '1', '0.000001']],
  );
test('board summaries retain exact financial amounts and detect unbalanced statements', () => {
  assert.equal(
    boardMetrics('balance', balance())[0]!.value,
    '9007199254740993.123456',
  );
  assert.equal(boardBalanced(balance()), true);
  const unbalanced = balance();
  unbalanced.rows[0]![1] = '9007199254740994.123456';
  unbalanced.rows[4]![1] = '1';
  assert.equal(boardBalanced(unbalanced), false);
  unbalanced.rows[4]![1] = '0';
  assert.throws(() => boardMetrics('balance', unbalanced));
  assert.deepEqual(
    boardMetrics(
      'income',
      result(
        ['category', 'amount'],
        [
          ['Surplus / deficit', '-1.01'],
          ['Income', '0.01'],
          ['Expenses', '1.02'],
        ],
      ),
    ),
    [
      { key: 'income', value: '0.01' },
      { key: 'expenses', value: '1.02' },
      { key: 'surplus', value: '-1.01' },
    ],
  );
});
test('portfolio ratios round with integer arithmetic and an empty portfolio has no percentage', () => {
  const metrics = boardMetrics('risk', risk());
  assert.equal(
    metrics.find((m) => m.key === 'activeLoans')!.value,
    '9007199254740993',
  );
  assert.equal(metrics.find((m) => m.key === 'ratio30')!.value, '33.33%');
  const half = risk();
  half.rows[0]!.splice(2, 4, '20000', '1', '1', '0');
  assert.equal(
    boardMetrics('risk', half).find((m) => m.key === 'ratio30')!.value,
    '0.01%',
  );
  const empty = risk();
  empty.rows[0]!.splice(1, 5, '0', '0', '0', '0', '0');
  assert.equal(
    boardMetrics('risk', empty).find((m) => m.key === 'ratio30')!.value,
    'N/A',
  );
});
test('changed, duplicate, missing, lossy and contradictory native report results fail explicitly', () => {
  const bad = [
    balance(),
    balance(),
    balance(),
    balance(),
    balance(),
    balance(),
  ];
  bad[0]!.rows.push(['Assets', '1']);
  bad[1]!.rows.pop();
  bad[2]!.columns.reverse();
  bad[3]!.rows[0]![1] = '1e20';
  bad[4]!.rows[0]![1] = '1.0000001';
  bad[5]!.rows[0]![1] = null;
  for (const r of bad) assert.throws(() => boardMetrics('balance', r));
  for (const values of [
    ['1', '2', '0', '0'],
    ['3', '2', '3', '0'],
    ['3', '2', '1', '-1'],
  ]) {
    const r = risk();
    r.rows[0]!.splice(2, 4, ...values);
    assert.throws(() => boardMetrics('risk', r));
  }
  const r = risk();
  r.rows[0]![0] = '2026-02-30';
  assert.throws(() => boardMetrics('risk', r));
});
test('dashboard requires exact unambiguous report names and a complete valid branch/date scope', () => {
  const r = {
    id: '9007199254740993',
    reportName: 'Yapesa Balance Sheet',
    reportType: 'Table',
  };
  assert.equal(boardReportId([r], r.reportName), r.id);
  for (const rows of [[], [r, r], [{ ...r, reportType: 'Pentaho' }]])
    assert.throws(() => boardReportId(rows, r.reportName));
  boardPeriod('2026-01-01', '2026-12-06', '-1', 'UGX');
  for (const [from, to, office, currency] of [
    ['2026-02-30', '2026-12-06', '-1', 'UGX'],
    ['2026-12-06', '2026-01-01', '1', 'UGX'],
    ['2026-01-01', '2026-12-06', '1 OR 1=1', 'UGX'],
    ['2026-01-01', '2026-12-06', '0', 'UGX'],
    ['2026-01-01', '2026-12-06', '1', 'ugx'],
  ])
    assert.throws(() => boardPeriod(from!, to!, office!, currency!));
});
