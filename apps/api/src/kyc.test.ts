import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import Fastify from 'fastify';
import { registerKyc } from './kyc.js';
import { ApiError } from './backend.js';
import type { ApiConfig } from './config.js';
import type { Fineract } from './fineract.js';
const org = '00000000-0000-4000-8000-000000000001',
  reference = '00000000-0000-4000-8000-000000000002',
  owner = '00000000-0000-4000-8000-000000000003',
  version = '00000000-0000-4000-8000-000000000004';
function fixture(key = randomBytes(32)) {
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
  const calls: Record<string, unknown>[] = [],
    user = {
      tokens: { access_token: 'synthetic' },
      context: { person_id: owner, can_administer: false },
    };
  let document: Record<string, unknown> = {},
    profile: Record<string, unknown> = {};
  const client = {
    request: async () => ({
      id: '17',
      officeId: '1',
      displayName: 'Synthetic client',
    }),
  } as unknown as Fineract;
  registerKyc(app, { kycKey: key } as ApiConfig, {
    authorise: async () => user,
    manager: async () => ({
      user,
      c: {
        client,
        userId: '8',
        version,
        roles: ['manager'],
        permissions: [],
        officeId: '1',
      },
    }),
    member: async () => ({ client, version, bound: '17' }),
    profile: async () => ({
      id: '17',
      officeId: '1',
      displayName: 'Synthetic client',
    }),
    rpc: async (_name, input) => {
      const a = input as Record<string, unknown>;
      calls.push(a);
      if (a['p_action'] === 'upload') {
        document = {
          id: reference,
          owner,
          metadata: a['p_metadata'],
          hash: a['p_file_hash'],
          category: a['p_category'],
          mime: a['p_mime'],
          size: a['p_size'],
          expires: a['p_expires'],
          evidence_hash: a['p_evidence'],
          ciphertext: a['p_ciphertext'],
        };
        return { id: reference, hash: a['p_file_hash'] };
      }
      if (a['p_action'] === 'file') return document;
      if (a['p_action'] === 'submit') {
        profile = {
          id: reference,
          owner,
          metadata: a['p_metadata'],
          hash: a['p_profile_hash'],
          document_ids: a['p_documents'],
          evidence_hash: a['p_evidence'],
          ciphertext: a['p_ciphertext'],
          review_hash: 'a'.repeat(64),
        };
        return { id: reference, review_hash: 'a'.repeat(64) };
      }
      if (a['p_action'] === 'profile') return profile;
      return { id: reference, reviewed: true };
    },
  });
  return { app, calls, document: () => document, profile: () => profile };
}
test('KYC HTTP upload seals bytes, verifies stored metadata and never accepts caller client overrides', async () => {
  const f = fixture(),
    url = `/api/member/institutions/${org}/kyc/documents`,
    bytes = Buffer.from('%PDF-1.7\nSynthetic');
  try {
    const body = {
      request_id: reference,
      category: 'identity_front',
      mime: 'application/pdf',
      content: bytes.toString('base64'),
      expires: null,
    };
    const saved = await f.app.inject({ method: 'POST', url, payload: body });
    assert.equal(saved.statusCode, 200, saved.body);
    assert.equal(saved.json().removed, false);
    assert.deepEqual(
      (await f.app.inject({ method: 'POST', url, payload: body })).json(),
      saved.json(),
    );
    assert.equal(f.calls[0]!['p_client'], '17');
    assert.equal(f.calls[0]!['p_user'], null);
    assert(!JSON.stringify(f.calls).includes(body.content));
    assert(!JSON.stringify(f.calls).includes('Synthetic'));
    const copy = await f.app.inject({ url: url + '/' + reference });
    assert.equal(copy.statusCode, 200, copy.body);
    assert.equal(copy.json().content, body.content);
    assert.equal(copy.json().ciphertext, undefined);
    f.document()['category'] = 'supporting';
    assert.equal(
      (await f.app.inject({ url: url + '/' + reference })).statusCode,
      409,
    );
    f.document()['category'] = 'identity_front';
    f.document()['owner'] = '00000000-0000-4000-8000-000000000009';
    assert.equal(
      (await f.app.inject({ url: url + '/' + reference })).statusCode,
      409,
    );
    const previous = f.calls.length;
    assert.equal(
      (
        await f.app.inject({
          method: 'POST',
          url,
          payload: { ...body, client: '18' },
        })
      ).statusCode,
      400,
    );
    assert.equal(
      (
        await f.app.inject({
          method: 'POST',
          url,
          payload: {
            ...body,
            content: Buffer.from('<html/>').toString('base64'),
          },
        })
      ).statusCode,
      422,
    );
    assert.equal(f.calls.length, previous);
  } finally {
    await f.app.close();
  }
});
test('KYC HTTP profile encryption preserves leading zeros and requires explicit approval confirmation', async () => {
  const f = fixture(),
    url = `/api/member/institutions/${org}/kyc/submissions`;
  try {
    const profile = {
      identity_type: 'national_id',
      identity_number: '0000123456789',
      address: 'Synthetic address',
      town: 'Synthetic town',
      country: 'UG',
      next_of_kin: {
        name: 'Synthetic contact',
        phone: '+256700123456',
        relationship: 'Sibling',
        consent: true,
      },
      consent: true,
    };
    const saved = await f.app.inject({
      method: 'POST',
      url,
      payload: { request_id: reference, documents: [reference], profile },
    });
    assert.equal(saved.statusCode, 200, saved.body);
    assert(!JSON.stringify(f.calls).includes(profile.identity_number));
    assert(!JSON.stringify(f.calls).includes(profile.address));
    const detail = await f.app.inject({ url: url + '/' + reference });
    assert.equal(detail.statusCode, 200, detail.body);
    assert.deepEqual(detail.json().profile, profile);
    const reviewUrl = `/api/saccos/${org}/kyc/17/submissions/${reference}/review`,
      body = {
        review_hash: 'a'.repeat(64),
        approved: true,
        note: 'Synthetic evidence comparison',
      };
    assert.equal(
      (await f.app.inject({ method: 'POST', url: reviewUrl, payload: body }))
        .statusCode,
      400,
    );
    assert.equal(f.calls.filter((c) => c['p_action'] === 'review').length, 0);
    assert.equal(
      (
        await f.app.inject({
          method: 'POST',
          url: reviewUrl,
          payload: { ...body, identity_confirmed: true },
        })
      ).statusCode,
      200,
    );
    assert.equal(f.calls.at(-1)!['p_user'], '8');
    f.profile()['document_ids'] = ['00000000-0000-4000-8000-000000000009'];
    assert.equal(
      (await f.app.inject({ url: url + '/' + reference })).statusCode,
      409,
    );
  } finally {
    await f.app.close();
  }
});
