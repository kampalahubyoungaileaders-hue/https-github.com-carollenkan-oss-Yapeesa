import { ApiError, object } from './backend.js';
import { memberText as s } from '@yapesa/i18n';
import type { NativeReportResult } from './sacco-reports.js';
function text(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const r = object(value);
    return text(r['value'] ?? r['name'] ?? r['code']);
  }
  return '';
}
function date(value: unknown): string {
  const raw =
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((x) => typeof x === 'string' && /^\d+$/.test(x))
      ? `${value[0]}-${value[1].padStart(2, '0')}-${value[2].padStart(2, '0')}`
      : text(value);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(raw) ||
    !Number.isFinite(Date.parse(raw)) ||
    new Date(raw).toISOString().slice(0, 10) !== raw
  )
    throw new ApiError(422, 'INVALID_MEMBER_STATEMENT_DATE');
  return raw;
}
export function memberStatement(
  kind: 'savings' | 'loans' | 'shares',
  data: unknown,
  from?: string,
  to?: string,
): NativeReportResult {
  if ((from === undefined) !== (to === undefined))
    throw new ApiError(400, 'MEMBER_STATEMENT_RANGE_REQUIRED');
  if (from !== undefined && to !== undefined && date(from) > date(to))
    throw new ApiError(400, 'INVALID_MEMBER_STATEMENT_RANGE');
  const r = object(data),
    summary = object(r['summary'] ?? {}),
    rows: string[][] = [];
  const columns = [
    'Section',
    'Reference',
    'Date',
    'Description',
    'Amount',
    kind === 'shares' ? 'Shares' : 'Principal',
    kind === 'shares' ? 'Unit price' : 'Interest',
    'Fees',
    'Penalties',
    'Paid',
    'Balance',
  ];
  const append = (
    section: string,
    reference: string,
    day: string,
    description: string,
    amount: string,
    principal = '',
    interest = '',
    fees = '',
    penalties = '',
    paid = '',
    balance = '',
  ) =>
    rows.push([
      section,
      reference,
      day,
      description,
      amount,
      principal,
      interest,
      fees,
      penalties,
      paid,
      balance,
    ]);
  for (const [key, value] of Object.entries({ ...r, ...summary }))
    if (s.labels[key] && text(value))
      append(
        'Current account summary',
        text(r['accountNo']),
        '',
        s.labels[key]!,
        text(value),
      );
  function included(day: string) {
    return from === undefined || (day >= from && day <= to!);
  }
  if (Array.isArray(r['transactions']))
    for (const raw of r['transactions']) {
      const t = object(raw),
        day = date(t['date'] ?? t['transactionDate']);
      if (!included(day)) continue;
      append(
        'Transactions',
        text(t['id']),
        day,
        [text(t['transactionType'] ?? t['type']), text(t['status'])]
          .filter(Boolean)
          .join(' · '),
        text(t['amount'] ?? t['totalCost']),
        text(t['principalPortion'] ?? t['numberOfShares']),
        text(kind === 'shares' ? t['unitPrice'] : t['interestPortion']),
        text(t['feeChargesPortion']),
        text(t['penaltyChargesPortion']),
        '',
        text(t['runningBalance']),
      );
      if (t['reversed'] === true)
        append('Transaction status', text(t['id']), day, 'Reversed', '');
    }
  const periods = object(r['repaymentSchedule'] ?? {})['periods'];
  if (Array.isArray(periods))
    for (const raw of periods) {
      const p = object(raw);
      if (!p['dueDate']) continue;
      const day = date(p['dueDate']);
      if (included(day))
        append(
          'Current repayment schedule',
          text(p['period']),
          day,
          'Instalment',
          text(p['totalDueForPeriod']),
          text(p['principalDue']),
          text(p['interestDue']),
          text(p['feeChargesDue']),
          text(p['penaltyChargesDue']),
          text(p['totalPaidForPeriod']),
          text(p['totalOutstandingForPeriod']),
        );
    }
  if (rows.length > 1000)
    throw new ApiError(422, 'SACCO_MEMBER_STATEMENT_LIMIT');
  return {
    report: {
      id: text(r['id']),
      name: `Member ${kind} statement`,
      description:
        'Current source summary and dated records; no historical balance reconstruction',
      category: 'Member',
      parameters: [],
    },
    parameters: {
      Account: text(r['accountNo']),
      'Statement basis':
        'Current summary; selected transaction/due dates. Balances are not a historical cutoff.',
      ...(from && to ? { From: from, To: to } : {}),
    },
    columns,
    rows,
    generated: new Date().toISOString(),
  };
}
