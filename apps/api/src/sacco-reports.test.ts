import test from 'node:test';
import assert from 'node:assert/strict';
import {
  reportDefinition,
  nativeReportPath,
  nativeReportResult,
  renderNativeReport,
  reportRoleAllowed,
} from './sacco-reports.js';
const raw = {
  id: '42',
  reportName: 'Trial Balance',
  reportType: 'Table',
  useReport: true,
  reportParameters: [
    { reportParameterName: 'officeId' },
    { reportParameterName: 'endDate' },
  ],
};
const report = reportDefinition(raw, ['READ_Trial Balance']);
test('loan officers receive loan reporting scope without accountant reporting authority', () => {
  assert.equal(reportRoleAllowed(['loan_officer'], 'Loans'), true);
  assert.equal(reportRoleAllowed(['loan_officer'], 'Accounting'), false);
  assert.equal(reportRoleAllowed(['teller'], 'Loans'), false);
  assert.equal(reportRoleAllowed(['accountant'], 'Accounting'), true);
});
test('reports require their own native permission and supported metadata', () => {
  for (const bad of [
    { ...raw, reportName: '../users' },
    { ...raw, reportType: 'Pentaho' },
    { ...raw, useReport: false },
  ])
    assert.throws(() => reportDefinition(bad, ['REPORTING_SUPER_USER']));
  assert.throws(() => reportDefinition(raw, ['READ_REPORT']));
  assert.throws(() =>
    reportDefinition(
      {
        ...raw,
        reportParameters: [
          { reportParameterName: 'officeId' },
          { reportParameterName: 'officeId' },
        ],
      },
      ['READ_Trial Balance'],
    ),
  );
});
test('SQL report inputs reject injection, extra control flags, missing fields and impossible dates', () => {
  assert.equal(
    nativeReportPath(report, {
      officeId: '9007199254740993',
      endDate: '2026-06-30',
    }),
    'runreports/Trial%20Balance?R_officeId=9007199254740993&R_endDate=2026-06-30',
  );
  for (const values of [
    { officeId: '1 OR 1=1', endDate: '2026-06-30' },
    { officeId: '1', endDate: '2026-02-30' },
    { officeId: '1', endDate: '2026-06-30', parameterType: 'true' },
    { officeId: '1' },
  ])
    assert.throws(() => nativeReportPath(report, values));
});
test('report rows retain exact decimals and large IDs; malformed or oversized outputs fail without truncation', async () => {
  const output = nativeReportResult(
    report,
    { officeId: '1', endDate: '2026-06-30' },
    {
      columnHeaders: [{ columnName: 'Account' }, { columnName: 'Debit' }],
      data: [{ row: ['9007199254740993', '109876543.21'] }],
    },
  );
  assert.equal(output.rows[0]![1], '109876543.21');
  assert.throws(() =>
    nativeReportResult(
      report,
      {},
      { columnHeaders: [{ columnName: 'Amount' }], data: [{ row: [12.34] }] },
    ),
  );
  assert.throws(() =>
    nativeReportResult(
      report,
      {},
      {
        columnHeaders: [{ columnName: 'Amount' }],
        data: Array(5001).fill({ row: ['0'] }),
      },
    ),
  );
  const pdf = await renderNativeReport(output);
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
});
