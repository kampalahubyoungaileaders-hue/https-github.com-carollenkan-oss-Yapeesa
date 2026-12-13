import { ApiError, object } from './backend.js';
import { createHash } from 'node:crypto';
import { canonical } from './sacco-admission.js';
import { fineractMinor } from './fineract.js';
import { cashCustodyColumns, cashCustodyResult } from './sacco-cash-custody.js';

const movements = {
  DEPOSIT: { operation: 'savings.deposit', inward: true },
  WITHDRAWAL: { operation: 'savings.withdraw', inward: false },
  DISBURSE: { operation: 'loan.disburse', inward: false },
  REPAYMENT: { operation: 'loan.repay', inward: true },
} as const;
type Match = {
  audit: string;
  maker: string;
  operation: string;
  account: string;
};
type Day = {
  teller: string;
  cashier: string;
  staff: string;
  currency: string;
  day: string;
};

function decimal(amount: bigint) {
  const negative = amount < 0n;
  const digits = (negative ? -amount : amount).toString().padStart(7, '0');
  const fraction = digits.slice(-6).replace(/0+$/, '');
  return `${negative ? '-' : ''}${digits.slice(0, -6)}${fraction ? '.' + fraction : ''}`;
}

/** A partial book for investigating a daily drawer. Its totals include only
 * cash movements with independently verified native and admission evidence. */
export async function reviewCashierDay(
  input: Day,
  raw: unknown,
  matchAdmissions: (items: Match[]) => Promise<unknown>,
) {
  const report = object(raw);
  const headers = report['columnHeaders'];
  const rows = report['data'];
  if (
    !Array.isArray(headers) ||
    headers.length !== cashCustodyColumns.length ||
    headers.some((h, i) => object(h)['columnName'] !== cashCustodyColumns[i]) ||
    !Array.isArray(rows)
  )
    throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
  if (rows.length > 200) throw new ApiError(422, 'SACCO_CASH_DAY_LIMIT');
  const indexed = new Map<
    string,
    { raw: unknown[]; source: string; transaction: string }
  >();
  for (const row of rows) {
    const values = object(row)['row'];
    if (!Array.isArray(values) || values.length !== cashCustodyColumns.length)
      throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
    const [
      source,
      transaction,
      ,
      currency,
      day,
      ,
      ,
      ,
      ,
      ,
      cashier,
      staff,
      start,
      end,
    ] = values as unknown[];
    if (
      typeof source !== 'string' ||
      !['savings', 'loan', 'client', 'share', 'cashier'].includes(source) ||
      typeof transaction !== 'string' ||
      !/^[1-9]\d{0,18}$/.test(transaction) ||
      cashier !== input.cashier ||
      currency !== input.currency ||
      staff !== input.staff ||
      day !== input.day ||
      start !== day ||
      end !== day
    )
      throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
    const key = `${source}:${transaction}`;
    const group = indexed.get(key) ?? { raw: [], source, transaction };
    group.raw.push(row);
    indexed.set(key, group);
  }
  const unresolved: { reference: string; reason: string }[] = [];
  let allocation = 0n;
  let returned = 0n;
  const candidates = Array.from(indexed).flatMap(([reference, group]) => {
    if (group.source === 'cashier') {
      const [, , owner, , , amount, , , , action] = object(group.raw[0])[
        'row'
      ] as unknown[];
      if (
        group.raw.length !== 1 ||
        owner !== input.cashier ||
        typeof amount !== 'string' ||
        !/^(?:0|[1-9]\d{0,29})(?:\.\d{1,6})?$/.test(amount) ||
        (action !== 'ALLOCATION' && action !== 'RETURN')
      ) {
        unresolved.push({ reference, reason: 'native_evidence' });
      } else if (action === 'ALLOCATION') {
        allocation += BigInt(fineractMinor(amount, 6));
      } else {
        returned += BigInt(fineractMinor(amount, 6));
      }
      return [];
    }
    if (group.source === 'client' || group.source === 'share') {
      unresolved.push({ reference, reason: 'native_evidence' });
      return [];
    }
    try {
      const evidence = cashCustodyResult(
        { columnHeaders: headers, data: group.raw },
        group.source,
        group.transaction,
        input.cashier,
      );
      const { operation, inward } =
        movements[evidence.action as keyof typeof movements];
      return [{ reference, evidence, operation, inward }];
    } catch (error) {
      if (
        !(error instanceof ApiError) ||
        error.code !== 'SACCO_CASH_CUSTODY_UNVERIFIED'
      )
        throw error;
      unresolved.push({ reference, reason: 'native_evidence' });
      return [];
    }
  });
  const auditIds = new Set<string>();
  for (const { evidence } of candidates) {
    if (auditIds.has(evidence.audit))
      throw new ApiError(409, 'SACCO_CASH_DAY_CONFLICT');
    auditIds.add(evidence.audit);
  }
  const proofs = candidates.length
    ? await matchAdmissions(
        candidates.map(({ evidence, operation }) => ({
          audit: evidence.audit,
          maker: evidence.maker,
          operation,
          account: evidence.account,
        })),
      )
    : [];
  if (!Array.isArray(proofs) || proofs.length !== candidates.length)
    throw new ApiError(502, 'INVALID_BACKEND_RESPONSE');
  let credits = 0n;
  let debits = 0n;
  const movementsConfirmed: {
    reference: string;
    amount: string;
    direction: 'in' | 'out';
  }[] = [];
  for (const [i, candidate] of candidates.entries()) {
    const { reference, evidence, inward } = candidate;
    const proof = object(proofs[i]);
    const status = proof['status'];
    if (proof['audit'] !== evidence.audit)
      throw new ApiError(502, 'INVALID_BACKEND_RESPONSE');
    if (status === 'other_drawer') continue;
    if (status !== 'matched') {
      if (!['ambiguous', 'conflict', 'unavailable'].includes(String(status)))
        throw new ApiError(502, 'INVALID_BACKEND_RESPONSE');
      unresolved.push({ reference, reason: 'original_drawer' });
      continue;
    }
    const amount = BigInt(fineractMinor(evidence.amount, 6));
    if (inward) credits += amount;
    else debits += amount;
    movementsConfirmed.push({
      reference,
      amount: decimal(amount),
      direction: inward ? 'in' : 'out',
    });
  }
  return {
    ...input,
    allocated: decimal(allocation),
    returned: decimal(returned),
    received: decimal(credits),
    paid: decimal(debits),
    confirmed_subtotal: decimal(allocation + credits - debits - returned),
    movements: movementsConfirmed,
    unresolved,
    evidence_hash: createHash('sha256')
      .update(
        canonical([
          input,
          rows.map((row) => canonical(object(row)['row'])).sort(),
          candidates
            .map(({ evidence }, i) => [
              evidence.audit,
              object(proofs[i])['status'],
            ])
            .sort(),
        ]),
      )
      .digest('hex'),
    coverage_complete: false,
    closed: false,
  };
}
