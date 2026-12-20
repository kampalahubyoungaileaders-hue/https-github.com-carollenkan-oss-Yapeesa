import { ApiError } from './backend.js';
export type DispatchOutcome = {
  status: 'succeeded' | 'rejected' | 'uncertain';
  result: Record<string, string>;
  error?: unknown;
};
const uncertain = (error: unknown): DispatchOutcome => ({
  status: 'uncertain',
  result: { error: 'FINERACT_OUTCOME_UNCERTAIN' },
  error,
});

/** Distinguish transport rejection from a malformed success response. Once the
 * engine returned, a parsing error can never establish that no posting occurred. */
export async function captureDispatch(
  dispatch: () => Promise<unknown>,
  summarize: (response: unknown) => Record<string, string>,
): Promise<DispatchOutcome> {
  let response: unknown;
  try {
    response = await dispatch();
  } catch (error) {
    if (error instanceof ApiError && error.status < 500 && error.status !== 409)
      return { status: 'rejected', result: { error: error.code }, error };
    return uncertain(error);
  }
  try {
    const result = summarize(response);
    if (
      !result['command_id'] &&
      !result['resource_id'] &&
      !result['sub_resource_id']
    )
      throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
    return { status: 'succeeded', result };
  } catch (error) {
    return uncertain(error);
  }
}
/** Never submit a conflicting outcome after a lost acknowledgement of the
 * receipt write. A later read/reconciliation establishes what actually persisted. */
export async function persistDispatch(
  outcome: DispatchOutcome,
  finish: (
    status: DispatchOutcome['status'],
    result: Record<string, string>,
  ) => Promise<unknown>,
) {
  try {
    return await finish(outcome.status, outcome.result);
  } catch {
    throw new ApiError(503, 'FINERACT_OUTCOME_UNCERTAIN');
  }
}

/** All write paths must participate in the private gateway admission control. */
export function requirePrivateGateway(
  localTest: boolean | undefined,
  gatewayOnly: boolean | undefined,
) {
  if (!localTest && !gatewayOnly)
    throw new ApiError(503, 'FINERACT_PRIVATE_GATEWAY_REQUIRED');
}
