import { createHash } from 'node:crypto';
import { fineractMinor } from './fineract.js';

type Row = Record<string, unknown>;
type LedgerLine = { glAccountId: string; amount: string };

function record(value: unknown): Row {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Expected an opening-balance object');
  return value as Row;
}

function checked(value: unknown, pattern: RegExp, field: string) {
  if (typeof value !== 'string' || !pattern.test(value))
    throw new Error(`Invalid opening-balance ${field}`);
  return value;
}

const nativeId = /^[1-9]\d{0,17}$/;
const sourceCode = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,63}$/;
const decimal = /^(?:0|[1-9]\d{0,12})(?:\.\d{1,6})?$/;

function amountMinor(value: unknown, digits: number) {
  const amount = checked(value, decimal, 'amount');
  try {
    return BigInt(fineractMinor(amount, digits));
  } catch {
    throw new Error('Opening balance contains a fractional minor unit');
  }
}

function asDecimal(amount: bigint, digits: number) {
  const value = amount.toString().padStart(digits + 1, '0');
  return digits ? `${value.slice(0, -digits)}.${value.slice(-digits)}` : value;
}

export function planOpeningBalances(input: unknown) {
  const config = record(input);
  const officeId = checked(config.officeId, nativeId, 'office');
  const contraId = checked(config.contraId, nativeId, 'clearing account');
  const currencyCode = checked(config.currencyCode, /^[A-Z]{3}$/, 'currency');
  const transactionDate = checked(
    config.transactionDate,
    /^\d{4}-\d{2}-\d{2}$/,
    'date',
  );
  const date = new Date(`${transactionDate}T00:00:00Z`);
  if (
    !Number.isFinite(date.getTime()) ||
    date.toISOString().slice(0, 10) !== transactionDate
  )
    throw new Error('Invalid opening-balance date');
  const { digits, balances, mapping } = config;
  if (
    typeof digits !== 'number' ||
    !Number.isInteger(digits) ||
    digits < 0 ||
    digits > 6
  )
    throw new Error('Invalid opening-balance currency precision');
  if (
    !Array.isArray(balances) ||
    balances.length < 2 ||
    balances.length > 500 ||
    !Array.isArray(mapping) ||
    mapping.length !== balances.length
  )
    throw new Error(
      'Every opening-balance row requires one mapping (2–500 rows)',
    );

  const targets = new Set([contraId]);
  const mappings = new Map<
    string,
    { glAccountId: string; kind: 'ledger' | 'subledger' }
  >();
  for (const row of mapping) {
    const entry = record(row);
    const source = checked(entry.source, sourceCode, 'source code');
    const glAccountId = checked(entry.glAccountId, nativeId, 'target account');
    const { kind } = entry;
    if (kind !== 'ledger' && kind !== 'subledger')
      throw new Error(
        'Each mapping requires a ledger or subledger classification',
      );
    if (mappings.has(source) || targets.has(glAccountId))
      throw new Error(
        'Duplicate opening-balance mapping or reserved clearing account',
      );
    targets.add(glAccountId);
    mappings.set(source, { glAccountId, kind });
  }
  const seen = new Set<string>();
  const lines = balances
    .map((row) => {
      const entry = record(row);
      const source = checked(entry.source, sourceCode, 'source code');
      const target = mappings.get(source);
      if (seen.has(source) || !target)
        throw new Error(
          'Opening-balance source codes must match the mapping exactly',
        );
      seen.add(source);
      const debit = amountMinor(entry.debit, digits);
      const credit = amountMinor(entry.credit, digits);
      if (debit && credit)
        throw new Error('Use the net debit or credit for each account');
      if (target.kind === 'subledger' && (debit || credit))
        throw new Error(
          'Nonzero control balances require a linked subledger import',
        );
      return {
        source,
        ...target,
        debitMinor: debit.toString(),
        creditMinor: credit.toString(),
      };
    })
    .sort((a, b) => (a.source < b.source ? -1 : a.source === b.source ? 0 : 1));

  const controls = record(config.controls);
  const debitMinor = lines.reduce(
    (total, line) => total + BigInt(line.debitMinor),
    0n,
  );
  const creditMinor = lines.reduce(
    (total, line) => total + BigInt(line.creditMinor),
    0n,
  );
  if (!debitMinor || debitMinor !== creditMinor)
    throw new Error(
      'Opening-balance debits and credits must match and be nonzero',
    );
  if (
    controls.debitMinor !== debitMinor.toString() ||
    controls.creditMinor !== creditMinor.toString()
  )
    throw new Error(
      'Opening balances differ from the reviewed trial-balance totals',
    );

  const nativeLines = (side: 'debitMinor' | 'creditMinor'): LedgerLine[] => {
    return lines
      .filter((line) => line[side] !== '0')
      .map((line) => ({
        glAccountId: line.glAccountId,
        amount: asDecimal(BigInt(line[side]), digits),
      }));
  };
  const reviewed = {
    version: 'yapesa-gl-opening-v1',
    officeId,
    contraId,
    currencyCode,
    transactionDate,
    digits,
    controls: {
      debitMinor: debitMinor.toString(),
      creditMinor: creditMinor.toString(),
    },
    lines,
  };
  const fingerprint = createHash('sha256')
    .update(JSON.stringify(reviewed))
    .digest('hex');
  return {
    ...reviewed,
    fingerprint,
    journal: {
      officeId,
      currencyCode,
      transactionDate,
      dateFormat: 'yyyy-MM-dd',
      locale: 'en',
      debits: nativeLines('debitMinor'),
      credits: nativeLines('creditMinor'),
    },
  };
}

export type OpeningBalancePlan = ReturnType<typeof planOpeningBalances>;

export interface OpeningJournalRow {
  id: string;
  account: string;
  office: string;
  currency: string;
  date: string;
  side: 'debit' | 'credit';
  amount: string;
  transaction: string;
  manual: boolean;
  reversed: boolean;
}

export function verifyOpeningJournal(
  plan: OpeningBalancePlan,
  transactionId: string,
  rows: OpeningJournalRow[],
) {
  if (typeof transactionId !== 'string' || !/^[a-f0-9]+$/i.test(transactionId))
    throw new Error('Missing native opening-balance transaction ID');

  const expected: string[] = [];
  for (const [side, lines, opposite] of [
    ['debit', plan.journal.debits, 'credit'],
    ['credit', plan.journal.credits, 'debit'],
  ] as const) {
    for (const line of lines) {
      const minor = fineractMinor(line.amount, plan.digits);
      expected.push(`${line.glAccountId}:${side}:${minor}`);
      expected.push(`${plan.contraId}:${opposite}:${minor}`);
    }
  }

  const ids = new Set<string>();
  const actual = rows.map((row) => {
    if (
      !nativeId.test(row.id) ||
      ids.has(row.id) ||
      row.transaction !== transactionId ||
      row.office !== plan.officeId ||
      row.currency !== plan.currencyCode ||
      row.date !== plan.transactionDate ||
      row.manual !== true ||
      row.reversed !== false
    )
      throw new Error('Unexpected native opening-balance journal metadata');
    ids.add(row.id);
    return `${row.account}:${row.side}:${fineractMinor(row.amount, plan.digits)}`;
  });
  expected.sort();
  if (
    actual.length !== expected.length ||
    actual.sort().some((line, index) => line !== expected[index])
  )
    throw new Error('Native opening balances do not match the reviewed plan');
  return {
    fingerprint: plan.fingerprint,
    transactionId,
    journalRows: ids.size,
  };
}
