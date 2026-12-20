import type { SaccoJson, SaccoReportResult } from '@yapesa/api-client';

export const boardReports = [
  {
    key: 'balance',
    name: 'Yapesa Balance Sheet',
    parameters: ['officeId', 'currencyCode', 'asOfDate'],
  },
  {
    key: 'income',
    name: 'Yapesa Income Statement',
    parameters: ['officeId', 'currencyCode', 'startDate', 'endDate'],
  },
  {
    key: 'risk',
    name: 'Yapesa Portfolio At Risk',
    parameters: ['officeId', 'currencyCode'],
  },
] as const;
export type BoardKind = (typeof boardReports)[number]['key'];
export interface BoardMetric {
  key: string;
  value: string;
}

// No floating point conversion, including for currencies with six decimal places.
function decimal(value: string | null | undefined) {
  if (
    typeof value !== 'string' ||
    value.length > 90 ||
    !/^-?(?:0|[1-9]\d*)(?:\.\d{1,6})?$/.test(value)
  )
    throw new Error('Invalid report amount');
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole! + fraction.padEnd(6, '0'));
}
function date(value: string | null | undefined) {
  if (
    !value ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(value).toISOString().slice(0, 10) !== value
  )
    throw new Error('Invalid report date');
  return value;
}
export function boardPeriod(
  from: string,
  to: string,
  office: string,
  currency: string,
) {
  date(from);
  date(to);
  if (
    from > to ||
    !/^(?:-1|[1-9]\d{0,18})$/.test(office) ||
    !/^[A-Z]{3}$/.test(currency)
  )
    throw new Error('Invalid report scope');
}
export function boardReportId(catalog: SaccoJson, name: string) {
  if (!Array.isArray(catalog)) throw new Error('Invalid catalogue');
  const matches = catalog.filter(
    (r) =>
      r &&
      typeof r === 'object' &&
      !Array.isArray(r) &&
      r['reportName'] === name,
  );
  if (matches.length !== 1) throw new Error('Missing or ambiguous report');
  const r = matches[0] as Record<string, SaccoJson>;
  if (
    r['reportType'] !== 'Table' ||
    typeof r['id'] !== 'string' ||
    !/^[1-9]\d{0,18}$/.test(r['id'])
  )
    throw new Error('Invalid report');
  return r['id'];
}
export function boardMetrics(
  kind: BoardKind,
  result: SaccoReportResult,
): BoardMetric[] {
  const expected =
    kind === 'risk'
      ? [
          'as_of_date',
          'active_loans',
          'principal_outstanding',
          'principal_at_risk_over_1_day',
          'principal_at_risk_over_30_days',
          'principal_at_risk_over_90_days',
        ]
      : ['category', 'amount'];
  if (
    JSON.stringify(result.columns) !== JSON.stringify(expected) ||
    result.rows.some((r) => r.length !== expected.length)
  )
    throw new Error('Changed report columns');
  if (kind === 'risk') {
    if (result.rows.length !== 1)
      throw new Error('Invalid portfolio row count');
    const row = result.rows[0]!;
    date(row[0]);
    if (!row[1] || !/^(?:0|[1-9]\d{0,18})$/.test(row[1]))
      throw new Error('Invalid loan count');
    const principal = decimal(row[2]),
      exposures = row.slice(3).map(decimal);
    if (
      principal < 0n ||
      exposures.some(
        (v, i) => v < 0n || v > (i === 0 ? principal : exposures[i - 1]!),
      )
    )
      throw new Error('Invalid risk exposure');
    return [
      { key: 'businessDate', value: row[0]! },
      { key: 'activeLoans', value: row[1] },
      { key: 'principal', value: row[2]! },
      ...exposures.flatMap((v, i) => {
        // Half-up rounding only for percentages; source amounts remain exact.
        const scaled =
          principal === 0n ? null : (v * 10000n + principal / 2n) / principal;
        return [
          { key: ['risk1', 'risk30', 'risk90'][i]!, value: row[i + 3]! },
          {
            key: ['ratio1', 'ratio30', 'ratio90'][i]!,
            value:
              scaled === null
                ? 'N/A'
                : `${scaled / 100n}.${(scaled % 100n).toString().padStart(2, '0')}%`,
          },
        ];
      }),
    ];
  }
  const categories =
    kind === 'balance'
      ? [
          'Assets',
          'Liabilities',
          'Capital and reserves',
          'Unclosed income less expenses',
          'Balance check',
        ]
      : ['Income', 'Expenses', 'Surplus / deficit'];
  if (result.rows.length !== categories.length)
    throw new Error('Invalid statement row count');
  const amounts = categories.map((category) => {
    const matches = result.rows.filter((r) => r[0] === category);
    if (matches.length !== 1) throw new Error('Missing or duplicate category');
    return matches[0]![1]!;
  });
  const values = amounts.map(decimal);
  if (
    kind === 'balance'
      ? values[0]! - values[1]! - values[2]! - values[3]! !== values[4]
      : values[0]! - values[1]! !== values[2]
  )
    throw new Error('Inconsistent statement totals');
  return amounts.map((value, i) => ({
    key: (kind === 'balance'
      ? ['assets', 'liabilities', 'capital', 'unclosed', 'balanceCheck']
      : ['income', 'expenses', 'surplus'])[i]!,
    value,
  }));
}
export function boardBalanced(result: SaccoReportResult) {
  const metrics = boardMetrics('balance', result);
  return decimal(metrics.find((m) => m.key === 'balanceCheck')!.value) === 0n;
}
