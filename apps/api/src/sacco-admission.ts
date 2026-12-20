import type { SaccoOperation } from './sacco-catalog.js';
import { createHash } from 'node:crypto';

export const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v).sort(([a], [b]) => a.localeCompare(b)),
        )
      : v,
  );

export function commandFingerprint(
  operation: string,
  path: string,
  body: unknown,
  reviewHash: unknown,
) {
  return createHash('sha256')
    .update(
      canonical({ operation, path, body, review_hash: reviewHash ?? null }),
    )
    .digest('hex');
}

const reference = (value: unknown): value is string =>
  typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value);

/** Minimal observed native identity and command references, never customer data.
 * A missing office/staff remains unknown; this is not a close-ready drawer proof.
 */
export function admissionScope(
  actor: { officeId: unknown; staffId: unknown },
  operation: SaccoOperation,
  input: Record<string, unknown>,
  values: Record<string, unknown>,
) {
  const dates: Record<string, string> = {};
  for (const field of operation.fields) {
    const value = values[field.key];
    if (
      field.type === 'date' &&
      field.key !== 'dateOfBirth' &&
      field.key !== 'rescheduleFromDate' &&
      field.key !== 'adjustedDueDate' &&
      typeof value === 'string' &&
      /^\d{4}-\d{2}-\d{2}$/.test(value)
    )
      dates[field.key] = value;
  }
  return {
    ...(reference(actor.officeId) ? { office: actor.officeId } : {}),
    ...(reference(actor.staffId) ? { staff: actor.staffId } : {}),
    ...(operation.target && reference(input['record'])
      ? { record: input['record'] }
      : {}),
    ...(operation.subTarget && reference(input['sub_record'])
      ? { sub_record: input['sub_record'] }
      : {}),
    dates,
  };
}
