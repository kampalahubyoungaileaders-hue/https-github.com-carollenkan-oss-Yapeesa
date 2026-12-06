import { formatSnapshotAmount } from './import-reconciliation';
export function cashCount(expected: string, counted: string, digits: number) {
  if (!Number.isInteger(digits) || digits < 0 || digits > 6)
    throw new Error('precision');
  const minor = (value: string) => {
    if (!/^-?(?:0|[1-9]\d{0,29})(?:\.\d{1,12})?$/.test(value))
      throw new Error('amount');
    const [whole = '', fraction = ''] = value.replace(/^-/, '').split('.');
    if (fraction.length > digits && !/^0*$/.test(fraction.slice(digits)))
      throw new Error('precision');
    const amount =
      BigInt(whole) * 10n ** BigInt(digits) +
      BigInt(fraction.slice(0, digits).padEnd(digits, '0') || '0');
    return value.startsWith('-') ? -amount : amount;
  };
  const actual = minor(counted),
    book = minor(expected);
  if (actual < 0n) throw new Error('negative count');
  const difference = actual - book;
  return {
    expected: formatSnapshotAmount(book, digits),
    counted: formatSnapshotAmount(actual, digits),
    variance: formatSnapshotAmount(difference, digits),
    outcome:
      difference === 0n ? 'balanced' : difference < 0n ? 'shortage' : 'surplus',
  } as const;
}
