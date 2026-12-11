import type { SaccoOperation } from './sacco-catalog.js';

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
