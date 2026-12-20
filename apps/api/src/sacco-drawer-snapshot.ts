import type { SaccoOperation } from './sacco-catalog.js';

type Read = (path: string) => Promise<unknown>;
const reference = (v: unknown): v is string =>
  typeof v === 'string' && /^[1-9]\d{0,18}$/.test(v);
function object(value: unknown) {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
function iso(value: unknown): string | null {
  const candidate =
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((part) => typeof part === 'string' && /^\d+$/.test(part))
      ? `${value[0]}-${String(value[1]).padStart(2, '0')}-${String(value[2]).padStart(2, '0')}`
      : value;
  if (typeof candidate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(candidate))
    return null;
  const date = new Date(candidate + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) &&
    date.toISOString().slice(0, 10) === candidate
    ? candidate
    : null;
}
export type DrawerObservation =
  | { status: 'unknown' | 'unassigned' | 'ambiguous' }
  | {
      status: 'observed';
      teller: string;
      cashier: string;
      staff: string;
      office: string;
      day: string;
      start: string;
      end: string;
    };

/** This is a bounded read of the native assignment at admission, not evidence
 * that cash physically changed hands, that the transaction posted or that a day
 * can close. Never guess from the checker or infer a missing payment type. */
export async function observeDrawer(
  read: Read,
  actor: { officeId: unknown; staffId: unknown },
  operation: SaccoOperation,
  values: Record<string, unknown>,
): Promise<DrawerObservation | undefined> {
  if (
    ![
      'savings.deposit',
      'savings.withdraw',
      'loan.disburse',
      'loan.repay',
    ].includes(operation.id)
  )
    return undefined;
  const office = actor.officeId,
    staff = actor.staffId;
  const day = iso(
    values[
      operation.id === 'loan.disburse'
        ? 'actualDisbursementDate'
        : 'transactionDate'
    ],
  );
  if (!reference(office) || !reference(staff) || !day)
    return { status: 'unknown' };
  try {
    const list = await read(`tellers?officeId=${office}`);
    if (!Array.isArray(list) || list.length > 8) return { status: 'unknown' };
    const tellerIds: string[] = [];
    for (const item of list) {
      const teller = object(item);
      if (!teller || !reference(teller['id']) || !reference(teller['officeId']))
        return { status: 'unknown' };
      if (teller['officeId'] === office) tellerIds.push(teller['id']);
    }
    if (new Set(tellerIds).size !== tellerIds.length)
      return { status: 'unknown' };
    const assignments: Extract<DrawerObservation, { status: 'observed' }>[] =
      [];
    const responses = await Promise.all(
      tellerIds.map(async (teller) => ({
        teller,
        response: object(await read(`tellers/${teller}/cashiers`)),
      })),
    );
    for (const { teller, response } of responses) {
      if (
        !response ||
        response['tellerId'] !== teller ||
        response['officeId'] !== office ||
        !Array.isArray(response['cashiers']) ||
        response['cashiers'].length > 200
      )
        return { status: 'unknown' };
      const seen = new Set<string>();
      for (const item of response['cashiers']) {
        const row = object(item);
        // Fineract 1.12's CashierMapper leaves the row office null. The
        // parent response supplies it and every row still has to bind to it.
        if (
          !row ||
          row['tellerId'] !== teller ||
          (row['officeId'] != null && row['officeId'] !== office) ||
          !reference(row['id']) ||
          !reference(row['staffId']) ||
          seen.has(row['id'])
        )
          return { status: 'unknown' };
        seen.add(row['id']);
        if (row['staffId'] !== staff) continue;
        const start = iso(row['startDate']),
          end = iso(row['endDate']);
        if (!start || !end || start > end) return { status: 'unknown' };
        if (start > day || end < day) continue;
        // A partial/unknown assignment is not enough to attribute a full day.
        if (row['isFullDay'] !== true) return { status: 'unknown' };
        assignments.push({
          status: 'observed',
          teller,
          cashier: row['id'],
          staff,
          office,
          day,
          start,
          end,
        });
      }
    }
    if (assignments.length === 0) return { status: 'unassigned' };
    if (assignments.length !== 1) return { status: 'ambiguous' };
    return assignments[0];
  } catch {
    // A denied, interrupted or malformed read must never be misrepresented as
    // a confirmed missing drawer; the future close needs independent evidence.
    return { status: 'unknown' };
  }
}
