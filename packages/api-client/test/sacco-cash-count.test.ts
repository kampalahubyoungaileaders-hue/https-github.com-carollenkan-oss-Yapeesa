import test from 'node:test';
import assert from 'node:assert/strict';
import { api, ClientError } from '../src/index.js';
test('cash count submission sends the server contract directly and preserves exact decimal strings', async () => {
  const before = globalThis.fetch;
  const body = {
    action: 'submit',
    id: '00000000-0000-4000-8000-000000000020',
    physical: '9007199254740993.20',
    currency: 'UGX',
    digits: 2,
    note: 'Count observation',
  } as const;
  try {
    globalThis.fetch = async (url, options) => {
      assert.equal(url, '/api/saccos/org/tellers/7/cashiers/8/counts');
      assert(options);
      assert.equal(options.method, 'POST');
      assert.equal(options.credentials, 'same-origin');
      assert.deepEqual(JSON.parse(options.body as string), body);
      return Response.json({ id: body.id });
    };
    assert.equal((await api.saccoCashCount('org', '7', '8', body)).id, body.id);
    let calls = 0;
    globalThis.fetch = async () => {
      calls++;
      throw new Error('response lost');
    };
    await assert.rejects(
      () => api.saccoCashCount('org', '7', '8', body),
      (e: unknown) => e instanceof ClientError && e.code === 'NETWORK_ERROR',
    );
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = before;
  }
});
