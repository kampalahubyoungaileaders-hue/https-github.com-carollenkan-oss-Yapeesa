import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectCashReport, installCashReport } from './sacco-report-setup.js';
import { cashierCashReport } from './sacco-cash-report.js';
test('operator setup is read-first, installs once and verifies the actual definition', async () => {
  let report: unknown = null,
    writes = 0;
  const request = async (method: string, path: string, body?: unknown) => {
    if (method === 'POST') {
      writes++;
      report = body;
      return { resourceId: '7' };
    }
    return path.startsWith('reports?')
      ? report
        ? [{ id: '7', reportName: cashierCashReport.name }]
        : []
      : report;
  };
  assert.deepEqual(await inspectCashReport(request), { status: 'missing' });
  assert.equal(writes, 0);
  assert.equal((await installCashReport(request)).created, true);
  assert.equal((await installCashReport(request)).created, false);
  assert.equal(writes, 1);
});
test('changed or disabled reports stop setup without overwriting or enabling them', async () => {
  for (const change of [
    { reportSql: 'select different data' },
    { useReport: false },
  ]) {
    let writes = 0;
    await assert.rejects(
      () =>
        installCashReport(async (method, path) => {
          if (method === 'POST') {
            writes++;
            return {};
          }
          return path.startsWith('reports?')
            ? [{ id: '7', reportName: cashierCashReport.name }]
            : {
                reportName: cashierCashReport.name,
                reportType: 'Table',
                reportSql: cashierCashReport.sql,
                useReport: true,
                ...change,
              };
        }),
      { code: 'SACCO_REPORT_SETUP_CONFLICT' },
    );
    assert.equal(writes, 0);
  }
});
test('a lost write response is never retried; the next invocation resolves by reading the native name', async () => {
  let installed = false,
    writes = 0;
  const request = async (method: string, path: string) => {
    if (method === 'POST') {
      installed = true;
      writes++;
      throw new Error('response lost');
    }
    return path.startsWith('reports?')
      ? installed
        ? [{ id: '7', reportName: cashierCashReport.name }]
        : []
      : {
          reportName: cashierCashReport.name,
          reportSql: cashierCashReport.sql,
          reportType: 'Table',
          useReport: true,
        };
  };
  await assert.rejects(() => installCashReport(request));
  assert.equal(writes, 1);
  assert.equal((await installCashReport(request)).created, false);
  assert.equal(writes, 1);
});
