import type { LenderCollections } from '@yapesa/api-client';

const brackets = [
  { maximum: 0, label: 'Due today or later' },
  { maximum: 30, label: '1–30 days overdue' },
  { maximum: 60, label: '31–60 days overdue' },
  { maximum: 90, label: '61–90 days overdue' },
  { maximum: Infinity, label: '91 or more days overdue' },
];
const components = ['principal', 'interest', 'fees', 'penalties'] as const;

function exact(value: string) {
  if (!/^\d{1,30}(?:\.\d{1,6})?$/.test(value))
    throw new Error('Invalid lender collection amount');
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole + fraction.padEnd(6, '0'));
}

function decimal(value: bigint) {
  const whole = value / 1000000n;
  const fraction = String(value % 1000000n)
    .padStart(6, '0')
    .replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : String(whole);
}

function date(value: string) {
  const milliseconds = Date.parse(`${value}T00:00:00Z`);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    !Number.isFinite(milliseconds) ||
    new Date(milliseconds).toISOString().slice(0, 10) !== value
  )
    throw new Error('Invalid lender collection date');
  return milliseconds;
}

export function lenderAgeing(data: LenderCollections) {
  const buckets = brackets.map(({ maximum, label }) => ({
    maximum,
    label,
    instalments: 0,
    principal: 0n,
    interest: 0n,
    fees: 0n,
    penalties: 0n,
    total: 0n,
  }));
  const asOf = data.as_of === null ? null : date(data.as_of);
  let total = 0n;
  for (const row of data.rows) {
    if (asOf === null) throw new Error('Missing lender collection date');
    const days = (asOf - date(row.due)) / 86400000;
    const bucket = buckets.find(({ maximum }) => days <= maximum)!;
    const balance = exact(row.total);
    const sum = components.reduce((sum, key) => {
      const value = exact(row[key]);
      bucket[key] += value;
      return sum + value;
    }, 0n);
    if (sum !== balance || row.overdue !== days > 0)
      throw new Error('Lender collection row does not reconcile');
    total += balance;
    bucket.total += balance;
    bucket.instalments++;
  }
  if (total !== exact(data.total))
    throw new Error('Lender collections do not reconcile');
  return buckets.map(
    ({ label, instalments, principal, interest, fees, penalties, total }) => ({
      label,
      instalments,
      principal: decimal(principal),
      interest: decimal(interest),
      fees: decimal(fees),
      penalties: decimal(penalties),
      total: decimal(total),
    }),
  );
}
