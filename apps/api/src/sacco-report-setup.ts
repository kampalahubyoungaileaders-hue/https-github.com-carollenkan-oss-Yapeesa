import { randomUUID } from 'node:crypto';
import { ApiError, object } from './backend.js';
import { cashierCashReport } from './sacco-cash-report.js';
type Request = (
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
  requestId?: string,
) => Promise<unknown>;
export async function inspectCashReport(request: Request) {
  const listed = await request('GET', 'reports?fields=id%2CreportName');
  if (!Array.isArray(listed))
    throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
  const found = listed
    .map(object)
    .filter((r) => r['reportName'] === cashierCashReport.name);
  if (found.length === 0) return { status: 'missing' as const };
  if (
    found.length !== 1 ||
    typeof found[0]?.['id'] !== 'string' ||
    !/^[1-9]\d{0,18}$/.test(found[0]['id'])
  )
    throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
  const id = found[0]['id'],
    report = object(await request('GET', `reports/${id}`));
  if (
    report['reportName'] !== cashierCashReport.name ||
    report['reportSql'] !== cashierCashReport.sql ||
    report['reportType'] !== 'Table' ||
    report['useReport'] !== true
  )
    throw new ApiError(409, 'SACCO_REPORT_SETUP_CONFLICT');
  return { status: 'current' as const, id };
}
export async function installCashReport(request: Request) {
  const before = await inspectCashReport(request);
  if (before.status === 'current') return { ...before, created: false };
  // The native report name is unique. Never retry a write automatically after
  // losing its response; another run first reads the actual configuration.
  await request(
    'POST',
    'reports',
    {
      reportName: cashierCashReport.name,
      reportType: 'Table',
      reportCategory: 'Teller',
      reportSql: cashierCashReport.sql,
      useReport: true,
      reportParameters: [],
      description: 'Yapesa cashier cash read adapter v1; no financial writes',
    },
    randomUUID(),
  );
  const after = await inspectCashReport(request);
  if (after.status !== 'current')
    throw new ApiError(409, 'SACCO_REPORT_SETUP_UNCONFIRMED');
  return { ...after, created: true };
}
