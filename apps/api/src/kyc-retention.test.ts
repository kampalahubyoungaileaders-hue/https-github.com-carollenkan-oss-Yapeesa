import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { ApiError } from './backend.js';
import {
  nativeKycClosure,
  registerKycRetentionPolicy,
  registerKycRetentionStaff,
} from './kyc-retention.js';
const org = '00000000-0000-4000-8000-000000000001',
  id = '00000000-0000-4000-8000-000000000002';
test('retention uses pinned CLOSED status and a real native closure date, never a caller date', () => {
  assert.equal(
    nativeKycClosure(
      {
        status: { id: '600' },
        timeline: { closedOnDate: ['2024', '2', '29'] },
      },
      true,
    ),
    '2024-02-29',
  );
  for (const value of [
    null,
    {},
    { status: { id: '300' }, timeline: { closedOnDate: ['2024', '2', '29'] } },
    { status: { id: '600' }, timeline: { closedOnDate: ['2023', '2', '29'] } },
    { status: { id: 600 }, timeline: { closedOnDate: ['2024', '2', '29'] } },
    { status: { id: '600' } },
  ]) {
    assert.equal(nativeKycClosure(value), null);
    assert.throws(() => nativeKycClosure(value, true));
  }
});
function fixture() {
  const app = Fastify({
    ajv: { customOptions: { coerceTypes: false, removeAdditional: false } },
  });
  app.setErrorHandler((e, _r, reply) =>
    e instanceof ApiError
      ? reply.code(e.status).send({ error: e.code })
      : reply
          .code((e as { statusCode?: number }).statusCode ?? 500)
          .send({ error: 'FAILED' }),
  );
  let admin = false,
    decided = false,
    profile: Record<string, unknown> = {
      status: { id: '600' },
      timeline: { closedOnDate: ['2024', '2', '29'] },
    };
  const calls: { name: string; args: Record<string, unknown> }[] = [],
    user = () => ({
      tokens: { access_token: 'synthetic' },
      context: { person_id: id, can_administer: admin },
    });
  const deps = {
    authorise: async () => user(),
    rpc: async (name: string, args: unknown) => {
      const a = args as Record<string, unknown>;
      calls.push({ name, args: a });
      return a['p_action'] === 'get' ? { decided } : { id };
    },
  };
  registerKycRetentionPolicy(app, deps);
  registerKycRetentionStaff(app, {
    ...deps,
    actor: async () => ({
      user: user(),
      nativeUser: '17',
      nativeProfile: profile,
      evidence: 'a'.repeat(64),
    }),
  });
  return {
    app,
    calls,
    setAdmin: () => {
      admin = true;
    },
    setDecided: () => {
      decided = true;
    },
    setProfile: (p: Record<string, unknown>) => {
      profile = p;
    },
  };
}
test('policy configuration requires a platform administrator and explicit approved-policy attestation', async () => {
  const f = fixture(),
    url = `/api/admin/saccos/${org}/kyc-retention-policy`,
    body = {
      request_id: id,
      minimum_days: 30,
      policy_reference: 'SYNTHETIC ONLY',
      reason: 'Test approved policy',
      policy_attested: true,
    };
  try {
    assert.equal(
      (await f.app.inject({ method: 'POST', url, payload: body })).statusCode,
      403,
    );
    assert.equal(f.calls.length, 0);
    f.setAdmin();
    assert.equal(
      (
        await f.app.inject({
          method: 'POST',
          url,
          payload: { ...body, policy_attested: false },
        })
      ).statusCode,
      400,
    );
    assert.equal(
      (
        await f.app.inject({
          method: 'POST',
          url,
          payload: { ...body, minimum_days: 0.5 },
        })
      ).statusCode,
      400,
    );
    assert.equal(
      (await f.app.inject({ method: 'POST', url, payload: body })).statusCode,
      200,
    );
    assert.equal(f.calls.at(-1)!.args['p_days'], 30);
    assert.equal(f.calls.at(-1)!.name, 'sacco_kyc_policy');
  } finally {
    await f.app.close();
  }
});
test('retention posts only fresh native closure evidence, rejects supplied scope fields and preserves decided replay', async () => {
  const f = fixture(),
    url = `/api/saccos/${org}/kyc/123/retention`,
    body = {
      action: 'propose',
      request_id: id,
      reason: 'Synthetic retention basis',
      view_hash: 'b'.repeat(64),
      confirmed: true,
    };
  try {
    assert.equal(
      (
        await f.app.inject({
          method: 'POST',
          url,
          payload: { ...body, closed_on: '2000-01-01' },
        })
      ).statusCode,
      400,
    );
    assert.equal(f.calls.length, 0);
    assert.equal(
      (await f.app.inject({ method: 'POST', url, payload: body })).statusCode,
      200,
    );
    assert.equal(f.calls.at(-1)!.args['p_closed'], '2024-02-29');
    assert.equal(f.calls.at(-1)!.args['p_user'], '17');
    assert.equal(f.calls.at(-1)!.args['p_hash'], body.view_hash);
    const review = {
      action: 'decide',
      request_id: id,
      reason: 'Independent review',
      review_hash: 'c'.repeat(64),
      approved: true,
    };
    assert.equal(
      (await f.app.inject({ method: 'POST', url, payload: review })).statusCode,
      400,
    );
    f.setProfile({ status: { id: '300' } });
    assert.equal(
      (await f.app.inject({ method: 'POST', url, payload: body })).statusCode,
      409,
    );
    assert.equal(
      (
        await f.app.inject({
          method: 'POST',
          url,
          payload: { ...review, confirmed: true },
        })
      ).statusCode,
      409,
    );
    f.setDecided();
    assert.equal(
      (
        await f.app.inject({
          method: 'POST',
          url,
          payload: { ...review, confirmed: true },
        })
      ).statusCode,
      200,
    );
    assert.equal(f.calls.at(-1)!.args['p_closed'], null);
    assert.equal(
      (
        await f.app.inject({
          method: 'POST',
          url,
          payload: { action: 'hold', request_id: id, reason: 'Synthetic hold' },
        })
      ).statusCode,
      200,
    );
  } finally {
    await f.app.close();
  }
});
