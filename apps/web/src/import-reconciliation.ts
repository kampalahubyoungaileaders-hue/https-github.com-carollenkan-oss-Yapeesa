// Read-only comparison of operator-prepared snapshots. No posting or policy inference.
export const snapshotColumns = [
  'source_ref',
  'account_type',
  'currency',
  'currency_digits',
  'status',
  'balance',
  'principal',
  'interest',
  'fees',
  'penalties',
  'overpayment',
] as const;
export const snapshotMaxBytes = 5 * 1024 * 1024;
const maxRows = 20000;
type AccountType = 'savings' | 'loan';
export type SnapshotAccount = {
  reference: string;
  type: AccountType;
  currency: string;
  digits: number;
  status: string;
  amounts: readonly bigint[];
};
export type SnapshotIssue = { row: number; code: string };
export type AccountSnapshot = {
  accounts: SnapshotAccount[];
  issues: SnapshotIssue[];
};

// Strict RFC 4180-style comma-separated records, including quoted newlines.
// Unknown columns are rejected to discourage loading names/KYC into this tool.
function csv(input: string): string[][] {
  if (input.length > snapshotMaxBytes)
    throw new Error('Snapshot exceeds the size limit.');
  const rows: string[][] = [];
  let row: string[] = [],
    field = '',
    quoted = false,
    closed = false;
  const finishField = () => {
    row.push(field);
    field = '';
    closed = false;
  };
  const finishRow = () => {
    finishField();
    rows.push(row);
    row = [];
    if (rows.length > maxRows + 1)
      throw new Error('Snapshot exceeds 20,000 accounts.');
  };
  input = input.replace(/^\uFEFF/, '');
  for (let i = 0; i < input.length; i++) {
    const c = input[i]!;
    if (quoted) {
      if (c === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = false;
          closed = true;
        }
      } else field += c;
    } else if (c === ',') finishField();
    else if (c === '\r' || c === '\n') {
      if (c === '\r' && input[i + 1] === '\n') i++;
      finishRow();
    } else if (c === '"' && field === '' && !closed) quoted = true;
    else {
      if (closed || c === '"') throw new Error('Malformed CSV quoting.');
      field += c;
    }
    if (field.length > 256 || row.length > snapshotColumns.length)
      throw new Error('Snapshot field or column limit exceeded.');
  }
  if (quoted) throw new Error('Unclosed CSV quotation.');
  if (field !== '' || row.length || closed) finishRow();
  return rows;
}

function amount(value: string, digits: number): bigint {
  if (!/^-?(0|[1-9]\d{0,29})(\.\d+)?$/.test(value)) throw new Error('amount');
  const negative = value.startsWith('-');
  const [whole = '', fraction = ''] = value.replace(/^-/, '').split('.');
  if (fraction.length > digits) throw new Error('precision');
  return BigInt(whole + fraction.padEnd(digits, '0')) * (negative ? -1n : 1n);
}
function key(account: SnapshotAccount) {
  return `${account.type}/${account.reference}`;
}

export function parseAccountSnapshot(input: string): AccountSnapshot {
  const [header, ...rows] = csv(input);
  if (
    !header ||
    header.length !== snapshotColumns.length ||
    header.some((column, i) => column !== snapshotColumns[i])
  )
    throw new Error('Use the exact snapshot template columns and order.');
  if (!rows.length) throw new Error('Snapshot has no accounts.');
  const result: AccountSnapshot = { accounts: [], issues: [] };
  const seen = new Set<string>();
  rows.forEach((values, index) => {
    const row = index + 2;
    const issue = (code: string) => result.issues.push({ row, code });
    if (values.length !== snapshotColumns.length) {
      issue('column_count');
      return;
    }
    const [reference = '', type, currency = '', digitsText = '', status = ''] =
      values;
    if (
      !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/.test(reference) ||
      !/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(status) ||
      !['savings', 'loan'].includes(type ?? '') ||
      !/^[A-Z]{3}$/.test(currency) ||
      !/^[0-6]$/.test(digitsText)
    ) {
      issue('invalid_identity_or_metadata');
      return;
    }
    const digits = Number(digitsText);
    let amounts: bigint[];
    try {
      amounts = values
        .slice(5)
        .map((v, i) =>
          type === 'savings' && i > 0 && v === '' ? 0n : amount(v, digits),
        );
    } catch {
      issue('invalid_amount_or_precision');
      return;
    }
    if (type === 'savings' && values.slice(6).some((v) => v !== '')) {
      issue('savings_has_loan_components');
      return;
    }
    if (
      type === 'loan' &&
      (amounts.some((v) => v < 0n) ||
        amounts[0] !== amounts.slice(1, 5).reduce((a, b) => a + b, 0n))
    ) {
      issue('loan_components_do_not_balance');
      return;
    }
    const account: SnapshotAccount = {
      reference,
      type: type as AccountType,
      currency,
      digits,
      status,
      amounts,
    };
    if (seen.has(key(account))) issue('duplicate_reference');
    seen.add(key(account));
    result.accounts.push(account);
  });
  return result;
}

export function formatSnapshotAmount(minor: bigint, digits: number): string {
  const sign = minor < 0n ? '-' : '';
  const raw = (minor < 0n ? -minor : minor)
    .toString()
    .padStart(digits + 1, '0');
  return (
    sign + (digits ? `${raw.slice(0, -digits)}.${raw.slice(-digits)}` : raw)
  );
}

export function reconcileAccountSnapshots(
  source: AccountSnapshot,
  target: AccountSnapshot,
) {
  if (source.issues.length || target.issues.length)
    throw new Error('Resolve snapshot errors before comparing balances.');
  const differences: {
    reference: string;
    type: AccountType;
    reason: string;
  }[] = [];
  const targets = new Map(target.accounts.map((a) => [key(a), a]));
  const controls = new Map<
    string,
    {
      type: AccountType;
      currency: string;
      digits: number;
      sourceCount: number;
      targetCount: number;
      source: bigint[];
      target: bigint[];
    }
  >();
  const collect = (accounts: SnapshotAccount[], side: 'source' | 'target') => {
    for (const a of accounts) {
      const groupKey = `${a.type}/${a.currency}/${a.digits}`;
      let group = controls.get(groupKey);
      if (!group) {
        group = {
          type: a.type,
          currency: a.currency,
          digits: a.digits,
          sourceCount: 0,
          targetCount: 0,
          source: Array<bigint>(6).fill(0n),
          target: Array<bigint>(6).fill(0n),
        };
        controls.set(groupKey, group);
      }
      group[side === 'source' ? 'sourceCount' : 'targetCount']++;
      a.amounts.forEach((v, i) => {
        group[side][i] = group[side][i]! + v;
      });
    }
  };
  collect(source.accounts, 'source');
  collect(target.accounts, 'target');
  for (const a of source.accounts) {
    const b = targets.get(key(a));
    const reason = !b
      ? 'missing_in_rehearsal'
      : a.currency !== b.currency || a.digits !== b.digits
        ? 'currency_or_precision_changed'
        : a.status !== b.status
          ? 'status_changed'
          : a.amounts.some((v, i) => v !== b.amounts[i])
            ? 'amount_changed'
            : '';
    if (reason)
      differences.push({ reference: a.reference, type: a.type, reason });
    targets.delete(key(a));
  }
  for (const b of targets.values())
    differences.push({
      reference: b.reference,
      type: b.type,
      reason: 'extra_in_rehearsal',
    });
  return {
    matches: differences.length === 0,
    differences,
    controls: [...controls.values()],
    negativeSavings: source.accounts.filter(
      (a) => a.type === 'savings' && a.amounts[0]! < 0n,
    ).length,
  };
}
