import PDFDocument from 'pdfkit';
import { fileURLToPath } from 'node:url';
import { ApiError, object } from './backend.js';

export interface NativeReportDefinition {
  id: string;
  name: string;
  category: string;
  description: string;
  parameters: {
    key: string;
    label: string;
    type: 'date' | 'integer' | 'currency';
  }[];
}
export interface NativeReportResult {
  report: NativeReportDefinition;
  parameters: Record<string, string>;
  generated: string;
  columns: string[];
  rows: (string | null)[][];
}
export function reportRoleAllowed(roles: string[], category: string) {
  return (
    roles.some((role) => ['manager', 'accountant'].includes(role)) ||
    (roles.includes('loan_officer') && category === 'Loans')
  );
}
export function reportDefinition(
  raw: unknown,
  permissions: string[],
): NativeReportDefinition {
  const r = object(raw),
    name = r['reportName'];
  if (
    typeof name !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9 ()_.-]{0,119}$/.test(name) ||
    r['reportType'] !== 'Table' ||
    r['useReport'] !== true ||
    !permissions.some((p) =>
      [`READ_${name}`, 'REPORTING_SUPER_USER', 'ALL_FUNCTIONS_READ'].includes(
        p,
      ),
    )
  )
    throw new ApiError(403, 'SACCO_REPORT_NOT_AVAILABLE');
  if (
    typeof r['id'] !== 'string' ||
    !/^[1-9]\d{0,18}$/.test(r['id']) ||
    !Array.isArray(r['reportParameters']) ||
    r['reportParameters'].length > 25
  )
    throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
  const seen = new Set<string>();
  const parameters = r['reportParameters'].map((raw) => {
    const p = object(raw),
      key = p['reportParameterName'];
    if (
      typeof key !== 'string' ||
      !/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(key) ||
      seen.has(key)
    )
      throw new ApiError(422, 'SACCO_REPORT_PARAMETER_UNSUPPORTED');
    seen.add(key);
    // Native SQL reports substitute parameters into configured SQL. Accept only
    // bounded scalar types, never free text, SQL fragments or caller flags.
    const type = /date/i.test(key)
      ? 'date'
      : /currency/i.test(key)
        ? 'currency'
        : 'integer';
    return {
      key,
      label: key
        .replace(/([A-Z])/g, ' $1')
        .replace(/^./, (c) => c.toUpperCase()),
      type,
    } as NativeReportDefinition['parameters'][number];
  });
  return {
    id: r['id'],
    name,
    category:
      typeof r['reportCategory'] === 'string' ? r['reportCategory'] : '',
    description:
      typeof r['description'] === 'string'
        ? r['description'].slice(0, 1000)
        : '',
    parameters,
  };
}
export function nativeReportPath(
  report: NativeReportDefinition,
  values: Record<string, string>,
) {
  if (
    Object.keys(values).length !== report.parameters.length ||
    Object.keys(values).some(
      (key) => !report.parameters.some((p) => p.key === key),
    )
  )
    throw new ApiError(400, 'INVALID_SACCO_REPORT_PARAMETERS');
  const query = new URLSearchParams();
  for (const p of report.parameters) {
    const value = values[p.key];
    if (
      typeof value !== 'string' ||
      (p.type === 'integer' && !/^(?:-1|0|[1-9]\d{0,18})$/.test(value)) ||
      (p.type === 'currency' && !/^[A-Z]{3}$/.test(value)) ||
      (p.type === 'date' &&
        (!/^\d{4}-\d{2}-\d{2}$/.test(value) ||
          !Number.isFinite(new Date(value + 'T00:00:00Z').getTime()) ||
          new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) !== value))
    )
      throw new ApiError(400, 'INVALID_SACCO_REPORT_PARAMETERS');
    query.set(`R_${p.key}`, value);
  }
  const encoded = encodeURIComponent(report.name).replace(
    /[()]/g,
    (c) => `%${c.charCodeAt(0).toString(16)}`,
  );
  return `runreports/${encoded}?${query.toString()}`;
}
export function nativeReportResult(
  report: NativeReportDefinition,
  parameters: Record<string, string>,
  raw: unknown,
): NativeReportResult {
  const data = object(raw);
  if (
    !Array.isArray(data['columnHeaders']) ||
    !Array.isArray(data['data']) ||
    data['columnHeaders'].length < 1 ||
    data['columnHeaders'].length > 40 ||
    data['data'].length > 5000
  )
    throw new ApiError(422, 'SACCO_REPORT_LIMIT');
  const columns = data['columnHeaders'].map((raw) => {
    const name = object(raw)['columnName'];
    if (typeof name !== 'string' || name.length > 200)
      throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
    return name;
  });
  const rows = data['data'].map((raw) => {
    const row = object(raw)['row'];
    if (
      !Array.isArray(row) ||
      row.length !== columns.length ||
      row.some((v) => v !== null && (typeof v !== 'string' || v.length > 1000))
    )
      throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
    return row as (string | null)[];
  });
  return {
    report,
    parameters,
    generated: new Date().toISOString(),
    columns,
    rows,
  };
}
export async function renderNativeReport(
  data: NativeReportResult,
  organisation = '',
): Promise<Buffer> {
  if (
    data.rows.length > 1000 ||
    data.rows.reduce(
      (sum, row) =>
        sum + row.reduce((length, value) => length + (value?.length ?? 0), 0),
      0,
    ) > 150000
  )
    throw new ApiError(422, 'SACCO_REPORT_PDF_LIMIT');
  const doc = new PDFDocument({
    size: 'A4',
    layout: 'landscape',
    margin: 40,
    bufferPages: true,
    info: { Title: data.report.name, Author: 'Yapesa' },
  });
  const chunks: Buffer[] = [];
  const result = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', (b: Buffer) => chunks.push(b));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  doc.font(fileURLToPath(new URL('../assets/DejaVuSans.ttf', import.meta.url)));
  const line = (value: string, size = 9) => {
    doc.fontSize(size).text(value, { lineGap: 3 });
    doc.moveDown(0.3);
  };
  line('Yapesa', 19);
  line(data.report.name, 14);
  line(organisation);
  line(data.generated);
  for (const [key, value] of Object.entries(data.parameters))
    line(`${key}: ${value}`);
  // Label/value rows keep every column legible, including wide board reports.
  // PDFKit paginates wrapped Unicode text; do not silently cut off columns.
  for (const [index, row] of data.rows.entries()) {
    line(`#${index + 1}`, 10);
    row.forEach((value, i) => line(`${data.columns[i]}: ${value ?? ''}`));
  }
  doc.end();
  return result;
}
