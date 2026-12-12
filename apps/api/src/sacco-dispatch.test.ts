import test from 'node:test';
import assert from 'node:assert/strict';
import { ApiError } from './backend.js';
import {
  captureDispatch,
  persistDispatch,
  requirePrivateGateway,
} from './sacco-dispatch.js';
test('a malformed engine success is uncertain rather than rejected and cannot be resubmitted', async () => {
  for (const summarize of [
    () => ({}),
    () => {
      throw new ApiError(400, 'INVALID_SACCO_REFERENCE');
    },
  ]) {
    const outcome = await captureDispatch(
      async () => ({ resourceId: '7' }),
      summarize,
    );
    assert.equal(outcome.status, 'uncertain');
  }
  assert.equal(
    (
      await captureDispatch(
        async () => {
          throw new ApiError(403, 'PERMISSION_DENIED');
        },
        () => ({}),
      )
    ).status,
    'rejected',
  );
  assert.equal(
    (
      await captureDispatch(
        async () => {
          throw new ApiError(409, 'NATIVE_CONFLICT');
        },
        () => ({}),
      )
    ).status,
    'uncertain',
  );
  assert.equal(
    (
      await captureDispatch(
        async () => {
          throw new ApiError(503, 'FINERACT_UNAVAILABLE');
        },
        () => ({}),
      )
    ).status,
    'uncertain',
  );
});
test('a receipt acknowledgement failure never attempts a contradictory outcome write', async () => {
  const outcome = await captureDispatch(
    async () => ({ resourceId: '7' }),
    () => ({ resource_id: '7' }),
  );
  const attempts: unknown[] = [];
  await assert.rejects(
    () =>
      persistDispatch(outcome, async (status, result) => {
        attempts.push({ status, result });
        throw new ApiError(403, 'BACKEND_DENIED');
      }),
    { code: 'FINERACT_OUTCOME_UNCERTAIN' },
  );
  assert.deepEqual(attempts, [
    { status: 'succeeded', result: { resource_id: '7' } },
  ]);
});

test('hosted financial writes require the private gateway contract', () => {
  assert.throws(() => requirePrivateGateway(false, false), {
    code: 'FINERACT_PRIVATE_GATEWAY_REQUIRED',
  });
  assert.throws(() => requirePrivateGateway(undefined, undefined), {
    code: 'FINERACT_PRIVATE_GATEWAY_REQUIRED',
  });
  requirePrivateGateway(true, false);
  requirePrivateGateway(false, true);
});
